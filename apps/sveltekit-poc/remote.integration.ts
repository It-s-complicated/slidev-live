import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse, stringify } from 'devalue';
import type { DraftEnvelope, DraftMessage, EditorSession, LeaseResult } from '../structured-poc/authoring-types.ts';
import type { GatewayResult } from './remote-transport.ts';

// Run with the local SvelteKit PoC already started. This exercises SvelteKit's
// generated HTTP endpoints and real celld, using one disposable, unplaced entry.
test('real SvelteKit remote commands and live queries synchronize two editors', { timeout: 20000 }, async () => {
  const origin = 'http://127.0.0.1:3050';
  const module = await (await fetch(`${origin}/src/lib/authoring.remote.ts`)).text();
  const remoteId = module.match(/__remote\.command\('([^/]+)\/createEditor'\)/)?.[1];
  assert.ok(remoteId, 'Start pnpm --filter @slidev-live/sveltekit-poc dev first');
  const endpoint = `${origin}/_app/remote/${remoteId}`;
  const payload = (arg: unknown) => arg === undefined ? '' : Buffer.from(stringify(arg)).toString('base64url');
  async function command<T>(name: string, arg?: unknown): Promise<T> {
    const response = await fetch(`${endpoint}/${name}`, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'x-sveltekit-pathname': '/', 'x-sveltekit-search': '' },
      body: JSON.stringify({ payload: payload(arg), refreshes: [] }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.type, 'result', JSON.stringify(result));
    return parse(result.data)._; // SvelteKit's single-flight result envelope
  }
  function ok<T>(result: GatewayResult<T>): T { assert.ok(result.ok, JSON.stringify(result)); return result.body; }
  const first = ok(await command<GatewayResult<EditorSession>>('createEditor'));
  const second = ok(await command<GatewayResult<EditorSession>>('createEditor'));
  assert.notEqual(first.id, second.id); assert.notEqual(first.accessToken, second.accessToken);
  const controllers = [new AbortController(), new AbortController()];
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  async function* frames(index: number) {
    const response = await fetch(`${endpoint}/watchDraft?payload=${payload([first, second][index]!.accessToken)}`, {
      headers: { accept: 'text/event-stream' }, signal: controllers[index]!.signal,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const reader = response.body!.getReader(); readers.push(reader);
    const decoder = new TextDecoder(); let pending = '';
    while (true) {
      const chunk = await reader.read(); assert.ok(!chunk.done, 'Live stream unexpectedly closed');
      pending += decoder.decode(chunk.value, { stream: true });
      let boundary: number;
      while ((boundary = pending.indexOf('\n\n')) >= 0) {
        const frame = pending.slice(0, boundary); pending = pending.slice(boundary + 2);
        if (!frame.startsWith('data: ')) continue;
        const node = JSON.parse(frame.slice(6));
        assert.equal(node.type, 'result', JSON.stringify(node));
        yield parse(node.result) as DraftMessage;
      }
    }
  }
  const streams = [frames(0), frames(1)];
  async function until(index: number, predicate: (frame: DraftMessage) => boolean) {
    while (true) { const { value } = await streams[index]!.next(); if (value && predicate(value)) return value; }
  }
  const entryId = `remote-smoke-${crypto.randomUUID()}`, target = `entry:${entryId}`;
  let current: DraftEnvelope | undefined, token: string | undefined, created = false;
  const mutate = (editor: EditorSession, kind: 'lease' | 'command', body: unknown) => command<GatewayResult<DraftEnvelope & Partial<LeaseResult>>>('mutateDraft', { accessToken: editor.accessToken, kind, body });
  try {
    const bootstrap = await Promise.all(streams.map(stream => stream.next()));
    assert.equal(bootstrap[0]!.value?.snapshot?.revision, bootstrap[1]!.value?.snapshot?.revision);
    current = ok(await mutate(first, 'command', { revision: bootstrap[0]!.value!.snapshot!.revision, command: { op: 'entry.create', id: entryId, entry: { type: 'markdown', text: '# Remote smoke' } } }));
    created = true;
    await Promise.all([0, 1].map(index => until(index, frame => frame.snapshot?.revision === current!.snapshot.revision)));
    const acquired = ok(await mutate(first, 'lease', { action: 'acquire', target }));
    token = acquired.token; assert.ok(token);
    const contested = await mutate(second, 'lease', { action: 'acquire', target });
    assert.ok(!contested.ok); assert.equal(contested.status, 409);
    current = ok(await mutate(first, 'command', { version: acquired.version, token, command: { op: 'entry.update', entryId, entry: { type: 'markdown', text: '# Accepted through a remote command' } } }));
    for (const index of [0, 1]) {
      const frame = await until(index, frame => frame.snapshot?.revision === current!.snapshot.revision);
      assert.deepEqual(frame.snapshot!.document.entries[entryId], { type: 'markdown', text: '# Accepted through a remote command' });
      assert.ok(!JSON.stringify(frame).includes(token));
      assert.ok(!JSON.stringify(frame).includes(first.accessToken));
    }
    const stale = await mutate(second, 'command', { revision: current.snapshot.revision - 1, command: { op: 'settings', settings: { title: 'must be rejected' } } });
    assert.ok(!stale.ok); assert.equal(stale.status, 409);
    const foreignOrigin = await fetch(`${endpoint}/createEditor`, { method: 'POST', headers: { Origin: 'https://foreign.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: '', refreshes: [] }) });
    assert.equal(foreignOrigin.status, 403);
    // A newly subscribed live query yields a complete current snapshot promptly.
    const reconnect = new AbortController();
    const response = await fetch(`${endpoint}/watchDraft?payload=${payload(second.accessToken)}`, { signal: reconnect.signal });
    const reader = response.body!.getReader();
    const initial = new TextDecoder().decode((await reader.read()).value);
    assert.match(initial, /data:/); reconnect.abort(); await reader.cancel().catch(() => {});
  } finally {
    if (token) {
      const released = await mutate(first, 'lease', { action: 'release', target, token });
      if (released.ok) current = released.body;
    }
    if (created && current) {
      const deleted = await mutate(first, 'command', { revision: current.snapshot.revision, command: { op: 'entry.delete', entryId } });
      assert.ok(deleted.ok, 'Could not remove disposable smoke entry');
    }
    controllers.forEach(controller => controller.abort());
    await Promise.all(readers.map(reader => reader.cancel().catch(() => {})));
  }
});
