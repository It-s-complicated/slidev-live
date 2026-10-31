import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generate } from './model.ts';
import { errorCode } from './errors.ts';
import type { DraftDocument } from './authoring-types.ts';

export async function writeChanged(path: string, content: string) {
  try { if (await readFile(path, 'utf8') === content) return; }
  catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  await writeFile(path + '.tmp', content, { mode: 0o600 });
  await rename(path + '.tmp', path);
}
export async function materialize(document: DraftDocument, workspace: string) {
  const source = generate(document);
  await mkdir(join(workspace, 'components'), { recursive: true, mode: 0o700 });
  await writeChanged(join(workspace, 'package.json'), '{"private":true,"type":"module"}\n');
  for (const file of ['BarChart.vue', 'LinkCard.vue']) {
    await writeChanged(join(workspace, 'components', file), await readFile(join(import.meta.dirname, 'fixtures', file), 'utf8'));
  }
  // Source changes last, after all required implementations are available.
  await writeChanged(join(workspace, 'slides.md'), source);
}
