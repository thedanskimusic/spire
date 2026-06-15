import express, { Request, Response } from 'express';
import tls from 'tls';
import { createClient } from 'spiffe';

const app = express();
app.use(express.json());

let spireError: string | null = 'Not yet attempted';

async function logToDashboard(event: string, data: Record<string, unknown> = {}): Promise<void> {
  try {
    await fetch('http://node-dashboard:3000/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'rogue-service', event, data }),
    });
  } catch (err) {
    // Ignore dashboard connectivity issues
  }
}

async function attemptSpireConnection(): Promise<void> {
  try {
    console.log('[Rogue] Connecting to SPIRE Workload API...');
    await logToDashboard('Connecting to SPIRE');
    const client = createClient();
    const rpc = client.fetchX509SVID({});

    for await (const message of rpc.responses) {
      const svid = message.svids[0];
      if (svid) {
        spireError = null;
        console.log(`[Rogue] Unexpectedly obtained SVID: ${svid.spiffeId.toString()}`);
        await logToDashboard('Identity Update Successful', { spiffeId: svid.spiffeId.toString() });
      }
    }
  } catch (err: any) {
    console.error('[Rogue] SPIRE Workload API attestation failed:', err.message);
    spireError = err.message;
    await logToDashboard('SPIRE Connection Error (Attestation Failed)', {
      error: err.message,
      reason: 'UID 1004 is not registered in SPIRE Server',
    });
  }
}

app.post('/trigger', (req: Request, res: Response) => {
  console.log('[Rogue] Probe triggered. Attempting unauthorized connection to Billing Service...');
  logToDashboard('Rogue Probe Initiated', { spireAttestation: spireError ? 'FAILED' : 'SUCCESS' });

  const options: tls.ConnectionOptions = {
    host: 'billing-service',
    port: 4433,
    rejectUnauthorized: false,
  };

  let responded = false;
  let responseData = '';

  const socket = tls.connect(options, () => {
    console.log('[Rogue] TCP/TLS Socket connected. Awaiting handshake verification...');
  });

  socket.on('data', (data: Buffer) => {
    responseData += data.toString();
  });

  socket.on('end', () => {
    console.log('[Rogue] Connection closed by remote host.');
    if (responded) return;
    responded = true;
    res.json({
      status: 'bypassed',
      message: 'Security warning: Connection bypassed TLS handshake checks.',
      data: responseData.trim(),
    });
  });

  socket.on('error', (err: Error) => {
    console.log('[Rogue] Connection blocked during TLS handshake as expected:', err.message);
    if (responded) return;
    responded = true;

    logToDashboard('Rogue Probe Blocked', { error: err.message });

    res.status(403).json({
      status: 'blocked',
      message: `Access Denied: TLS Handshake failed. Connection rejected by Billing Service. Error: ${err.message}`,
      spireAttestationStatus: `SPIRE Attestation Failed: ${spireError}`,
    });
  });
});

const PORT = 3004;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`[Rogue Service] HTTP server listening on http://0.0.0.0:${PORT}`);
  attemptSpireConnection().catch(console.error);
});
