import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AcceptedState } from './accepted-state.ts';
import { DraftAuthority, initialState } from '../structured-poc/authority.ts';

test('whole snapshots stay atomic and reject stale revisions, coordination sequences, and retired epochs', () => {
  let state = initialState();
  const authority = new DraftAuthority({ load: () => state, save: next => { state = next; return true; } });
  const view = new AcceptedState(), first = authority.snapshot();
  view.apply({ snapshot: first });
  const owner = { id: 'a'.repeat(64), name: 'Alice' };
  const created = authority.command(owner, { revision: 0, command: { op: 'entry.create', id: 'new', entry: { type: 'markdown', text: '# New' } } });
  const placed = authority.command(owner, { revision: 1, command: { op: 'placement.insert', id: 'new-placement', entryId: 'new', slideId: 'slide-intro', slot: 'default' } });
  view.apply(placed);
  assert.equal(view.apply(created), false);
  assert.equal(view.snapshot?.revision, 2);
  for (const slide of view.snapshot!.document.slides) for (const slot of Object.values(slide.slots)) for (const placement of slot) assert.ok(view.snapshot!.document.entries[placement.entryId]);
  const leased = authority.lease(owner, { action: 'acquire', target: 'entry:new' });
  view.apply(leased);
  assert.equal(view.apply(placed), false);
  const restarted = { ...leased.snapshot, epoch: 'restarted', sequence: 0, leases: {} };
  assert.equal(view.apply({ snapshot: restarted }), true);
  assert.equal(view.apply(leased), false);
  assert.equal(view.snapshot?.epoch, 'restarted');
  assert.deepEqual(view.snapshot.leases, {});
});

test('preview restarts advance independently of snapshots and ignore delayed responses', () => {
  const authority = new DraftAuthority({ load: initialState, save: () => true });
  const snapshot = authority.snapshot(), view = new AcceptedState();
  view.apply({ snapshot, preview: 'ready', previewVersion: 1, projection: { revision: 0 } });
  view.apply({ snapshot: { ...snapshot, sequence: snapshot.sequence + 1 } });
  assert.equal(view.apply({ snapshot, preview: 'ready', previewVersion: 3 }), false);
  assert.equal(view.previewVersion, 3);
  view.apply({ snapshot, preview: 'starting', previewVersion: 2, projection: { revision: -1 } });
  assert.equal(view.preview, 'ready');
  assert.equal(view.projection.revision, 0);
});
