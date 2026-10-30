import { initialDocument } from './catalogue.mjs';
import { applyCommand, DraftError, identifier, object, requireThat, validateDocument } from './model.mjs';

export const LEASE_MS = 15000;
export function targetValues(document) {
  return Object.fromEntries([
    ...Object.entries(document.entries).map(([id, value]) => [`entry:${id}`, value]),
    ...document.slides.map(slide => [`notes:${slide.id}`, slide.notes]),
  ]);
}
export function initialState() {
  const document = initialDocument();
  return { revision: 0, document, versions: Object.fromEntries(Object.keys(targetValues(document)).map(key => [key, 0])) };
}

// The cell calls this synchronously after reading each request body: validation, lease
// checks and durable compare-and-swap cannot interleave with another command.
export class DraftAuthority {
  constructor(storage, { now = Date.now, token = () => crypto.randomUUID() } = {}) {
    this.storage = storage; this.now = now; this.token = token;
    this.state = storage.load() ?? initialState(); validateDocument(this.state.document);
    this.leases = new Map(); this.history = new Map(); this.epoch = token(); this.sequence = 0;
  }
  expire() {
    for (const [key, lease] of this.leases) if (lease.expiresAt <= this.now()) { this.leases.delete(key); this.sequence++; }
  }
  snapshot() {
    this.expire();
    return structuredClone({ ...this.state, epoch: this.epoch, sequence: this.sequence, serverTime: this.now(),
      leases: Object.fromEntries([...this.leases].map(([key, { owner, expiresAt }]) => [key, { owner, expiresAt }])) });
  }
  target(key) {
    requireThat(typeof key === 'string' && /^(entry|notes):/.test(key), 'target', 'Use entry:<id> or notes:<slideId>');
    identifier(key.slice(key.indexOf(':') + 1), 'target');
    const values = targetValues(this.state.document);
    requireThat(Object.hasOwn(values, key), 'target', 'Target no longer exists', 409);
    return values[key];
  }
  verifyOwner(key, owner, token) {
    this.expire(); const lease = this.leases.get(key);
    requireThat(lease && lease.owner.id === owner.id && lease.token === token, 'lease', 'Lease lost or expired. Keep your input, reacquire, and compare before saving.', 409);
    return lease;
  }
  lease(owner, body) {
    object(body, 'lease', ['action', 'target', 'token']); this.expire(); this.target(body.target);
    let lease = this.leases.get(body.target);
    if (body.action === 'acquire') {
      requireThat(!lease, 'lease', `Already being edited by ${lease?.owner.name ?? 'another session'}`, 409);
      lease = { owner, token: this.token(), expiresAt: this.now() + LEASE_MS }; this.leases.set(body.target, lease);
    } else {
      lease = this.verifyOwner(body.target, owner, body.token);
      if (body.action === 'renew') lease.expiresAt = this.now() + LEASE_MS;
      else if (body.action === 'release') this.leases.delete(body.target);
      else throw new DraftError(400, 'action', 'Unknown lease action');
    }
    this.sequence++;
    return { snapshot: this.snapshot(), ...(body.action === 'release' ? {} : { token: lease.token, value: structuredClone(this.target(body.target)), version: this.state.versions[body.target] }) };
  }
  checkUnlocked(key, owner) {
    const lease = this.leases.get(key);
    requireThat(!lease || lease.owner.id === owner.id, 'lease', `Resource is being edited by ${lease?.owner.name}`, 409);
  }
  commit(document, owner, report) {
    const before = this.state, oldTargets = targetValues(before.document), nextTargets = targetValues(document);
    const versions = { ...before.versions };
    for (const key of new Set([...Object.keys(oldTargets), ...Object.keys(nextTargets)])) {
      if (JSON.stringify(oldTargets[key]) !== JSON.stringify(nextTargets[key])) versions[key] = (versions[key] ?? -1) + 1;
    }
    const next = { revision: before.revision + 1, document, versions };
    // Persist first. A storage failure must not acknowledge, publish or generate this edit.
    requireThat(this.storage.save(next, before.revision), 'revision', 'Durable state changed; reload before retrying', 409);
    this.state = next; this.sequence++;
    this.history.set(owner.id, { revision: next.revision, document: before.document });
    for (const key of this.leases.keys()) if (!Object.hasOwn(nextTargets, key)) this.leases.delete(key);
    return { snapshot: this.snapshot(), report };
  }
  command(owner, body) {
    object(body, 'request', ['command', 'revision', 'version', 'token']); this.expire();
    const c = body.command;
    requireThat(c && typeof c.op === 'string', 'command', 'Expected an operation');
    if (c.op === 'entry.update' || c.op === 'notes.update') {
      const key = c.op === 'entry.update' ? `entry:${c.entryId}` : `notes:${c.slideId}`;
      this.target(key); this.verifyOwner(key, owner, body.token);
      requireThat(Number.isSafeInteger(body.version) && body.version === this.state.versions[key], 'version', 'Target changed. Compare your retained input with current content.', 409);
    } else {
      requireThat(Number.isSafeInteger(body.revision) && body.revision === this.state.revision, 'revision', 'Draft changed. Review the current structure before trying again.', 409);
    }
    if (c.op === 'undo') {
      const previous = this.history.get(owner.id);
      requireThat(previous && previous.revision === this.state.revision, 'undo', 'Undo is available only for your last change, before any intervening edit or restart', 409);
      for (const key of this.leases.keys()) this.checkUnlocked(key, owner);
      validateDocument(previous.document);
      const result = this.commit(structuredClone(previous.document), owner, { undo: true });
      this.history.delete(owner.id); return result;
    }
    const { document, report } = applyCommand(this.state.document, c, key => this.checkUnlocked(key, owner));
    return this.commit(document, owner, report);
  }
}
