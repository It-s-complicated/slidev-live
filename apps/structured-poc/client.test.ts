import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLiveQueryCollection, eq } from '@tanstack/vue-db';
import { reactive } from 'vue';
import { DraftAuthority, initialState } from './authority.ts';
import { createAcceptedCollection } from './sync.ts';
import { EditBuffer } from './edit-buffer.ts';
import type { AcquireLeaseRequest, AuthorityLeaseResult, RenewLeaseRequest, SnapshotResult } from './authoring-types.ts';
import { markdown } from './test-helpers.ts';

const owner = { id: 'a'.repeat(64), name: 'Alice' };
function setup() {
  let state = initialState();
  const authority = new DraftAuthority({ load: () => state, save: next => { state = next; return true; } });
  function api(kind: 'lease', body: AcquireLeaseRequest | RenewLeaseRequest): Promise<AuthorityLeaseResult>;
  function api(kind: 'command' | 'lease', body: unknown): Promise<SnapshotResult>;
  async function api(kind: 'command' | 'lease', body: unknown): Promise<SnapshotResult> { return authority[kind](owner, body); }
  return { authority, api };
}

test('accepted snapshots atomically publish content/references, reject stale snapshots and refresh on restart', async () => {
  const { authority: a } = setup(), adapter = createAcceptedCollection(), collection = adapter.collection;
  const query = createLiveQueryCollection({ query: q => q.from({ row: collection }).where(({ row }) => eq(row.kind, 'entry')).select(({ row }) => ({ id: row.id, value: row.value })) });
  const stop = collection.subscribeChanges(() => {
    const values = [...collection.values()], entryIds = new Set(values.filter(row => row.kind === 'entry').map(row => row.entityId));
    for (const row of values.filter(row => row.kind === 'placement')) assert.ok(entryIds.has(row.entryId));
  });
  const first = a.snapshot(); assert.equal(adapter.apply(first), true); await query.preload(); assert.equal(query.size, 4);
  let result = a.command(owner, { command: { op: 'entry.create', id: 'new', entry: { type: 'markdown', text: '# New' } }, revision: 0 }); adapter.apply(result.snapshot);
  result = a.command(owner, { command: { op: 'placement.insert', id: 'new-placement', entryId: 'new', slideId: 'slide-intro', slot: 'default' }, revision: 1 });
  adapter.apply(result.snapshot); assert.equal(query.size, 5);
  assert.equal(adapter.apply(first), false); assert.equal(collection.size, 15);
  const lease = a.lease(owner, { action: 'acquire', target: 'entry:new' });
  assert.equal(adapter.apply(lease.snapshot), true); assert.equal(adapter.apply(result.snapshot), false);
  const restarted = { ...lease.snapshot, epoch: 'new-epoch', sequence: 0, leases: {} };
  assert.equal(adapter.apply(restarted), true);
  assert.equal(adapter.apply(lease.snapshot), false); // Delayed response from a retired authority epoch.
  stop.unsubscribe(); await query.cleanup(); await collection.cleanup();
});

test('edit buffer saves are scoped, preserve typing during an in-flight save, and work with Vue proxies', async () => {
  const { authority, api } = setup(), target = 'entry:entry-intro';
  const buffer = reactive(new EditBuffer(target)); buffer.acquire(await api('lease', { action: 'acquire', target }));
  buffer.change({ type: 'markdown', text: '# First' });
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const save = buffer.save(async (kind, body) => { await gate; return api(kind, body); });
  buffer.change({ type: 'markdown', text: '# Typed during save' }); release(); await save;
  assert.equal(markdown(buffer.base).text, '# First'); assert.equal(markdown(buffer.value).text, '# Typed during save'); assert.equal(buffer.dirty, true);
  await buffer.save(api); assert.equal(buffer.dirty, false); assert.equal(buffer.version, 2);
  assert.equal(markdown(authority.snapshot().document.entries['entry-intro']).text, '# Typed during save');
});

test('validation rejection retains input, and uncertain/stale writes pause rather than retry', async () => {
  const { api, authority } = setup(), target = 'entry:entry-intro', buffer = new EditBuffer(target);
  buffer.acquire(await api('lease', { action: 'acquire', target })); buffer.change({ type: 'markdown', text: '{{unsupported}}' });
  await buffer.save(api); assert.equal(buffer.dirty, true); assert.ok(buffer.token); assert.match(buffer.error, /Expressions/);
  buffer.change({ type: 'markdown', text: 'Retain me' }); let writes = 0;
  await buffer.save(async kind => { if (kind === 'command') { writes++; throw new Error('network outcome unknown'); } return { snapshot: authority.snapshot() }; });
  assert.equal(writes, 1); assert.equal(buffer.token, null); assert.equal(markdown(buffer.value).text, 'Retain me');
  await buffer.save(api); assert.equal(writes, 1); assert.ok(buffer.recovery());
});

test('lease loss/restart and recovered local input require explicit comparison after reacquisition', async () => {
  const { api, authority } = setup(), target = 'entry:entry-intro', buffer = new EditBuffer(target);
  const first = await api('lease', { action: 'acquire', target }); buffer.acquire(first);
  buffer.change({ type: 'markdown', text: 'My unsaved text' });
  buffer.observe({ ...authority.snapshot(), epoch: 'restarted', leases: {} }, owner.id);
  assert.equal(buffer.token, null); assert.equal(markdown(buffer.value).text, 'My unsaved text');
  await api('lease', { action: 'release', target, token: first.token });
  const recovered = new EditBuffer(target, JSON.parse(JSON.stringify(buffer.recovery())));
  recovered.acquire(await api('lease', { action: 'acquire', target }));
  assert.equal(recovered.editable, false); assert.equal(recovered.needsReview, true);
  let saved = false; await recovered.save(async () => { saved = true; throw new Error('Unexpected save'); }); assert.equal(saved, false);
  recovered.chooseRetained(); assert.equal(recovered.editable, true); await recovered.save(api); assert.equal(recovered.dirty, false);
  recovered.lose('Disconnected'); await api('lease', { action: 'release', target, token: authority.leases.get(target)!.token });
  recovered.change({ type: 'markdown', text: 'Discard me explicitly' }); recovered.acquire(await api('lease', { action: 'acquire', target })); recovered.chooseAccepted();
  assert.equal(markdown(recovered.value).text, 'My unsaved text'); assert.equal(recovered.recovery(), null);
});
