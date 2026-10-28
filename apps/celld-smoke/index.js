export class SmokeCounter {
  constructor(state) {
    this.sql = state.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY, value INTEGER NOT NULL)');
    this.sql.exec('INSERT OR IGNORE INTO counter (id, value) VALUES (1, 0)');
  }

  fetch(request) {
    if (request.method === 'POST') {
      // One SQL statement avoids a read/await/write race between requests.
      const [row] = this.sql.exec('UPDATE counter SET value = value + 1 WHERE id = 1 RETURNING value').toArray();
      return Response.json(row);
    }
    if (request.method === 'DELETE') {
      this.sql.exec('UPDATE counter SET value = 0 WHERE id = 1');
      return Response.json({ value: 0 });
    }
    if (request.method === 'GET') {
      const [row] = this.sql.exec('SELECT value FROM counter WHERE id = 1').toArray();
      return Response.json(row);
    }
    return new Response('Method not allowed', { status: 405 });
  }
}

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/health' && request.method === 'GET') {
      return Response.json({ ok: true, service: 'slidev-live-smoke' });
    }
    if (path !== '/__smoke/counter') return new Response('Not found', { status: 404 });
    if (!env.SMOKE_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.SMOKE_TOKEN}`) {
      return new Response('Unauthorized', { status: 401 });
    }
    // A fixed name bounds the smoke test to one cell.
    return env.SMOKE_COUNTER.get(env.SMOKE_COUNTER.idFromName('probe')).fetch(request);
  },
};
