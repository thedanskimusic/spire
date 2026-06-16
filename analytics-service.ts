import express, { Request, Response } from 'express';
import tls from 'tls';
import { X509Certificate, createPrivateKey } from 'crypto';
import { createClient } from 'spiffe';

const app = express();
app.use(express.json());

interface SvidCredentials {
  cert: string;
  key: string;
  ca: string;
}

let currentCredentials: SvidCredentials | null = null;

async function logToDashboard(event: string, data: Record<string, unknown> = {}): Promise<void> {
  try {
    await fetch('http://node-dashboard:3000/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'analytics-service', event, data }),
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

async function watchIdentityUpdates(): Promise<void> {
  const client = await getWorkloadClient();
  const rpc = client.fetchX509SVID({});

  try {
    for await (const message of rpc.responses) {
      const svid = message.svids[0];
      if (!svid) {
        console.error('No SVID found in SPIRE response!');
        await logToDashboard('SVID Missing Error');
        continue;
      }

      const spiffeId = svid.spiffeId.toString();
      console.log(`Analytics Service SPIFFE ID: ${spiffeId}`);
      await logToDashboard('Identity Update', { spiffeId });

      const certPem = new X509Certificate(svid.x509Svid).toString();
      const keyPem = createPrivateKey({
        key: Buffer.from(svid.x509SvidKey),
        format: 'der',
        type: 'pkcs8',
      })
        .export({ format: 'pem', type: 'pkcs8' })
        .toString();
      const caPem = new X509Certificate(svid.bundle).toString();

      currentCredentials = {
        cert: certPem,
        key: keyPem,
        ca: caPem,
      };
    }
  } catch (err: any) {
    console.error('SPIRE Workload API stream error on analytics:', err.message);
    await logToDashboard('SPIRE Workload Stream Error', { error: err.message });
    setTimeout(watchIdentityUpdates, 5000);
  }
}

app.post('/trigger', (req: Request, res: Response) => {
  if (!currentCredentials) {
    return res.status(503).json({
      status: 'error',
      message: 'SPIRE SVID credentials not yet fetched. Workload is not attested yet.',
    });
  }

  const { key, cert, ca } = currentCredentials;
  const options: tls.ConnectionOptions = {
    host: 'billing-service',
    port: 4433,
    key: key,
    cert: cert,
    ca: ca,
    rejectUnauthorized: true,
    checkServerIdentity: (host, cert) => {
      const spiffeId = cert.subjectaltname
        ?.split(',')
        .find((s) => s.trim().startsWith('URI:spiffe://'))
        ?.trim()
        ?.substring(4);

      if (!spiffeId) {
        return new Error('Server certificate does not contain a SPIFFE ID');
      }

      console.log(`[Analytics] Validating server SPIFFE ID: ${spiffeId}`);
      const expectedServerId = 'spiffe://example.org/ns/default/sa/billing-service';
      if (spiffeId !== expectedServerId) {
        return new Error(
          `Server SPIFFE ID mismatch. Expected: ${expectedServerId}, got: ${spiffeId}`
        );
      }
      return undefined;
    },
  };

  console.log('[Analytics] Initiating mTLS connection to Billing Service...');
  logToDashboard('mTLS Handshake Attempt');

  let responded = false;
  let responseData = '';

  const socket = tls.connect(options, () => {
    console.log('[Analytics] Connected securely via mTLS! Sending request...');
    logToDashboard('mTLS Handshake Success');
  });

  socket.on('data', (data: Buffer) => {
    responseData += data.toString();
  });

  socket.on('end', () => {
    console.log('[Analytics] Connection closed by server.');
    if (responded) return;
    responded = true;
    try {
      const parsed = JSON.parse(responseData.trim());
      res.json(parsed);
    } catch (e) {
      res.json({ status: 'denied', raw: responseData.trim() });
    }
  });

  socket.on('error', (err: Error) => {
    console.error('[Analytics] TLS Connection Error:', err.message);
    logToDashboard('mTLS Handshake Error', { error: err.message });
    if (responded) return;
    responded = true;
    res.status(502).json({
      status: 'error',
      message: `mTLS Handshake Error: ${err.message}`,
    });
  });
});

const PORT = 3003;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`[Analytics Service] HTTP server listening on http://0.0.0.0:${PORT}`);
  watchIdentityUpdates().catch(console.error);
});
