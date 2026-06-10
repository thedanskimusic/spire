import tls from 'tls';
import { X509Certificate, createPrivateKey } from 'crypto';
import { createClient } from 'spiffe';

async function logToDashboard(event, data = {}) {
  try {
    await fetch('http://node-dashboard:3000/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'node-server', event, data })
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

async function startServer() {
  const client = await getWorkloadClient();

  let server;

  console.log("Fetching X.509 SVID context from SPIRE...");
  await logToDashboard("Fetching SVID Context");
  const rpc = client.fetchX509SVID();

  try {
    for await (const message of rpc.responses) {
      console.log("Received identity update from SPIRE!");
      const svid = message.svids[0];
      if (!svid) {
        console.error("No SVID found in SPIRE response!");
        await logToDashboard("SVID Missing Error");
        continue;
      }
      
      const spiffeId = svid.spiffeId.toString();
      console.log(`Server SPIFFE ID: ${spiffeId}`);
      await logToDashboard("Identity Update", { spiffeId });

      // Parse the DER certificates and keys using Node.js crypto module
      const certPem = new X509Certificate(svid.x509Svid).toString();
      const keyPem = createPrivateKey({
        key: svid.x509SvidKey,
        format: 'der',
        type: 'pkcs8'
      }).export({ format: 'pem', type: 'pkcs8' }).toString();
      const caPem = new X509Certificate(svid.bundle).toString();

      // Configure mTLS Server options
      const options = {
        key: keyPem,
        cert: certPem,
        ca: caPem,
        requestCert: true,        // Force the client to show its certificate
        rejectUnauthorized: true, // Drop connections from unauthenticated clients
      };

      if (!server) {
        server = tls.createServer(options, (socket) => {
          const peerCert = socket.getPeerCertificate();
          // Read the client's SPIFFE ID hidden inside the cert's SAN
          const clientSpiffeId = peerCert.subjectaltname
            ?.split(',')
            .find(s => s.trim().startsWith('URI:spiffe://'))
            ?.trim()
            ?.substring(4); // Remove 'URI:' prefix
          
          console.log(`[Server] Secure connection received from client: ${clientSpiffeId}`);
          logToDashboard("mTLS Connection Received", { clientSpiffeId });
          socket.write(`Hello Client! Your SPIFFE identity (${clientSpiffeId}) is verified by SPIRE.\n`);
          socket.end();
        });

        server.listen(4433, '0.0.0.0', () => {
          console.log('[Server] Listening on port 4433 using SPIFFE mTLS...');
        });
      } else {
        console.log("[Server] Updating TLS context with rotated SVID certificates...");
        server.setSecureContext(tls.createSecureContext(options));
      }
    }
  } catch (err) {
    console.error("SPIRE Workload API stream error:", err.message);
    await logToDashboard("SPIRE Workload Stream Error", { error: err.message });
    // Restart the server start sequence if the stream breaks
    setTimeout(startServer, 5000);
  }
}

startServer().catch(console.error);
