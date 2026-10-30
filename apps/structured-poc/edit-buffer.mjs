const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export class EditBuffer {
  constructor(target, recovery) {
    this.target = target; this.value = recovery?.value; this.base = recovery?.base;
    this.version = recovery?.version; this.token = null; this.epoch = null;
    this.needsReview = Boolean(recovery); this.error = recovery ? 'Recovered input: acquire a lease and compare before saving.' : '';
    this.saving = false; this.changedAt = 0; this.expiresAt = 0;
  }
  get dirty() { return !same(this.value, this.base); }
  get editable() { return Boolean(this.token) && !this.needsReview; }
  acquire(result, now = Date.now()) {
    const retained = this.value !== undefined && (this.dirty || this.needsReview);
    this.token = result.token; this.epoch = result.snapshot.epoch;
    this.expiresAt = now + result.snapshot.leases[this.target].expiresAt - result.snapshot.serverTime;
    this.version = result.version; this.accepted = copy(result.value);
    if (!retained) { this.value = copy(result.value); this.base = copy(result.value); }
    this.needsReview = retained; this.error = retained ? 'Compare retained input with accepted content, then choose which to use.' : '';
  }
  chooseRetained() { this.base = copy(this.accepted); this.needsReview = false; this.error = ''; this.changedAt = Date.now(); }
  chooseAccepted() { this.value = copy(this.accepted); this.base = copy(this.accepted); this.needsReview = false; this.error = ''; }
  change(value, now = Date.now()) { this.value = copy(value); this.changedAt = now; this.error = ''; }
  lose(message) { this.token = null; this.needsReview = this.dirty || this.needsReview; this.error = message; }
  observe(snapshot, ownerId) {
    if (!this.token) return;
    const lease = snapshot.leases[this.target];
    if (snapshot.epoch !== this.epoch || !lease || lease.owner.id !== ownerId) this.lose('Lease lost. Input retained; reacquire and compare before saving.');
  }
  async save(api) {
    if (!this.editable || !this.dirty || this.saving) return;
    const value = copy(this.value), token = this.token;
    this.saving = true;
    try {
      const [kind, id] = this.target.split(':');
      const command = kind === 'entry' ? { op: 'entry.update', entryId: id, entry: value } : { op: 'notes.update', slideId: id, notes: value };
      const result = await api('command', { command, token, version: this.version });
      this.base = value; this.version = result.snapshot.versions[this.target]; this.error = '';
    } catch (error) {
      this.error = error.message;
      if (error.status !== 400) {
        this.lose(error.message);
        // A stale-version/uncertain write may still have a live lease. Release is
        // best effort; never retry the write with a new token automatically.
        await api('lease', { action: 'release', target: this.target, token }).catch(() => {});
      }
    } finally { this.saving = false; }
  }
  recovery() { return this.dirty || this.needsReview ? { value: this.value, base: this.base, version: this.version } : null; }
}
