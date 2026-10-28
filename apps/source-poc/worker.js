import { INITIAL_SOURCE, readJsonBody } from './protocol.mjs';

export class SourceDocument {
  constructor(state) {
    this.sql = state.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS source (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, content TEXT NOT NULL)');
    this.sql.exec('INSERT OR IGNORE INTO source (id, version, content) VALUES (1, 0, ?)', INITIAL_SOURCE);
  }

  current() {
    return this.sql.exec('SELECT version, content FROM source WHERE id = 1').toArray()[0];
  }

  async fetch(request) {
    if (request.method === 'GET') return Response.json(this.current());
    if (request.method !== 'PUT') return new Response('Method not allowed', { status: 405 });
    let body;
    try {
      body = await readJsonBody(request);
    } catch (error) {
      if (error instanceof Response) return error;
      throw error;
    }
    if (!body || typeof body.content !== 'string' || !Number.isSafeInteger(body.version) || body.version < 0) {
      return new Response('Expected content and a nonnegative integer version', { status: 400 });
    }
    // Compare and update in one statement; stale whole-file saves cannot erase newer work.
    const [saved] = this.sql.exec(
      'UPDATE source SET content = ?, version = version + 1 WHERE id = 1 AND version = ? RETURNING version, content',
      body.content, body.version,
    ).toArray();
    if (!saved) return Response.json(this.current(), { status: 409 });
    return Response.json(saved);
  }
}

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/health' && request.method === 'GET') return Response.json({ ok: true, service: 'slidev-live-source-poc' });
    if (path !== '/source') return new Response('Not found', { status: 404 });
    if (!env.SOURCE_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.SOURCE_TOKEN}`) {
      return new Response('Unauthorized', { status: 401 });
    }
    return env.SOURCE.get(env.SOURCE.idFromName('single-deck')).fetch(request);
  },
};
