import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import type { Server } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { DraftAuthority, initialState } from './authority.ts';
import { createGateway } from './gateway.ts';
import { DraftError, generate } from './model.ts';
import { materialize } from './projection.ts';
import { createDraftSession } from './session.ts';
import type { DraftSession, SessionEnvelope } from './session.ts';
import type { DraftEnvelope, Editor } from './authoring-types.ts';
import { errorMessage } from './errors.ts';
import { success } from './test-helpers.ts';

const owner = { id: 'a'.repeat(64), name: 'Alice' };
async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
async function cellServer(t: TestContext) {
  let state = initialState();
  const a = new DraftAuthority({ load: () => state, save: next => { state = next; return true; } });
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer secret');
    try {
      let result = { snapshot: a.snapshot() };
      if (req.method === 'POST') {
        let text = ''; for await (const chunk of req) text += chunk;
        const payload = JSON.parse(text) as { kind: 'command' | 'lease'; owner: Editor; body: unknown }; result = a[payload.kind](payload.owner, payload.body);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    } catch (error) { res.writeHead(error instanceof DraftError ? error.status : 500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: errorMessage(error) })); }
  });
  const url = await listen(server); t.after(() => close(server)); return { a, url };
}

test('serialized acceptance survives projection failure and reconstructs deterministic files without unchanged rewrites', async t => {
  const { url } = await cellServer(t), directory = await mkdtemp(join(tmpdir(), 'structured-projection-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let fail = false; const notifications: SessionEnvelope[] = [];
  const session = createDraftSession(url, 'secret', async document => { if (fail) throw new Error('disk full'); await materialize(document, directory); }, value => notifications.push(value));
  await session.load(); const first = await stat(join(directory, 'slides.md'));
  await session.load(); assert.equal((await stat(join(directory, 'slides.md'))).mtimeMs, first.mtimeMs);
  fail = true;
  const accepted = await session.mutate(owner, 'command', { command: { op: 'settings', settings: { title: 'Durably saved despite projection error' } }, revision: 0 });
  assert.equal(accepted.status, 200); const body = success(accepted);
  assert.equal(body.snapshot.revision, 1); assert.equal(body.projection.revision, 0); assert.equal(body.projection.error, 'disk full');
  assert.equal(notifications.at(-1)?.snapshot?.document.title, 'Durably saved despite projection error');
  fail = false; await session.load(); const expected = await readFile(join(directory, 'slides.md'), 'utf8');
  await rm(directory, { recursive: true });
  await createDraftSession(url, 'secret', document => materialize(document, directory)).load();
  assert.equal(await readFile(join(directory, 'slides.md'), 'utf8'), expected);
  assert.match(await readFile(join(directory, 'components/BarChart.vue'), 'utf8'), /No data yet/);
  session.preview('error'); assert.equal(session.current().snapshot?.revision, 1); assert.equal(session.current().preview, 'error');
});

test('preview transitions have independent versions in responses, notifications and reconnect snapshots', async t => {
  const { url } = await cellServer(t), notifications: SessionEnvelope[] = [];
  const session = createDraftSession(url, 'secret', async () => {}, message => notifications.push(message));
  await session.load();
  session.preview('ready');
  const captured = success(await session.load());
  session.preview('starting');
  const starting = session.current();
  assert.ok(starting.previewVersion > captured.previewVersion);
  assert.equal(starting.snapshot?.sequence, captured.snapshot.sequence);
  session.preview('ready');
  const ready = session.current();
  assert.ok(ready.previewVersion > starting.previewVersion);
  assert.deepEqual(notifications.at(-1), ready);
  assert.equal(captured.preview, 'ready');
  assert.equal(starting.preview, 'starting');
  assert.equal(success(await session.load()).previewVersion, ready.previewVersion);
  session.preview('ready');
  assert.equal(session.current().previewVersion, ready.previewVersion);
});

test('gateway authenticates isolated tab sessions and broadcasts bootstrap/accepted/lease snapshots to both editors', async t => {
  const { url } = await cellServer(t); let session: DraftSession | undefined;
  const gateway = createGateway(() => session), base = await listen(gateway.server); t.after(() => close(gateway.server));
  session = createDraftSession(url, 'secret', async () => {}, gateway.publish); await session.load();
  const request = (path: string, body?: unknown, accessToken?: string | null, extra: Record<string, string> = {}, signal?: AbortSignal) => new Promise<Response>((resolve, reject) => {
    const req = httpRequest(base + '/api/' + path, { method: body === undefined ? 'GET' : 'POST', signal, headers: { Host: '127.0.0.1:3042', Origin: 'http://127.0.0.1:3040', 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...extra } }, res => resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status: res.statusCode })));
    req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  assert.equal((await request('snapshot')).status, 401);
  assert.equal((await request('session', {}, null, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await request('session', {}, null, { Host: 'evil.example' })).status, 403);
  const first = await (await request('session', {})).json(), second = await (await request('session', {})).json();
  assert.notEqual(first.id, second.id); assert.notEqual(first.accessToken, first.id);
  assert.equal((await request('snapshot', undefined, first.id)).status, 401);
  const controllers = [new AbortController(), new AbortController()];
  t.after(() => controllers.forEach(c => c.abort()));
  const streams = await Promise.all([first, second].map((editor, i) => request('events', undefined, editor.accessToken, {}, controllers[i]!.signal)));
  const readers = streams.map(r => { assert.ok(r.body); return r.body.getReader(); });
  async function next(reader: ReadableStreamDefaultReader<Uint8Array>) {
    const { value } = await reader.read();
    return new TextDecoder().decode(value).split('\n\n').filter(frame => frame.startsWith('data: ')).map(frame => JSON.parse(frame.slice(6)) as DraftEnvelope);
  }
  for (const reader of readers) assert.equal((await next(reader))[0]?.snapshot.revision, 0);
  const captured = await (await request('source', undefined, second.accessToken)).json();
  assert.deepEqual(captured, { source: generate(session.current().snapshot?.document), revision: 0 });
  const leased = await (await request('lease', { action: 'acquire', target: 'entry:entry-intro' }, first.accessToken)).json();
  for (const reader of readers) {
    const frame = (await next(reader)).at(-1); assert.ok(frame); assert.equal(frame.snapshot.leases['entry:entry-intro']?.owner.id, first.id);
    assert.ok(!JSON.stringify(frame).includes(first.accessToken)); assert.ok(!JSON.stringify(frame).includes(leased.token));
  }
  assert.equal((await request('lease', { action: 'acquire', target: 'entry:entry-intro' }, second.accessToken)).status, 409);
  const saved = await (await request('command', { command: { op: 'entry.update', entryId: 'entry-intro', entry: { type: 'markdown', text: '# Shared edit' } }, token: leased.token, version: 0 }, first.accessToken)).json();
  assert.equal(saved.snapshot.revision, 1);
  for (const reader of readers) assert.deepEqual((await next(reader)).at(-1)?.snapshot.document.entries['entry-intro'], { type: 'markdown', text: '# Shared edit' });
  const refreshed = await (await request('source', undefined, second.accessToken)).json();
  assert.deepEqual(refreshed, { source: generate(saved.snapshot.document), revision: 1 });
  assert.ok(refreshed.revision > captured.revision);
  assert.ok(!captured.source.includes('# Shared edit'));
  assert.match(refreshed.source, /# Shared edit/);
  // A new/reconnecting subscription begins with the latest complete revision.
  const response = await request('snapshot', undefined, second.accessToken); assert.equal((await response.json()).snapshot.revision, 1);
  const invalid = await request('command', { command: { op: 'settings', settings: { title: 'stale' } }, revision: 0 }, second.accessToken); assert.equal(invalid.status, 409);
  controllers.forEach(c => c.abort());
});
