import type { DraftEnvelope, DraftMessage, EditorSession, SourceResult } from '../structured-poc/authoring-types.ts';

export type GatewayResult<T> = { ok: true; body: T } | { ok: false; status: number; error: string };

// The gateway owns tab identities and the serialized cell/projection writer. Only
// SvelteKit's server calls it; no gateway routes or SSE parser enter the browser.
export function createRemoteTransport(base = 'http://127.0.0.1:3052', origin = 'http://127.0.0.1:3050') {
  async function request<T>(path: string, accessToken?: string, body?: unknown): Promise<GatewayResult<T>> {
    try {
      const response = await fetch(`${base}/api/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000), redirect: 'error',
      });
      const data = await response.json();
      return response.ok ? { ok: true, body: data as T } : { ok: false, status: response.status, error: data.error || 'Request rejected' };
    } catch {
      return { ok: false, status: 502, error: 'Authority unavailable or outcome uncertain. Input retained; resync and compare before retrying.' };
    }
  }

  function watch(accessToken: string, signal?: AbortSignal): AsyncIterable<DraftMessage> {
    return {
      [Symbol.asyncIterator]() {
        const controller = new AbortController();
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        async function* snapshots() {
          try {
            const response = await fetch(`${base}/api/events`, {
              headers: { Authorization: `Bearer ${accessToken}` },
              signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal, redirect: 'error',
            });
            if (!response.ok || !response.body) throw new Error('Subscription rejected. Copy retained work and reload if the session expired.');
            reader = response.body.getReader();
            const decoder = new TextDecoder();
            let pending = '';
            while (true) {
              const chunk = await reader.read();
              if (chunk.done) throw new Error('Gateway disconnected; reconnect for a fresh snapshot.');
              pending += decoder.decode(chunk.value, { stream: true });
              let boundary: number;
              while ((boundary = pending.indexOf('\n\n')) >= 0) {
                const frame = pending.slice(0, boundary);
                pending = pending.slice(boundary + 2);
                if (frame.startsWith('data: ')) yield JSON.parse(frame.slice(6)) as DraftMessage;
              }
              if (pending.length > 2_000_000) throw new Error('Oversized snapshot frame');
            }
          } finally {
            controller.abort();
            await reader?.cancel().catch(() => {});
            reader?.releaseLock();
          }
        }
        const iterator = snapshots();
        return {
          next: () => iterator.next(),
          // Abort BEFORE generator.return: a pending reader.read must not prevent
          // SvelteKit from closing the upstream subscription when a tab unmounts.
          async return() {
            controller.abort();
            await iterator.return();
            return { done: true as const, value: undefined };
          },
        };
      },
    };
  }

  return {
    session: () => request<EditorSession>('session', undefined, {}),
    source: (token: string) => request<SourceResult>('source', token),
    mutate: (token: string, kind: 'command' | 'lease', body: unknown) => request<DraftEnvelope & Record<string, unknown>>(kind, token, body),
    watch,
  };
}
