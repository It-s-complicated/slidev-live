export function createDraftSession(cellUrl, token, project, onChange = () => {}) {
  let pending = Promise.resolve(), current;
  let projection = { revision: -1, error: null }, preview = 'starting', previewVersion = 0;
  const envelope = () => ({ snapshot: current, projection, preview, previewVersion });
  function notify() { if (current) onChange(envelope()); }
  async function apply(method, payload) {
    const response = await fetch(new URL('/draft', cellUrl), {
      method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    let body;
    try { body = await response.json(); }
    catch { throw new Error('Cell returned an invalid response'); }
    if (!response.ok) return { status: response.status, body };
    const snapshot = body.snapshot;
    if (!snapshot || !Number.isSafeInteger(snapshot.revision) || !snapshot.document) throw new Error('Invalid cell snapshot');
    if (current && snapshot.revision < current.revision) throw new Error('Cell revision regressed');
    const changed = !current || current.epoch !== snapshot.epoch || current.sequence !== snapshot.sequence;
    current = snapshot;
    if (changed) notify(); // Accepted state is independent of projection readiness.
    if (projection.revision !== current.revision || projection.error) {
      try { await project(current.document); projection = { revision: current.revision, error: null }; }
      catch (error) { projection = { ...projection, error: error.message }; }
      notify();
    }
    return { status: response.status, body: { ...body, ...envelope() } };
  }
  function serialized(method, payload) {
    const operation = pending.then(() => apply(method, payload));
    pending = operation.catch(() => {});
    return operation;
  }
  return {
    load: () => serialized('GET'),
    mutate: (owner, kind, body) => serialized('POST', { owner, kind, body }),
    current: envelope,
    preview(state) { if (state !== preview) { preview = state; previewVersion++; notify(); } },
  };
}
