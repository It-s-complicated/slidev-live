import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { generate } from './model.ts';
import { readJsonBody } from '../source-poc/protocol.mjs';
import { errorMessage } from './errors.ts';
import type { Editor } from './authoring-types.ts';
import type { DraftSession } from './session.ts';

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}
async function readBody(request: IncomingMessage): Promise<unknown> {
  const init: RequestInit & { duplex: 'half' } = { method: 'POST', body: Readable.toWeb(request) as ReadableStream<Uint8Array>, duplex: 'half' };
  return readJsonBody(new Request('http://localhost' + request.url, init));
}
export function createGateway(getSession: () => DraftSession | undefined, { editorPort = 3040, port = 3042 } = {}) {
  const origins = [`http://127.0.0.1:${editorPort}`, `http://localhost:${editorPort}`];
  const hosts = [port, editorPort].flatMap(value => [`127.0.0.1:${value}`, `localhost:${value}`]);
  const editors = new Map<string, { owner: Editor; expiresAt: number }>(), clients = new Set<ServerResponse>();
  function publish(message: unknown) {
    const frame = `data: ${JSON.stringify(message)}\n\n`;
    for (const client of clients) {
      // A slow reader reconnects to a complete snapshot instead of growing an unbounded buffer.
      if (!client.write(frame)) { clients.delete(client); client.end(); }
    }
  }
  const server = createServer(async (request, response) => {
    try {
      if (!hosts.includes(request.headers.host ?? '')) return json(response, 403, { error: 'Unexpected host' });
      const path = new URL(request.url ?? '/', 'http://127.0.0.1:3042').pathname;
      if (request.method === 'POST') {
        if (!origins.includes(request.headers.origin ?? '')) return json(response, 403, { error: 'Cross-origin mutations are forbidden' });
        if (request.headers['content-type']?.split(';')[0] !== 'application/json') return json(response, 415, { error: 'Expected application/json' });
      }
      if (path === '/api/session' && request.method === 'POST') {
        const body = await readBody(request);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) return json(response, 400, { error: 'Expected an empty session request' });
        for (const [id, editor] of editors) if (editor.expiresAt <= Date.now()) editors.delete(id);
        if (editors.size >= 100) return json(response, 429, { error: 'Too many local sessions. Restart the PoC.' });
        const id = randomBytes(32).toString('hex');
        const owner = { id, name: `Editor ${id.slice(0, 6)}` };
        const accessToken = randomBytes(32).toString('hex');
        editors.set(accessToken, { owner, expiresAt: Date.now() + 8 * 3600000 });
        return json(response, 200, { ...owner, accessToken });
      }
      const editor = editors.get(request.headers.authorization?.replace(/^Bearer /, '') ?? '');
      if (!editor || editor.expiresAt <= Date.now()) return json(response, 401, { error: 'Editor session expired. Copy unsaved work before reloading.' });
      const session = getSession();
      if (!session) return json(response, 503, { error: 'Draft authority is starting' });
      if (path === '/api/events' && request.method === 'GET') {
        if (clients.size >= 64) return json(response, 429, { error: 'Too many subscriptions' });
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        // Register and read the cached complete snapshot synchronously; there is no fetch/subscribe gap.
        clients.add(response);
        response.write(`data: ${JSON.stringify(session.current())}\n\n`);
        const heartbeat = setInterval(() => {
          if (editor.expiresAt <= Date.now()) response.end();
          else response.write(': heartbeat\n\n');
        }, 5000);
        response.on('close', () => { clients.delete(response); clearInterval(heartbeat); });
        return;
      }
      if (path === '/api/snapshot' && request.method === 'GET') {
        const result = await session.load(); return json(response, result.status, result.body);
      }
      if (path === '/api/source' && request.method === 'GET') {
        const snapshot = session.current().snapshot;
        if (!snapshot) return json(response, 503, { error: 'Draft authority is starting' });
        return json(response, 200, { source: generate(snapshot.document), revision: snapshot.revision });
      }
      if (['/api/command', '/api/lease'].includes(path) && request.method === 'POST') {
        const body = await readBody(request);
        const result = await session.mutate(editor.owner, path === '/api/lease' ? 'lease' : 'command', body);
        return json(response, result.status, result.body);
      }
      return json(response, 404, { error: 'Not found' });
    } catch (error) {
      if (error instanceof Response) return json(response, error.status, { error: await error.text() });
      console.error('Gateway operation failed:', errorMessage(error));
      return json(response, 502, { error: 'Authority unavailable or outcome uncertain. Your input is retained; resync and compare before retrying.' });
    }
  });
  return { server, publish };
}
