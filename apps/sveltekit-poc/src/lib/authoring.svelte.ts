import { AcceptedState } from '../../accepted-state.ts';
import { ReactiveEditBuffer } from './edit-buffer.svelte.ts';
import { createEditor, getSource, mutateDraft } from './authoring.remote.ts';
import type { GatewayResult } from '../../remote-transport.ts';
import type { ApiPath, ApiRequest, AuthoringApi, BufferRecovery, DraftCommand, DraftMessage, DraftSnapshot, EditorSession, PreviewState, Projection } from '../../../structured-poc/authoring-types.ts';

const message = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
function unwrap<T>(result: GatewayResult<T>): T {
  if (!result.ok) throw Object.assign(new Error(result.error), { status: result.status });
  return result.body;
}

export class Authoring {
  snapshot = $state.raw<DraftSnapshot>();
  projection = $state.raw<Projection>({ revision: -1 });
  preview = $state<PreviewState>('starting');
  previewVersion = $state(-1);
  owner = $state.raw<EditorSession>();
  connected = $state(false);
  error = $state('');
  notice = $state('');
  busy = $state(false);
  buffers = $state<Record<string, ReactiveEditBuffer>>({});
  dirty = $derived(Object.values(this.buffers).some(b => b.dirty || b.needsReview));
  private accepted = new AcceptedState();
  private stopped = false;
  private renewing = false;
  private recoveryKey = 'sveltekit-poc:recovery';
  // Effects can observe the draft before onMount runs mount(). Persisting then
  // would overwrite the recovery record with empty buffers before it is read.
  private restored = false;

  persist = () => {
    if (!this.restored) return;
    try {
      sessionStorage.setItem(this.recoveryKey, JSON.stringify(Object.fromEntries(
        Object.entries(this.buffers).map(([key, b]) => [key, b.recovery()]).filter(([, value]) => value),
      )));
    } catch {
      this.error = 'Browser recovery storage unavailable. Copy unsaved input before leaving.';
    }
  };

  receive(data: DraftMessage) {
    if (this.stopped) return;
    this.accepted.apply(data);
    this.snapshot = this.accepted.snapshot;
    this.projection = this.accepted.projection;
    this.preview = this.accepted.preview;
    this.previewVersion = this.accepted.previewVersion;
    if (this.snapshot && this.owner) for (const buffer of Object.values(this.buffers)) buffer.observe(this.snapshot, this.owner.id);
    this.persist();
  }

  observe(data: DraftMessage | undefined, connected: boolean) {
    if (this.stopped) return;
    this.connected = connected && !!data?.snapshot && !data.unavailable;
    if (!this.connected) {
      for (const buffer of Object.values(this.buffers)) if (buffer.token) buffer.lose('Connection lost. Reacquire and compare retained input before saving.');
      this.persist();
    }
    if (data && !data.unavailable) this.receive(data);
  }

  // Adapt the shared buffer protocol to typed remote functions, retaining status
  // codes so validation errors and uncertain writes keep their distinct behavior.
  api: AuthoringApi = (async (path: ApiPath, body?: ApiRequest) => {
    if (!this.owner) throw new Error('No editor session');
    if (path === 'source') {
      const source = getSource(this.owner.accessToken);
      await source.refresh();
      return unwrap(await source);
    }
    if (path !== 'command' && path !== 'lease') throw new Error('Unsupported editor operation');
    const result = unwrap(await mutateDraft({ accessToken: this.owner.accessToken, kind: path, body }));
    this.receive(result);
    return result;
  }) as AuthoringApi;

  async command(command: DraftCommand, revision = this.snapshot?.revision) {
    if (!this.connected || this.busy || revision === undefined) return;
    this.busy = true;
    this.error = ''; this.notice = '';
    try {
      const result = await this.api('command', { command, revision });
      const report = result.report;
      this.notice = report && 'removedPlacements' in report && report.removedPlacements.length
        ? `Removed ${report.removedPlacements.length} placement(s). Newly unplaced entries: ${report.becameUnplaced.join(', ') || 'none'}. Content retained.`
        : `Accepted revision ${result.snapshot.revision}.`;
      return result;
    } catch (failure) { this.error = message(failure); }
    finally { this.busy = false; }
  }

  async acquire(target: string) {
    if (!this.connected) return;
    const buffer = this.buffers[target] ??= new ReactiveEditBuffer(target);
    if (buffer.token) return;
    try { buffer.acquire(await this.api('lease', { action: 'acquire', target })); }
    catch (failure) { buffer.error = message(failure); }
    this.persist();
  }
  async save(target: string) {
    if (!this.connected) return;
    await this.buffers[target]?.save(this.api);
    this.persist();
  }
  async finish(target: string) {
    const buffer = this.buffers[target];
    if (!this.connected || !buffer || buffer.saving) return;
    await this.save(target);
    if (buffer.dirty || buffer.needsReview || !buffer.token) return;
    try {
      await this.api('lease', { action: 'release', target, token: buffer.token });
      buffer.token = null; buffer.error = '';
    } catch (failure) { buffer.lose(message(failure)); }
    this.persist();
  }
  change(target: string, value: Parameters<ReactiveEditBuffer['change']>[0]) {
    if (!this.connected || !this.buffers[target]?.editable) return;
    this.buffers[target].change(value); this.persist();
  }
  beforeUnload = (event: BeforeUnloadEvent) => {
    if (this.dirty) { event.preventDefault(); event.returnValue = ''; }
  };
  suspend = () => {
    for (const buffer of Object.values(this.buffers)) {
      if (!buffer.token) continue;
      // Remote commands are best effort on pagehide; server lease expiry handles
      // abrupt closure. Never persist session credentials or lease tokens.
      void this.api('lease', { action: 'release', target: buffer.target, token: buffer.token }).catch(() => {});
      buffer.lose('Tab suspended. Reacquire and compare retained input.');
    }
    this.persist();
  };

  private async tick() {
    const now = Date.now();
    for (const buffer of Object.values(this.buffers)) {
      if (buffer.token && buffer.expiresAt <= now) buffer.lose('Lease expired. Reacquire and compare retained input.');
      if (this.connected && buffer.editable && buffer.dirty && !buffer.error && now - buffer.changedAt >= 750) void this.save(buffer.target);
    }
    if (this.renewing || !this.connected) return;
    this.renewing = true;
    try {
      for (const buffer of Object.values(this.buffers)) {
        if (!buffer.token || buffer.expiresAt - now > 10000) continue;
        const token = buffer.token;
        try {
          const result = await this.api('lease', { action: 'renew', target: buffer.target, token });
          const lease = result.snapshot.leases[buffer.target];
          if (buffer.token === token && lease) buffer.expiresAt = Date.now() + lease.expiresAt - result.snapshot.serverTime;
        } catch (failure) { buffer.lose(message(failure)); }
      }
    } finally { this.renewing = false; this.persist(); }
  }

  mount() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(this.recoveryKey) || '{}') as Record<string, BufferRecovery>;
      for (const [key, work] of Object.entries(saved)) this.buffers[key] = new ReactiveEditBuffer(key, work);
    } catch { this.error = 'Could not read retained input. Copy important work before clearing storage.'; }
    finally { this.restored = true; }
    void createEditor().then(result => { if (!this.stopped) this.owner = unwrap(result); }).catch(failure => { this.error = message(failure); });
    const timer = setInterval(() => void this.tick(), 250);
    return () => { this.suspend(); this.stopped = true; clearInterval(timer); };
  }
}
