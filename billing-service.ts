import tls from 'tls';
import { X509Certificate, createPrivateKey } from 'crypto';
import { createClient } from 'spiffe';

async function logToDashboard(event: string, data: Record<string, unknown> = {}): Promise<void> {
  try {
    await fetch('http://node-dashboard:3000/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'billing-service', event, data }),
    });
  } catch (err) {
    // Ignore dashboard connectivity issues
  }
}

async function getWorkloadClient() {
  while (true) {
    try {
      console.log('Connecting to SPIRE Workload API...');
      await logToDashboard('Connecting to SPIRE');
      const client = createClient();
      console.log('Connected to SPIRE Workload API successfully!');
      await logToDashboard('Connected to SPIRE Workload API');
      return client;
    } catch (err: any) {
      console.error(
        'Failed to initialize SPIRE Workload client. Retrying in 2 seconds...',
        err.message
      );
      await logToDashboard('SPIRE Connection Error', { error: err.message });
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

async function startServer(): Promise<void> {
  const client = await getWorkloadClient();
  let server: tls.Server | undefined;

  console.log('Fetching X.509 SVID context from SPIRE...');
  await logToDashboard('Fetching SVID Context');
  const rpc = client.fetchX509SVID({});

  try {
    for await (const message of rpc.responses) {
      console.log('Received identity update from SPIRE!');
      const svid = message.svids[0];
      if (!svid) {
        console.error('No SVID found in SPIRE response!');
        await logToDashboard('SVID Missing Error');
        continue;
      }

      const spiffeId = svid.spiffeId.toString();
      console.log(`Billing Service SPIFFE ID: ${spiffeId}`);
      await logToDashboard('Identity Update', { spiffeId });

      // Parse the DER certificates and keys using Node.js crypto module
      const certPem = new X509Certificate(svid.x509Svid).toString();
      const keyPem = createPrivateKey({
        key: Buffer.from(svid.x509SvidKey),
        format: 'der',
        type: 'pkcs8',
      })
        .export({ format: 'pem', type: 'pkcs8' })
        .toString();
      const caPem = new X509Certificate(svid.bundle).toString();

      // Configure mTLS Server options
      const options: tls.TlsOptions = {
        key: keyPem,
        cert: certPem,
        ca: caPem,
        requestCert: true, // Force the client to show its certificate
        rejectUnauthorized: true, // Drop connections from unauthenticated clients
      };

      if (!server) {
        server = tls.createServer(options, (socket: tls.TLSSocket) => {
          const peerCert = socket.getPeerCertificate();

          // Read the client's SPIFFE ID from SAN
          const clientSpiffeId = peerCert.subjectaltname
            ?.split(',')
            .find((s) => s.trim().startsWith('URI:spiffe://'))
            ?.trim()
            ?.substring(4); // Remove 'URI:' prefix

          console.log(
            `[Billing Service] Connection received from client SPIFFE ID: ${clientSpiffeId}`
          );

          const authorizedSpiffeId = 'spiffe://example.org/ns/default/sa/frontend-service';

          if (clientSpiffeId === authorizedSpiffeId) {
            console.log(`[Billing Service] SUCCESS: Authorization granted to ${clientSpiffeId}`);
            logToDashboard('mTLS Connection Authorized', { clientSpiffeId });

            const transactionData = {
              status: 'success',
              message: 'Billing records retrieved successfully.',
              data: {
                transactionId: 'TX-' + Math.floor(100000 + Math.random() * 900000),
                amount: (100 + Math.random() * 900).toFixed(2),
                currency: 'USD',
                securedBy: 'SPIFFE/SPIRE mTLS',
              },
            };
            socket.write(JSON.stringify(transactionData) + '\n');
          } else {
            console.warn(
              `[Billing Service] WARNING: Authorization denied for client SPIFFE ID: ${clientSpiffeId}`
            );
            logToDashboard('mTLS Connection Denied', {
              clientSpiffeId,
              reason: 'Unauthorized SPIFFE ID',
            });

            const errResponse = {
              status: 'denied',
              message: `403 Forbidden: Access Denied. SPIFFE ID '${clientSpiffeId}' is not authorized to access Billing Service.`,
            };
            socket.write(JSON.stringify(errResponse) + '\n');
          }
          socket.end();
        });

        server.listen(4433, '0.0.0.0', () => {
          console.log('[Billing Service] Listening on port 4433 using SPIFFE mTLS...');
        });
      } else {
        console.log('[Billing Service] Updating TLS context with rotated SVID certificates...');
        server.setSecureContext(options);
      }
    }
  } catch (err: any) {
    console.error('SPIRE Workload API stream error:', err.message);
    await logToDashboard('SPIRE Workload Stream Error', { error: err.message });
    setTimeout(startServer, 5000);
  }
}

startServer().catch(console.error);
