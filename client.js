import tls from 'tls';
import { X509Certificate, createPrivateKey } from 'crypto';
import { createClient } from 'spiffe';

let currentCredentials = null;

async function logToDashboard(event, data = {}) {
  try {
    await fetch('http://node-dashboard:3000/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'node-client', event, data })
    });
  } catch (err) {
    // Ignore dashboard connectivity issues
  }
}

async function getWorkloadClient() {
  while (true) {
    try {
      console.log("Connecting to SPIRE Workload API...");
      await logToDashboard("Connecting to SPIRE");
      const client = createClient();
      console.log("Connected to SPIRE Workload API successfully!");
      await logToDashboard("Connected to SPIRE Workload API");
      return client;
    } catch (err) {
      console.error("Failed to initialize SPIRE Workload client. Retrying in 2 seconds...", err.message);
      await logToDashboard("SPIRE Connection Error", { error: err.message });
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}

async function runClientLoop() {
  console.log("Starting client connection loop...");
  await logToDashboard("Starting Connection Loop");
  while (true) {
    if (!currentCredentials) {
      console.log("Waiting for SPIFFE credentials from SPIRE...");
      await logToDashboard("Waiting for SVID Credentials");
      await new Promise(resolve => setTimeout(resolve, 3000));
      continue;
    }

    const { key, cert, ca } = currentCredentials;
    const options = {
      host: 'node-server',
      port: 4433,
      key: key,
      cert: cert,
      ca: ca,
      rejectUnauthorized: true,
      checkServerIdentity: (host, cert) => {
        const spiffeId = cert.subjectaltname
          ?.split(',')
          .find(s => s.trim().startsWith('URI:spiffe://'))
          ?.trim()
          ?.substring(4);

        if (!spiffeId) {
          return new Error('Server certificate does not contain a SPIFFE ID');
        }

        console.log(`[Client] Validating server SPIFFE ID: ${spiffeId}`);
        const expectedServerId = 'spiffe://example.org/ns/default/sa/node-server';
        if (spiffeId !== expectedServerId) {
          return new Error(`Server SPIFFE ID mismatch. Expected: ${expectedServerId}, got: ${spiffeId}`);
        }
        return undefined;
      }
    };

    console.log("[Client] Attempting secure mTLS connection to Server...");
    await logToDashboard("mTLS Handshake Attempt");
    
    const socket = tls.connect(options, () => {
      console.log('[Client] Connected securely!');
      logToDashboard("mTLS Handshake Success");
    });

    socket.on('data', (data) => {
      console.log(`[Client] Message from server: ${data.toString().trim()}`);
      logToDashboard("Message Received", { msg: data.toString().trim() });
    });

    socket.on('end', () => {
      console.log('[Client] Connection closed.');
      logToDashboard("Connection Closed");
    });

    socket.on('error', (err) => {
      console.error('[Client] TLS Connection Error:', err.message);
      logToDashboard("mTLS Handshake Error", { error: err.message });
    });

    // Wait 10 seconds before the next connection attempt
    await new Promise(resolve => setTimeout(resolve, 10000));
  }
}

async function watchIdentityUpdates() {
  const client = await getWorkloadClient();
  const rpc = client.fetchX509SVID();

  try {
    for await (const message of rpc.responses) {
      const svid = message.svids[0];
      if (!svid) {
        console.error("No SVID found in SPIRE response!");
        await logToDashboard("SVID Missing Error");
        continue;
      }
      
      const spiffeId = svid.spiffeId.toString();
      console.log(`Client SPIFFE ID: ${spiffeId}`);
      await logToDashboard("Identity Update", { spiffeId });

      // Parse the DER certificates and keys using Node.js crypto module
      const certPem = new X509Certificate(svid.x509Svid).toString();
      const keyPem = createPrivateKey({
        key: svid.x509SvidKey,
        format: 'der',
        type: 'pkcs8'
      }).export({ format: 'pem', type: 'pkcs8' }).toString();
      const caPem = new X509Certificate(svid.bundle).toString();

      currentCredentials = {
        cert: certPem,
        key: keyPem,
        ca: caPem
      };
    }
  } catch (err) {
    console.error("SPIRE Workload API stream error on client:", err.message);
    await logToDashboard("SPIRE Workload Stream Error", { error: err.message });
    // Retry watching after a short delay
    setTimeout(watchIdentityUpdates, 5000);
  }
}

async function startClient() {
  // Start watching for updates in the background
  watchIdentityUpdates().catch(console.error);

  // Start the connection loop
  runClientLoop().catch(console.error);
}

startClient().catch(console.error);
