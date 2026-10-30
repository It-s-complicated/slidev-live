import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { eq, useLiveQuery } from '@tanstack/vue-db';
import { createAcceptedCollection } from '../../sync.mjs';
import { EditBuffer } from '../../edit-buffer.mjs';

export function useAuthoring() {
  const accepted = createAcceptedCollection();
  const view = kind => useLiveQuery(q => q.from({ row: accepted.collection }).where(({ row }) => eq(row.kind, kind)).orderBy(({ row }) => row.position).select(({ row }) => ({ id: row.id, entityId: row.entityId, kind: row.kind, position: row.position, value: row.value, slideId: row.slideId, slot: row.slot, entryId: row.entryId })));
  const settings = view('settings'), slides = view('slide'), entries = view('entry'), placements = view('placement');
  const snapshot = shallowRef(), owner = ref(), connected = ref(false), error = ref(''), notice = ref('');
  const projection = ref({ revision: -1 }), preview = ref('starting'), previewVersion = ref(-1), busy = ref(false), buffers = reactive({});
  let stopped = false, controller, timer, renewing = false;
  const recoveryKey = 'structured-poc:recovery';
  function persist() {
    const work = Object.fromEntries(Object.entries(buffers).map(([key, buffer]) => [key, buffer.recovery()]).filter(([, value]) => value));
    try { sessionStorage.setItem(recoveryKey, JSON.stringify(work)); }
    catch { error.value = 'Browser recovery storage unavailable. Copy your unsaved input before leaving.'; }
  }
  function receive(message) {
    if (stopped) return;
    if (message.unavailable) { disconnect('Authority unavailable. Input retained; reacquire after reconnect.'); return; }
    const s = message.snapshot;
    if (!s) return;
    connected.value = true;
    // Preview IPC advances independently of accepted snapshots and delayed command responses.
    if (message.previewVersion > previewVersion.value) {
      preview.value = message.preview; previewVersion.value = message.previewVersion;
    }
    const applied = accepted.apply(s);
    if (!applied && snapshot.value && (s.revision < snapshot.value.revision || s.epoch !== snapshot.value.epoch || s.sequence < snapshot.value.sequence)) return;
    if (applied) {
      snapshot.value = s;
      for (const buffer of Object.values(buffers)) buffer.observe(s, owner.value.id);
      persist();
    }
    projection.value = message.projection;
  }
  function disconnect(message) {
    connected.value = false;
    for (const buffer of Object.values(buffers)) if (buffer.token) buffer.lose(message);
    persist();
  }
  async function api(path, body) {
    const response = await fetch(`/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(owner.value ? { Authorization: `Bearer ${owner.value.accessToken}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
    const result = await response.json();
    if (!response.ok) { const failure = new Error(result.error || 'Request rejected'); failure.status = response.status; throw failure; }
    if (result.snapshot) receive(result);
    return result;
  }
  async function connect() {
    try { owner.value = await api('session', {}); }
    catch (failure) { error.value = failure.message; return; }
    while (!stopped) {
      try {
        controller = new AbortController();
        const response = await fetch('/api/events', { headers: { Authorization: `Bearer ${owner.value.accessToken}` }, signal: controller.signal });
        if (!response.ok || !response.body) throw new Error('Subscription rejected. Copy work and reload if your session expired.');
        const reader = response.body.getReader(), decoder = new TextDecoder(); let pending = '';
        while (!stopped) {
          const chunk = await reader.read(); if (chunk.done) break;
          pending += decoder.decode(chunk.value, { stream: true });
          let index;
          while ((index = pending.indexOf('\n\n')) >= 0) {
            const frame = pending.slice(0, index); pending = pending.slice(index + 2);
            if (frame.startsWith('data: ')) receive(JSON.parse(frame.slice(6)));
          }
        }
        if (!stopped) disconnect('Disconnected. Input retained; reconnecting. Reacquire before saving.');
      } catch (failure) {
        if (!stopped) { error.value = failure.message; disconnect('Connection lost. Input retained; reacquire and compare after reconnect.'); }
      }
      if (!stopped) await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  async function command(command, revision = snapshot.value.revision) {
    if (!connected.value || busy.value) return;
    busy.value = true; error.value = ''; notice.value = '';
    try {
      const result = await api('command', { command, revision });
      const report = result.report;
      notice.value = report?.removedPlacements?.length ? `Removed ${report.removedPlacements.length} placement(s). Newly unplaced entries: ${report.becameUnplaced.join(', ') || 'none'}. All content was retained.` : `Accepted revision ${result.snapshot.revision}.`;
      return result;
    } catch (failure) { error.value = failure.message; }
    finally { busy.value = false; }
  }
  async function acquire(target) {
    if (!connected.value) return;
    if (!buffers[target]) buffers[target] = new EditBuffer(target);
    const buffer = buffers[target];
    if (buffer.token) return;
    try { buffer.acquire(await api('lease', { action: 'acquire', target })); }
    catch (failure) { buffer.error = failure.message; }
    persist();
  }
  async function save(target) { await buffers[target]?.save(api); persist(); }
  async function finish(target) {
    const buffer = buffers[target]; if (!buffer || buffer.saving) return;
    await save(target);
    if (buffer.dirty || buffer.needsReview || !buffer.token) return;
    try { await api('lease', { action: 'release', target, token: buffer.token }); buffer.token = null; buffer.error = ''; }
    catch (failure) { buffer.lose(failure.message); }
    persist();
  }
  function change(target, value) {
    if (!connected.value || !buffers[target]?.editable) return;
    buffers[target].change(value); persist();
  }
  const dirty = computed(() => Object.values(buffers).some(buffer => buffer.dirty || buffer.needsReview));
  function beforeUnload(event) { if (dirty.value) { event.preventDefault(); event.returnValue = ''; } }
  function releaseOnPageHide() {
    for (const buffer of Object.values(buffers)) {
      if (!buffer.token) continue;
      fetch('/api/lease', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.value.accessToken}` }, body: JSON.stringify({ action: 'release', target: buffer.target, token: buffer.token }) }).catch(() => {});
      buffer.lose('Tab suspended. Reacquire and compare retained input before saving.');
    }
    persist();
  }
  onMounted(() => {
    try { for (const [key, work] of Object.entries(JSON.parse(sessionStorage.getItem(recoveryKey) || '{}'))) buffers[key] = new EditBuffer(key, work); }
    catch { error.value = 'Could not read recovery storage. Do not clear browser storage if it contains important input.'; }
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', releaseOnPageHide);
    connect();
    timer = setInterval(async () => {
      const now = Date.now();
      for (const buffer of Object.values(buffers)) {
        if (buffer.token && buffer.expiresAt <= now) buffer.lose('Lease expired. Reacquire and compare your retained input.');
        if (connected.value && buffer.editable && buffer.dirty && !buffer.error && now - buffer.changedAt >= 750) save(buffer.target);
      }
      if (renewing || !connected.value) return;
      renewing = true;
      try {
        for (const buffer of Object.values(buffers)) {
          if (!buffer.token || buffer.expiresAt - now > 10000) continue;
          const token = buffer.token;
          try {
            const result = await api('lease', { action: 'renew', target: buffer.target, token });
            if (buffer.token === token) buffer.expiresAt = Date.now() + result.snapshot.leases[buffer.target].expiresAt - result.snapshot.serverTime;
          } catch (failure) { buffer.lose(failure.message); }
        }
      } finally { renewing = false; persist(); }
    }, 250);
  });
  onBeforeUnmount(() => {
    stopped = true; clearInterval(timer); controller?.abort(); persist();
    window.removeEventListener('beforeunload', beforeUnload);
    window.removeEventListener('pagehide', releaseOnPageHide);
    for (const buffer of Object.values(buffers)) if (buffer.token) api('lease', { action: 'release', target: buffer.target, token: buffer.token }).catch(() => {});
    accepted.collection.cleanup();
  });
  return { settings: settings.data, slides: slides.data, entries: entries.data, placements: placements.data, snapshot, owner, connected, error, notice, projection, preview, previewVersion, busy, buffers, dirty, api, command, acquire, save, finish, change, persist };
}
