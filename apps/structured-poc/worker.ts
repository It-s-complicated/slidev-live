import { DraftAuthority, initialState } from './authority.ts';
import { DraftError, object, requireThat } from './model.ts';
import { readJsonBody } from '../source-poc/protocol.mjs';
import type { DraftState, Editor } from './authoring-types.ts';

// The worker only needs this subset of celld's SQLite and cell binding APIs.
export interface StructuredState {
  storage: { sql: { exec(query: string, ...bindings: (string | number)[]): { toArray(): Record<string, unknown>[] } } };
}
export interface StructuredEnv {
  STRUCTURED_TOKEN?: string;
  DRAFT: { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } };
}

export class StructuredDocument {
  authority: DraftAuthority;
  constructor(state: StructuredState) {
    const sql = state.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS draft (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, snapshot TEXT NOT NULL)');
    sql.exec('INSERT OR IGNORE INTO draft (id, revision, snapshot) VALUES (1, 0, ?)', JSON.stringify(initialState()));
    this.authority = new DraftAuthority({
      load: () => {
        const row = sql.exec('SELECT snapshot FROM draft WHERE id = 1').toArray()[0];
        requireThat(row && typeof row.snapshot === 'string', 'storage', 'Stored draft is missing', 500);
        return JSON.parse(row.snapshot) as DraftState;
      },
      save: (snapshot, revision) => sql.exec('UPDATE draft SET revision = ?, snapshot = ? WHERE id = 1 AND revision = ? RETURNING revision', snapshot.revision, JSON.stringify(snapshot), revision).toArray().length === 1,
    });
  }
  async fetch(request: Request): Promise<Response> {
    try {
      if (request.method === 'GET') return Response.json({ snapshot: this.authority.snapshot() });
      requireThat(request.method === 'POST', 'method', 'Use GET or POST', 405);
      const body = await readJsonBody(request);
      object(body, 'request', ['owner', 'kind', 'body']);
      object(body.owner, 'owner', ['id', 'name']);
      requireThat(typeof body.owner.id === 'string' && /^[a-f0-9]{64}$/.test(body.owner.id), 'owner', 'Invalid editor session', 401);
      requireThat(typeof body.owner.name === 'string' && body.owner.name.length > 0 && body.owner.name.length <= 80, 'owner', 'Invalid editor name');
      requireThat(body.kind === 'lease' || body.kind === 'command', 'kind', 'Unknown request kind');
      const owner: Editor = { id: body.owner.id, name: body.owner.name };
      return Response.json(this.authority[body.kind](owner, body.body));
    } catch (error) {
      if (error instanceof Response) return error;
      if (error instanceof DraftError) return Response.json({ error: error.message, field: error.field }, { status: error.status });
      console.error('Draft authority failed:', error);
      return Response.json({ error: 'Durable operation failed. Read current state before retrying an uncertain write.' }, { status: 500 });
    }
  }
}
export default {
  fetch(request: Request, env: StructuredEnv): Response | Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/health' && request.method === 'GET') return Response.json({ service: 'slidev-live-structured-poc' });
    if (path !== '/draft') return new Response('Not found', { status: 404 });
    if (!env.STRUCTURED_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.STRUCTURED_TOKEN}`) return new Response('Unauthorized', { status: 401 });
    return env.DRAFT.get(env.DRAFT.idFromName('single-deck')).fetch(request);
  },
};
