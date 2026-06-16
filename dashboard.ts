import express, { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json());

interface LogEntry {
  timestamp: string;
  service: string;
  event: string;
  data: Record<string, unknown>;
}

interface SseClient {
  id: number;
  res: Response;
}

interface RegistryEntry {
  id: string;
  spiffeId: string;
  parentId: string;
  selector: string;
}

const logs: LogEntry[] = [];
let clients: SseClient[] = [];

function parseEntries(): RegistryEntry[] {
  try {
    const filePath = path.join(__dirname, 'shared', 'entries.txt');
    if (!fs.existsSync(filePath)) {
      return [];
    }
    const content = fs.readFileSync(filePath, 'utf8');
    const entries: RegistryEntry[] = [];
    const blocks = content.split(/(?=Entry ID\s*:)/);
    for (const block of blocks) {
      if (!block.trim()) continue;
      const entry: Partial<RegistryEntry> = {};
      const lines = block.split('\n');
      for (const line of lines) {
        const index = line.indexOf(':');
        if (index !== -1) {
          const key = line.substring(0, index).trim();
          const value = line.substring(index + 1).trim();
          if (key === 'Entry ID') entry.id = value;
          if (key === 'SPIFFE ID') entry.spiffeId = value;
          if (key === 'Parent ID') entry.parentId = value;
          if (key === 'Selector') entry.selector = value;
        }
      }
      if (entry.id && entry.spiffeId) {
        entries.push({
          id: entry.id,
          spiffeId: entry.spiffeId,
          parentId: entry.parentId || '',
          selector: entry.selector || '',
        });
      }
    }
    return entries;
  } catch (err: any) {
    console.error('Error parsing entries file:', err.message);
    return [];
  }
}

app.get('/', (req: Request, res: Response) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/api/entries', (req: Request, res: Response) => {
  res.json(parseEntries());
});

app.post('/api/trigger', async (req: Request, res: Response) => {
  const { service } = req.body;
  let targetUrl = '';

  if (service === 'frontend-service') {
    targetUrl = 'http://frontend-service:3002/trigger';
  } else if (service === 'analytics-service') {
    targetUrl = 'http://analytics-service:3003/trigger';
  } else if (service === 'rogue-service') {
    targetUrl = 'http://rogue-service:3004/trigger';
  } else {
    return res.status(400).json({ error: 'Unknown service target' });
  }

  try {
    const response = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    const data = await response.json();
    res.status(response.status).json(data);
  } catch (err: any) {
    console.error(`Error triggering ${service}:`, err.message);
    res
      .status(502)
      .json({ error: `Could not reach ${service}. Is it running?`, details: err.message });
  }
});

app.post('/api/log', (req: Request, res: Response) => {
  const { service, event, data } = req.body;
  const logEntry: LogEntry = {
    timestamp: new Date().toISOString(),
    service: service || 'unknown',
    event: event || '',
    data: data || {},
  };

  logs.push(logEntry);
  if (logs.length > 100) logs.shift();

  console.log(`[LOG] ${logEntry.timestamp} [${service}] ${event}`, JSON.stringify(data));

  clients.forEach((client) => {
    client.res.write(`data: ${JSON.stringify({ type: 'log', log: logEntry })}\n\n`);
  });

  res.sendStatus(200);
});

app.get('/api/events', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const initialData = {
    type: 'init',
    entries: parseEntries(),
    logs: logs,
  };
  res.write(`data: ${JSON.stringify(initialData)}\n\n`);

  const client: SseClient = { id: Date.now(), res };
  clients.push(client);

  req.on('close', () => {
    clients = clients.filter((c) => c.id !== client.id);
  });
});

const PORT = 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`[Dashboard] Web UI listening on http://localhost:${PORT}`);
});
