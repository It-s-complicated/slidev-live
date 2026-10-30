import { DraftAuthority, initialState } from './authority.mjs';
import { DraftError, object, requireThat } from './model.mjs';
import { readJsonBody } from '../source-poc/protocol.mjs';

export class StructuredDocument {
  constructor(state) {
    const sql = state.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS draft (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, snapshot TEXT NOT NULL)');
    sql.exec('INSERT OR IGNORE INTO draft (id, revision, snapshot) VALUES (1, 0, ?)', JSON.stringify(initialState()));
    this.authority = new DraftAuthority({
      load: () => JSON.parse(sql.exec('SELECT snapshot FROM draft WHERE id = 1').toArray()[0].snapshot),
      save: (snapshot, revision) => sql.exec('UPDATE draft SET revision = ?, snapshot = ? WHERE id = 1 AND revision = ? RETURNING revision', snapshot.revision, JSON.stringify(snapshot), revision).toArray().length === 1,
    });
  }
  async fetch(request) {
    try {
      if (request.method === 'GET') return Response.json({ snapshot: this.authority.snapshot() });
      requireThat(request.method === 'POST', 'method', 'Use GET or POST', 405);
      const body = await readJsonBody(request);
      object(body, 'request', ['owner', 'kind', 'body']);
      object(body.owner, 'owner', ['id', 'name']);
      requireThat(typeof body.owner.id === 'string' && /^[a-f0-9]{64}$/.test(body.owner.id), 'owner', 'Invalid editor session', 401);
      requireThat(typeof body.owner.name === 'string' && body.owner.name.length > 0 && body.owner.name.length <= 80, 'owner', 'Invalid editor name');
      requireThat(['lease', 'command'].includes(body.kind), 'kind', 'Unknown request kind');
      return Response.json(this.authority[body.kind](body.owner, body.body));
    } catch (error) {
      if (error instanceof Response) return error;
      if (error instanceof DraftError) return Response.json({ error: error.message, field: error.field }, { status: error.status });
      console.error('Draft authority failed:', error);
      return Response.json({ error: 'Durable operation failed. Read current state before retrying an uncertain write.' }, { status: 500 });
    }
  }
}
export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/health' && request.method === 'GET') return Response.json({ service: 'slidev-live-structured-poc' });
    if (path !== '/draft') return new Response('Not found', { status: 404 });
    if (!env.STRUCTURED_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.STRUCTURED_TOKEN}`) return new Response('Unauthorized', { status: 401 });
    return env.DRAFT.get(env.DRAFT.idFromName('single-deck')).fetch(request);
  },
};
