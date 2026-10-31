import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { DraftAuthority, initialState, LEASE_MS } from './authority.ts';
import worker, { StructuredDocument } from './worker.ts';
import type { StructuredState } from './worker.ts';
import type { AuthorityLeaseResult, DraftStorage, Editor } from './authoring-types.ts';
import { markdown, slide } from './test-helpers.ts';

const alice = { id: 'a'.repeat(64), name: 'Alice · tab 1' }, bob = { id: 'b'.repeat(64), name: 'Alice · tab 2' };
function setup() {
  let state = initialState(), clock = 1000, serial = 0;
  const storage: DraftStorage = { load: () => structuredClone(state), save: (next, revision) => { assert.equal(revision, state.revision); state = structuredClone(next); return true; } };
  return { authority: new DraftAuthority(storage, { now: () => clock, token: () => `token-${++serial}` }), storage, tick: (ms: number) => { clock += ms; }, restart: () => new DraftAuthority(storage, { now: () => clock, token: () => `token-${++serial}` }) };
}
const acquire = (a: DraftAuthority, owner: Editor, target: string) => a.lease(owner, { action: 'acquire', target });
const update = (a: DraftAuthority, owner: Editor, target: string, lease: AuthorityLeaseResult, text: string, version = lease.version) => a.command(owner, { command: { op: 'entry.update', entryId: target.slice(6), entry: { type: 'markdown', text } }, token: lease.token, version });
const structural = (a: DraftAuthority, owner: Editor, command: unknown, revision = a.snapshot().revision) => a.command(owner, { command, revision });

test('leases enforce session ownership, hide tokens, renew/release, and do not advance draft revisions', () => {
  const { authority: a, tick } = setup(), target = 'entry:entry-intro';
  const first = acquire(a, alice, target);
  assert.equal(a.snapshot().revision, 0); assert.equal(a.snapshot().versions[target], 0);
  assert.ok(!JSON.stringify(a.snapshot()).includes(first.token));
  assert.throws(() => acquire(a, bob, target), /Already being edited/);
  assert.throws(() => a.lease(bob, { action: 'renew', target, token: first.token }), /Lease lost/);
  assert.throws(() => a.lease(bob, { action: 'release', target, token: first.token }), /Lease lost/);
  tick(5000); const renewed = a.lease(alice, { action: 'renew', target, token: first.token });
  assert.equal(renewed.snapshot.leases[target]?.expiresAt, 1000 + 5000 + LEASE_MS);
  a.lease(alice, { action: 'release', target, token: first.token });
  const second = acquire(a, bob, target); assert.notEqual(second.token, first.token);
  assert.throws(() => update(a, alice, target, first, 'delayed'), /Lease lost/);
  assert.equal(a.snapshot().revision, 0);
});

test('independent target writes succeed despite unrelated revisions; same-target stale versions do not', () => {
  const { authority: a } = setup(), intro = acquire(a, alice, 'entry:entry-intro'), summary = acquire(a, bob, 'entry:entry-summary');
  update(a, alice, 'entry:entry-intro', intro, '# A');
  update(a, bob, 'entry:entry-summary', summary, '# B');
  assert.equal(a.snapshot().revision, 2); assert.equal(markdown(a.snapshot().document.entries['entry-intro']).text, '# A');
  assert.throws(() => update(a, alice, 'entry:entry-intro', intro, 'stale'), /Target changed/);
  assert.throws(() => a.command(alice, { command: { op: 'entry.update', entryId: 'entry-intro', entry: { type: 'markdown', text: 'no lease' } }, version: 1 }), /Lease lost/);
});

test('presenter notes use their own session lease and scoped version, including deleted-target rejection', () => {
  const { authority: a } = setup(), target = 'notes:slide-intro';
  const lease = acquire(a, alice, target);
  const body = { command: { op: 'notes.update', slideId: 'slide-intro', notes: 'Notes with Unicode 🦄 and --> literal' }, token: lease.token, version: lease.version };
  assert.throws(() => a.command(bob, body), /Lease lost/);
  a.command(alice, body); assert.equal(slide(a.snapshot().document, 0).notes, body.command.notes);
  assert.throws(() => a.command(alice, body), /Target changed/);
  structural(a, alice, { op: 'slide.delete', slideId: 'slide-intro' });
  assert.throws(() => a.command(alice, { ...body, version: 1 }), /no longer exists/);
});

test('expiry/restart invalidate tokens and acquisition returns current content/version for comparison', () => {
  const fixture = setup(), a = fixture.authority, target = 'entry:entry-intro', first = acquire(a, alice, target);
  update(a, alice, target, first, 'Accepted before disconnect'); fixture.tick(LEASE_MS + 1);
  const replacement = acquire(a, bob, target); assert.equal(markdown(replacement.value).text, 'Accepted before disconnect'); assert.equal(replacement.version, 1);
  assert.throws(() => update(a, alice, target, first, 'old token', 1), /Lease lost/);
  const restarted = fixture.restart(); assert.deepEqual(restarted.snapshot().leases, {}); assert.notEqual(restarted.epoch, a.epoch);
  assert.throws(() => update(restarted, bob, target, replacement, 'old after restart', 1), /Lease lost/);
  const fresh = acquire(restarted, bob, target);
  assert.throws(() => update(restarted, bob, target, fresh, 'stale AI', 0), /Target changed/);
});

test('deletion cannot bypass another session lease, and placements can be removed without deleting content', () => {
  const { authority: a } = setup(); acquire(a, alice, 'entry:entry-chart');
  structural(a, bob, { op: 'placement.remove', placementId: 'placement-chart-results' });
  structural(a, bob, { op: 'placement.remove', placementId: 'placement-chart-detail' });
  assert.throws(() => structural(a, bob, { op: 'entry.delete', entryId: 'entry-chart' }), /being edited/);
  acquire(a, alice, 'notes:slide-intro');
  assert.throws(() => structural(a, bob, { op: 'slide.delete', slideId: 'slide-intro' }), /being edited/);
  structural(a, alice, { op: 'entry.delete', entryId: 'entry-chart' });
  assert.ok(!a.snapshot().leases['entry:entry-chart']);
});

test('revision checks reject reorder/delete conflicts; undo is conservative, single-step, and versions never rewind', () => {
  const { authority: a } = setup(), target = 'entry:entry-intro', lease = acquire(a, alice, target);
  update(a, alice, target, lease, 'New');
  structural(a, alice, { op: 'undo' }); assert.equal(a.snapshot().versions[target], 2);
  assert.equal(markdown(a.snapshot().document.entries['entry-intro']).text, '# Quarterly review\n\nResults and next steps.');
  assert.throws(() => structural(a, alice, { op: 'undo' }), /Undo is available/);
  structural(a, alice, { op: 'slide.move', slideId: 'slide-results', beforeId: 'slide-intro' });
  assert.throws(() => structural(a, bob, { op: 'slide.delete', slideId: 'slide-intro' }, 0), /Draft changed/);
  structural(a, bob, { op: 'settings', settings: { title: 'Intervening' } });
  assert.throws(() => structural(a, alice, { op: 'undo' }), /Undo is available/);
  acquire(a, alice, 'entry:entry-summary');
  assert.throws(() => structural(a, bob, { op: 'undo' }), /being edited/);
});

test('failed durability never publishes accepted state or consumes a revision', () => {
  const a = new DraftAuthority({ load: initialState, save: () => { throw new Error('disk full'); } });
  assert.throws(() => structural(a, alice, { op: 'settings', settings: { title: 'not durable' } }), /disk full/);
  assert.equal(a.snapshot().revision, 0); assert.equal(a.snapshot().document.title, 'Quarterly review');
});

test('worker persists accepted snapshots with SQLite CAS, rejects unauthorized/malformed/oversized requests, and restarts lease-free', async () => {
  const db = new DatabaseSync(':memory:');
  const state: StructuredState = { storage: { sql: { exec(query, ...args) { const stmt = db.prepare(query); return { toArray: () => stmt.all(...args) }; } } } };
  // celld's sql.exec executes immediately, unlike node:sqlite's prepared statements.
  state.storage.sql.exec = (query, ...args) => { const result = db.prepare(query).all(...args); return { toArray: () => result }; };
  let cell = new StructuredDocument(state);
  const env = { STRUCTURED_TOKEN: 'secret', DRAFT: { idFromName: () => 'one', get: () => cell } };
  const call = (payload?: unknown, auth = true) => worker.fetch(new Request('http://cell/draft', { method: payload === undefined ? 'GET' : 'POST', headers: { ...(auth ? { Authorization: 'Bearer secret' } : {}), 'Content-Type': 'application/json' }, body: payload === undefined ? undefined : typeof payload === 'string' ? payload : JSON.stringify(payload) }), env);
  assert.equal((await call(undefined, false)).status, 401);
  assert.equal((await call('{bad json')).status, 400);
  assert.equal((await call(' '.repeat(256 * 1024 + 1))).status, 413);
  const acquired = await (await call({ kind: 'lease', owner: alice, body: { action: 'acquire', target: 'entry:entry-intro' } })).json();
  const body = { kind: 'command', owner: alice, body: { command: { op: 'entry.update', entryId: 'entry-intro', entry: { type: 'markdown', text: '# Durable Unicode 🦄' } }, token: acquired.token, version: 0 } };
  assert.equal((await call(body)).status, 200); assert.equal((await call(body)).status, 409);
  cell = new StructuredDocument(state);
  const restarted = await (await call()).json(); assert.equal(restarted.snapshot.revision, 1); assert.deepEqual(restarted.snapshot.leases, {});
  assert.equal(restarted.snapshot.document.entries['entry-intro'].text, '# Durable Unicode 🦄');
  assert.equal((await call(body)).status, 409); db.close();
});
