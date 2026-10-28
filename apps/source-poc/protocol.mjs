export const INITIAL_SOURCE = `---
theme: default
title: Slidev Live PoC
---

# Slidev Live

Edit the source, save it through a cell, and watch this preview update.

---

# One source of truth

The cell owns the saved source. This workspace is a disposable copy.
`;
export const MAX_BODY_BYTES = 256 * 1024;

export async function readJsonBody(request) {
  const reader = request.body?.getReader();
  const chunks = [];
  let size = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new Response('Source request exceeds 256 KiB', { status: 413 });
      }
      chunks.push(value);
    }
  }
  try {
    return JSON.parse(await new Blob(chunks).text());
  } catch {
    throw new Response('Invalid JSON', { status: 400 });
  }
}

