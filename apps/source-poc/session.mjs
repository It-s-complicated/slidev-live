import { readFile, rename, writeFile } from 'node:fs/promises';

export function createSession(cellUrl, token, entry, { fetchCell = fetch, writeSource } = {}) {
  let pending = Promise.resolve();
  const materialize = writeSource ?? async function (content) {
    try {
      // Polling unchanged source should not trigger Slidev's file watcher.
      if (await readFile(entry, 'utf8') === content) return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await writeFile(entry + '.tmp', content, { mode: 0o600 });
    await rename(entry + '.tmp', entry);
  };

  function apply(method, body) {
    const operation = pending.then(async function () {
      const response = await fetchCell(new URL('/source', cellUrl), {
        method, redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.status === 409) return { status: 409, body: { error: 'A newer version is saved. Copy your edits before reloading.' } };
      if (!response.ok) return { status: response.status, body: { error: 'The cell rejected the request; source was not materialized.' } };
      const snapshot = await response.json();
      if (typeof snapshot.content !== 'string' || !Number.isSafeInteger(snapshot.version) || snapshot.version < 0) {
        throw new Error('Invalid cell snapshot');
      }
      try {
        await materialize(snapshot.content);
      } catch {
        // Saving and materialization are separate: never claim an acknowledged save was lost.
        return { status: 200, body: { ...snapshot, materialized: false } };
      }
      return { status: 200, body: { ...snapshot, materialized: true } };
    });
    // One writer prevents a slower earlier request from regressing the working file.
    pending = operation.catch(function () {});
    return operation;
  }

  return {
    load() { return apply('GET'); },
    save(body) { return apply('PUT', body); },
  };
}
