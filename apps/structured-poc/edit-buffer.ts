import type { BufferApi, BufferRecovery, DraftCommand, DraftSnapshot, EditValue, AuthorityLeaseResult } from './authoring-types.ts';

const copy = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value));
const same = (a: EditValue | undefined, b: EditValue | undefined) => JSON.stringify(a) === JSON.stringify(b);
export class EditBuffer {
  target: string;
  value: EditValue | undefined;
  base: EditValue | undefined;
  accepted: EditValue | undefined;
  version: number | undefined;
  token: string | null;
  epoch: string | null;
  needsReview: boolean;
  error: string;
  saving: boolean;
  changedAt: number;
  expiresAt: number;

  constructor(target: string, recovery?: BufferRecovery) {
    this.target = target; this.value = recovery?.value; this.base = recovery?.base;
    this.version = recovery?.version; this.token = null; this.epoch = null;
    this.needsReview = Boolean(recovery); this.error = recovery ? 'Recovered input: acquire a lease and compare before saving.' : '';
    this.saving = false; this.changedAt = 0; this.expiresAt = 0;
  }
  get dirty() { return !same(this.value, this.base); }
  get editable() { return Boolean(this.token) && !this.needsReview; }
  acquire(result: AuthorityLeaseResult, now = Date.now()) {
    const retained = this.value !== undefined && (this.dirty || this.needsReview);
    this.token = result.token; this.epoch = result.snapshot.epoch;
    const lease = result.snapshot.leases[this.target];
    this.expiresAt = lease ? now + lease.expiresAt - result.snapshot.serverTime : now;
    this.version = result.version; this.accepted = copy(result.value);
    if (!retained) { this.value = copy(result.value); this.base = copy(result.value); }
    this.needsReview = retained; this.error = retained ? 'Compare retained input with accepted content, then choose which to use.' : '';
  }
  chooseRetained() { this.base = copy(this.accepted); this.needsReview = false; this.error = ''; this.changedAt = Date.now(); }
  chooseAccepted() { this.value = copy(this.accepted); this.base = copy(this.accepted); this.needsReview = false; this.error = ''; }
  change(value: EditValue, now = Date.now()) { this.value = copy(value); this.changedAt = now; this.error = ''; }
  lose(message: string) { this.token = null; this.needsReview = this.dirty || this.needsReview; this.error = message; }
  observe(snapshot: DraftSnapshot, ownerId: string) {
    if (!this.token) return;
    const lease = snapshot.leases[this.target];
    if (snapshot.epoch !== this.epoch || !lease || lease.owner.id !== ownerId) this.lose('Lease lost. Input retained; reacquire and compare before saving.');
  }
  async save(api: BufferApi) {
    if (!this.editable || !this.dirty || this.saving || !this.token || this.value === undefined) return;
    const value = copy(this.value), token = this.token;
    this.saving = true;
    try {
      const kind = this.target.slice(0, this.target.indexOf(':'));
      const id = this.target.slice(this.target.indexOf(':') + 1);
      let command: DraftCommand;
      if (kind === 'entry' && typeof value !== 'string') command = { op: 'entry.update', entryId: id, entry: value };
      else if (kind === 'notes' && typeof value === 'string') command = { op: 'notes.update', slideId: id, notes: value };
      else throw Object.assign(new Error('Input does not match the edit target.'), { status: 400 });
      const result = await api('command', { command, token, version: this.version });
      this.base = value; this.version = result.snapshot.versions[this.target]; this.error = '';
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
      if (status !== 400) {
        this.lose(this.error);
        // A stale-version/uncertain write may still have a live lease. Release is
        // best effort; never retry the write with a new token automatically.
        await api('lease', { action: 'release', target: this.target, token }).catch(() => {});
      }
    } finally { this.saving = false; }
  }
  recovery(): BufferRecovery | null { return this.dirty || this.needsReview ? { value: this.value, base: this.base, version: this.version } : null; }
}
