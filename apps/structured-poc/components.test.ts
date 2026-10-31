import assert from 'node:assert/strict';
import { test } from 'node:test';
import vue from '@vitejs/plugin-vue';
import { createServer } from 'vite';
import * as Vue from 'vue';
import { createSSRApp } from 'vue';
import { compileTemplate } from 'vue/compiler-sfc';
import { initialDocument } from './catalogue.ts';
import { generate } from './model.ts';
import { renderToString } from 'vue/server-renderer';
import type { Component } from 'vue';
import { link } from './test-helpers.ts';

test('portable components render accessible text, inert strings, links and independent chart states', async t => {
  const vite = await createServer({
    configFile: false, root: import.meta.dirname, plugins: [vue()],
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { default: BarChart } = await vite.ssrLoadModule('/fixtures/BarChart.vue');
  const { default: LinkCard } = await vite.ssrLoadModule('/fixtures/LinkCard.vue');
  const render = (component: Component, props: Record<string, unknown>) => renderToString(createSSRApp(component, props));
  const empty = await render(BarChart, { title: 'Empty', items: [] }); assert.match(empty, /No data yet/);
  const zero = await render(BarChart, { title: 'Zero', items: [{ label: 'A', value: 0 }] });
  assert.match(zero, /All values are zero/); assert.match(zero, /width:0%/); assert.ok(!/NaN|Infinity/.test(zero));
  const large = await render(BarChart, { title: '<script>evil</script>', items: [{ label: 'Huge', value: Number.MAX_VALUE }] });
  assert.match(large, /width:100%/); assert.ok(!large.includes('<script>')); assert.match(large, /Huge/);
  const independent = await render(BarChart, { title: 'Independent', items: [{ label: 'Other', value: 10 }] });
  assert.ok(!independent.includes('Huge'));
  const renderedLink = await render(LinkCard, { title: 'Full report', href: 'https://example.com/report', description: '<img src=x onerror=evil>' });
  assert.match(renderedLink, /<a[^>]+href="https:\/\/example.com\/report"/); assert.match(renderedLink, /Full report/); assert.ok(!renderedLink.includes('<img'));
  const document = initialDocument();
  link(document.entries['entry-report']).props.title = `\" /><script>globalThis.injected=true</script>{{evil}}`;
  link(document.entries['entry-report']).props.description = '&quot; and apostrophe \' and new line\n---';
  const tag = generate(document).split('\n').find(line => line.startsWith('<LinkCard'));
  assert.ok(tag);
  const compiled = compileTemplate({ source: tag, filename: 'generated.vue', id: 'generated', compilerOptions: { mode: 'function' } });
  assert.deepEqual(compiled.errors, []);
  const generatedRender = new Function('Vue', compiled.code)(Vue);
  const html = await renderToString(createSSRApp({ render: generatedRender, components: { LinkCard } }));
  assert.ok(!html.includes('<script>')); assert.match(html, /&lt;script&gt;/); assert.equal(Reflect.get(globalThis, 'injected'), undefined);
});
