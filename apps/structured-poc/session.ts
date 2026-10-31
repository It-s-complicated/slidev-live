import { errorMessage } from './errors.ts';
import type { AuthorityCommandResult, AuthorityLeaseResult, DraftDocument, DraftEnvelope, DraftSnapshot, Editor, PreviewState, Projection } from './authoring-types.ts';

export type SessionEnvelope = Omit<DraftEnvelope, 'snapshot'> & { snapshot: DraftSnapshot | undefined };
export type SessionResponse =
  | { ok: true; status: number; body: DraftEnvelope & Partial<AuthorityLeaseResult & AuthorityCommandResult> }
  | { ok: false; status: number; body: { error?: string; field?: string } };
export type DraftSession = ReturnType<typeof createDraftSession>;

export function createDraftSession(cellUrl: string, token: string, project: (document: DraftDocument) => Promise<void>, onChange: (message: SessionEnvelope) => void = () => {}) {
  let pending: Promise<unknown> = Promise.resolve(), current: DraftSnapshot | undefined;
  let projection: Projection = { revision: -1, error: null }, preview: PreviewState = 'starting', previewVersion = 0;
  const envelope = () => ({ snapshot: current, projection, preview, previewVersion });
  function notify() { if (current) onChange(envelope()); }
  async function apply(method: 'GET' | 'POST', payload?: unknown): Promise<SessionResponse> {
    const response = await fetch(new URL('/draft', cellUrl), {
      method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    let body: Partial<AuthorityLeaseResult & AuthorityCommandResult> & { error?: string; field?: string };
    try { body = await response.json(); }
    catch { throw new Error('Cell returned an invalid response'); }
    if (!response.ok) return { ok: false, status: response.status, body };
    const snapshot = body.snapshot;
    if (!snapshot || !Number.isSafeInteger(snapshot.revision) || !snapshot.document) throw new Error('Invalid cell snapshot');
    if (current && snapshot.revision < current.revision) throw new Error('Cell revision regressed');
    const changed = !current || current.epoch !== snapshot.epoch || current.sequence !== snapshot.sequence;
    current = snapshot;
    if (changed) notify(); // Accepted state is independent of projection readiness.
    if (projection.revision !== current.revision || projection.error) {
      try { await project(current.document); projection = { revision: current.revision, error: null }; }
      catch (error) { projection = { ...projection, error: errorMessage(error) }; }
      notify();
    }
    return { ok: true, status: response.status, body: { ...body, ...envelope(), snapshot: current } };
  }
  function serialized(method: 'GET' | 'POST', payload?: unknown) {
    const operation = pending.then(() => apply(method, payload));
    pending = operation.catch(() => {});
    return operation;
  }
  return {
    load: () => serialized('GET'),
    mutate: (owner: Editor, kind: 'lease' | 'command', body: unknown) => serialized('POST', { owner, kind, body }),
    current: envelope,
    preview(state: PreviewState) { if (state !== preview) { preview = state; previewVersion++; notify(); } },
  };
}
