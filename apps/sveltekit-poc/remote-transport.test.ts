import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { test } from 'node:test';
import { DraftAuthority, initialState } from '../structured-poc/authority.ts';
import { createGateway } from '../structured-poc/gateway.ts';
import { createDraftSession } from '../structured-poc/session.ts';
import { DraftError } from '../structured-poc/model.ts';
import type { Editor, LeaseResult, DraftMessage } from '../structured-poc/authoring-types.ts';
import { createRemoteTransport } from './remote-transport.ts';

async function listen(server: Server, port = 0) {
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  return address.port;
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

test('remote bridge streams isolated sessions, leases, scoped mutations, source refreshes, reconnect snapshots, and cancellation', { timeout: 10000 }, async t => {
  let state = initialState();
  const authority = new DraftAuthority({ load: () => state, save: next => { state = next; return true; } });
  const cell = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer private-cell-token');
    try {
      let result = { snapshot: authority.snapshot() };
      if (req.method === 'POST') {
        let text = ''; for await (const chunk of req) text += chunk;
        const { owner, kind, body } = JSON.parse(text) as { owner: Editor; kind: 'command' | 'lease'; body: unknown };
        result = authority[kind](owner, body);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    } catch (failure) {
      res.writeHead(failure instanceof DraftError ? failure.status : 500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: String(failure) }));
    }
  });
  const cellPort = await listen(cell); t.after(() => close(cell));
  // Reserve a random port so this test can run alongside either development app.
  const probe = createServer(), gatewayPort = await listen(probe); await close(probe);
  let projectedRevision = -1;
  const gateway = createGateway(() => session, { port: gatewayPort, editorPort: 3050 });
  const session = createDraftSession(`http://127.0.0.1:${cellPort}`, 'private-cell-token', async () => { projectedRevision = state.revision; }, gateway.publish);
  await session.load();
  await listen(gateway.server, gatewayPort); t.after(() => close(gateway.server));
  const bridge = createRemoteTransport(`http://127.0.0.1:${gatewayPort}`);
  const a = await bridge.session(), b = await bridge.session();
  assert.ok(a.ok && b.ok);
  assert.notEqual(a.body.accessToken, b.body.accessToken);
  assert.notEqual(a.body.id, a.body.accessToken);
  assert.deepEqual(await bridge.source(a.body.id), { ok: false, status: 401, error: 'Editor session expired. Copy unsaved work before reloading.' });
  const streams = [a, b].map(editor => bridge.watch(editor.body.accessToken)[Symbol.asyncIterator]());
  t.after(() => Promise.all(streams.map(s => s.return?.())));
  for (const stream of streams) assert.equal((await stream.next()).value?.snapshot?.revision, 0);
  const lease = await bridge.mutate(a.body.accessToken, 'lease', { action: 'acquire', target: 'entry:entry-intro' });
  assert.ok(lease.ok);
  const token = (lease.body as unknown as LeaseResult).token;
  for (const stream of streams) {
    const frame = (await stream.next()).value;
    assert.equal(frame?.snapshot?.leases['entry:entry-intro']?.owner.id, a.body.id);
    assert.ok(!JSON.stringify(frame).includes(token));
    assert.ok(!JSON.stringify(frame).includes(a.body.accessToken));
  }
  const contested = await bridge.mutate(b.body.accessToken, 'lease', { action: 'acquire', target: 'entry:entry-intro' });
  assert.ok(!contested.ok); assert.equal(contested.status, 409);
  const saved = await bridge.mutate(a.body.accessToken, 'command', { command: { op: 'entry.update', entryId: 'entry-intro', entry: { type: 'markdown', text: '# From SvelteKit' } }, version: 0, token });
  assert.ok(saved.ok); assert.equal(saved.body.snapshot.revision, 1); assert.equal(projectedRevision, 1);
  for (const stream of streams) assert.equal((await stream.next()).value?.snapshot?.revision, 1);
  const source = await bridge.source(b.body.accessToken); assert.ok(source.ok); assert.match(source.body.source, /# From SvelteKit/);
  const stale = await bridge.mutate(b.body.accessToken, 'command', { revision: 0, command: { op: 'settings', settings: { title: 'stale' } } });
  assert.ok(!stale.ok); assert.equal(stale.status, 409);
  const fresh = bridge.watch(b.body.accessToken)[Symbol.asyncIterator]();
  assert.equal((await fresh.next()).value?.snapshot?.revision, 1);
  await fresh.return?.();
  // A pending next() must settle when SvelteKit cancels the request, even with
  // no future gateway data. Drain any projection frames before testing abort.
  const abort = new AbortController();
  const cancellable = bridge.watch(a.body.accessToken, abort.signal)[Symbol.asyncIterator]();
  await cancellable.next();
  const pending = cancellable.next();
  const rejected = assert.rejects(pending, /abort/i);
  abort.abort(); await rejected;
  await cancellable.return?.();
  const closing = bridge.watch(a.body.accessToken)[Symbol.asyncIterator]();
  await closing.next();
  const waiting = closing.next();
  const stopped = assert.rejects(waiting, /abort/i);
  await closing.return?.(); await stopped;
});
