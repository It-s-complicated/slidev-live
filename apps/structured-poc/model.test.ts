import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { initialDocument, placementCounts } from './catalogue.ts';
import { applyCommand, DraftError, generate, validateDocument, validateEntry, validateMarkdown } from './model.ts';
import type { DraftDocument } from './authoring-types.ts';
import { chart, link, markdown, slide } from './test-helpers.ts';

const cliRequire = createRequire(import.meta.resolve('@slidev/cli'));
const { parseSync } = await import(cliRequire.resolve('@slidev/parser/core'));
const change = (document: DraftDocument, command: unknown) => applyCommand(document, command).document;

test('deterministic projection resolves explicit first layout and shared instances, omitting unplaced entries', () => {
  const d = initialDocument(); d.defaultLayout = 'two-cols'; slide(d, 0).slots.right = []; slide(d, 2).slots.right = [];
  d.entries.unplaced = { type: 'markdown', text: 'DO NOT RENDER' };
  const source = generate(d), parsed = parseSync(source);
  assert.equal(source, generate(structuredClone(d)));
  assert.equal(parsed.slides.length, 3); assert.equal(parsed.slides[0].frontmatter.layout, 'two-cols');
  assert.equal((source.match(/<BarChart /g) ?? []).length, 2); assert.ok(!source.includes('DO NOT RENDER'));
  assert.match(source, /::right::/);
});

test('layout/default/theme changes retain complete entries, report removed placements, and support restoration', () => {
  let d = initialDocument(); const chart = structuredClone(d.entries['entry-chart']);
  let result = applyCommand(d, { op: 'slide.layout', slideId: 'slide-results', layout: 'default' }); d = result.document;
  assert.deepEqual(result.report, { removedPlacements: ['placement-chart-results'], becameUnplaced: [] });
  result = applyCommand(d, { op: 'slide.delete', slideId: 'slide-detail' }); d = result.document;
  assert.deepEqual(result.report.becameUnplaced, ['entry-chart']); assert.deepEqual(d.entries['entry-chart'], chart);
  d = change(d, { op: 'settings', settings: { defaultLayout: 'two-cols', theme: 'seriph' } });
  assert.deepEqual(slide(d, 0).slots.right, []); assert.equal(slide(d, 1).layout, 'default');
  d = change(d, { op: 'placement.insert', id: 'restored', entryId: 'entry-chart', slideId: 'slide-intro', slot: 'right' });
  assert.equal(placementCounts(d)['entry-chart'], 1); assert.deepEqual(d.entries['entry-chart'], chart);
  d = change(d, { op: 'settings', settings: { defaultLayout: 'cover' } });
  assert.equal(placementCounts(d)['entry-chart'], 0); assert.deepEqual(d.entries['entry-chart'], chart);
});

test('duplicate is independent; reuse is shared; content lifetime is not placement lifetime', () => {
  let d = initialDocument(); d = change(d, { op: 'entry.duplicate', entryId: 'entry-chart', id: 'independent' });
  const replacement = structuredClone(chart(d.entries.independent)); replacement.props.items[0]!.value = 99;
  d = change(d, { op: 'entry.update', entryId: 'independent', entry: replacement });
  assert.equal(chart(d.entries['entry-chart']).props.items[0]?.value, 42);
  assert.throws(() => change(d, { op: 'entry.delete', entryId: 'entry-chart' }), /every placement/);
  d = change(d, { op: 'placement.remove', placementId: 'placement-chart-results' });
  d = change(d, { op: 'placement.remove', placementId: 'placement-chart-detail' });
  assert.ok(d.entries['entry-chart']); d = change(d, { op: 'entry.delete', entryId: 'entry-chart' });
  assert.ok(!d.entries['entry-chart']); assert.ok(d.entries.independent);
});

test('structural commands use stable targets/anchors and validate the whole resulting state', () => {
  let d = initialDocument();
  d = change(d, { op: 'slide.insert', id: 'new', beforeId: 'slide-results' });
  d = change(d, { op: 'slide.move', slideId: 'slide-detail', beforeId: 'new' });
  assert.deepEqual(d.slides.map(s => s.id), ['slide-intro', 'slide-detail', 'new', 'slide-results']);
  d = change(d, { op: 'placement.move', placementId: 'placement-report', slideId: 'slide-intro', slot: 'default', beforeId: 'placement-intro' });
  assert.equal(slide(d, 0).slots.default?.[0]?.id, 'placement-report');
  for (const command of [
    { op: 'placement.insert', id: 'placement-intro', entryId: 'entry-chart', slideId: 'new', slot: 'default' },
    { op: 'placement.insert', id: 'missing', entryId: 'missing', slideId: 'new', slot: 'default' },
    { op: 'placement.move', placementId: 'placement-report', slideId: 'new', slot: 'right' },
    { op: 'slide.move', slideId: 'new', beforeId: 'deleted' },
    { op: 'settings', settings: { theme: '../../evil' } },
    { op: 'settings', settings: { defaultLayout: { toString: null } } },
    { op: 'entry.create', id: 'constructor', entry: { type: 'markdown', text: '' } },
  ]) assert.throws(() => change(d, command));
  const invalid = initialDocument(); slide(invalid, 0).slots.default![0]!.entryId = 'dangling'; assert.throws(() => validateDocument(invalid), /Missing content/);
  assert.throws(() => validateDocument({ ...initialDocument(), slides: [] }), /1 and 100/);
});

test('Markdown boundary/security fixtures reject unsupported source with actionable field errors', () => {
  for (const source of [
    '---\nlayout: cover\n---', '---not-a-horizontal-rule', 'text\r---\rlayout: cover', '::right::', '<<< ./code.ts', '<script>alert(1)</script>', '<div v-click>Hi</div>',
    '{{ globalThis }}', '&#123;&#123;alert(1)&#125;&#125;', '# Title {v-click}', '<!-- notes -->', '`<!--`',
    '```js {monaco-run}\nalert(1)\n```', '```mermaid\nflowchart LR\n```', '```js\nunfinished', '~~~\nunfinished',
    '[click](javascript:alert%281%29)', '[x](JaVaScRiPt:alert(1))', '[x](data:text/html,evil)', '[x](vbscript:evil)',
    '[x](java&#x73;cript:evil)', '[ref]: javascript:evil', '![image](https://example.com/a.png)', '    <script>evil</script>',
    '- ```js\n  code\n  ```',
  ]) assert.throws(() => validateMarkdown(source, 'entries.bad.text'), /entries.bad.text:/, source);
});

test('fenced literals cannot become slide structure, executable code, comments, or Vue', () => {
  for (const fence of ['```', '~~~~', '````']) {
    const d = initialDocument();
    const contents = ['---', '::right::', '<script>alert(1)</script>', '{{ evil }}', '```not-a-closing-fence'].join('\n');
    // A triple-backtick example inside a fence uses a longer enclosing fence.
    const safeFence = fence === '```' ? '`````' : fence;
    markdown(d.entries['entry-intro']).text = `${safeFence}text\n${contents}\n${safeFence}`;
    validateMarkdown(markdown(d.entries['entry-intro']).text);
    const parsed = parseSync(generate(d)); assert.equal(parsed.slides.length, 3);
    assert.ok(parsed.slides[0].content.includes('<script>alert(1)</script>'));
  }
  validateMarkdown('# Title\n\nParagraph with **bold**, _emphasis_, `inline code`, and [safe](https://example.com).\n\n- One\n- Two\n\n| A | B |\n|---|---|\n| 1 | 2 |');
});

test('property strings and notes serialize as inert values, with no added slides or tags', () => {
  const d = initialDocument();
  d.title = 'A title: "quoted"\n---\nlayout: evil';
  link(d.entries['entry-report']).props.title = `\"' /><script>{{evil}}</script> & \n---\n`;
  link(d.entries['entry-report']).props.description = '</LinkCard>\u2028 &quot;';
  slide(d, 0).notes = '-->\n---\n<script>evil</script><!--';
  const source = generate(d), parsed = parseSync(source);
  assert.equal(parsed.slides.length, 3); assert.equal(parsed.slides[0].frontmatter.title, d.title);
  assert.ok(!source.includes('<script>')); assert.match(source, /&lt;script&gt;/);
  assert.match(parsed.slides[0].note, /&gt;/);
});

test('component schemas enforce exact properties, bounded data, and safe links', () => {
  const entry = chart(initialDocument().entries['entry-chart']);
  for (const value of [-1, Infinity, NaN, '1', null]) {
    const bad = { ...entry, props: { ...entry.props, items: [{ label: 'Invalid', value }] } };
    assert.throws(() => validateEntry(bad), /non-negative/);
  }
  for (const items of [[], [{ label: 'Zero', value: 0 }], [{ label: 'Large', value: Number.MAX_VALUE }]]) validateEntry({ ...entry, props: { title: '', items } });
  for (const href of ['javascript:evil', '//example.com', '/path', 'https://a:b@example.com', 'https://example.com/ a', 'https:\\evil']) {
    assert.throws(() => validateEntry({ type: 'component', component: 'link-card@1', props: { title: '', href } }), /HTTP|credentials|whitespace/);
  }
  assert.throws(() => validateEntry({ type: 'component', component: 'link-card@1', props: { title: '', href: 'https://example.com', onclick: 'evil' } }), /Unknown field/);
  assert.throws(() => validateEntry({ type: 'component', component: { toString: null }, props: {} }), error => error instanceof DraftError && error.status === 400);
});

test('both pinned themes satisfy registered slot contracts; portable fixtures need no Nuxt', async () => {
  assert.match(await readFile(cliRequire.resolve('@slidev/client/layouts/default.vue'), 'utf8'), /<slot\s*\//);
  const columns = await readFile(cliRequire.resolve('@slidev/client/layouts/two-cols.vue'), 'utf8');
  assert.match(columns, /<slot\s*\//); assert.match(columns, /<slot name="right"/);
  for (const theme of ['default', 'seriph']) {
    const root = new URL(`./node_modules/@slidev/theme-${theme}/`, import.meta.url);
    const cover = await readFile(new URL('layouts/cover.vue', root), 'utf8'); assert.match(cover, /<slot\s*\//);
    for (const name of ['default', 'two-cols']) {
      await assert.rejects(readFile(new URL(`layouts/${name}.vue`, root)), { code: 'ENOENT' }); // Slidev base layout, no theme override.
    }
  }
  const unsupported = await readFile(new URL('./fixtures/unsupported-source.md', import.meta.url), 'utf8');
  assert.throws(() => validateMarkdown(unsupported), /unsupported|controls/);
  for (const file of ['BarChart.vue', 'LinkCard.vue']) {
    const source = await readFile(new URL(`./fixtures/${file}`, import.meta.url), 'utf8');
    assert.ok(!/useNuxt|<U[A-Z]/.test(source));
  }
});
