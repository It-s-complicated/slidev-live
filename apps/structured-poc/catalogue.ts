import type { ChartProps, DeckSettings, DraftDocument, Layout, LinkProps, Slide } from './authoring-types.ts';

export const THEMES: DeckSettings['theme'][] = ['default', 'seriph'];
export const LAYOUTS = {
  default: [{ name: 'default', label: 'Content' }],
  cover: [{ name: 'default', label: 'Content' }],
  'two-cols': [{ name: 'default', label: 'Left' }, { name: 'right', label: 'Right' }],
} satisfies Record<Layout, { name: string; label: string }[]>;
export const COMPONENTS = {
  'bar-chart@1': { name: 'BarChart', defaults: { title: 'Revenue by product', items: [{ label: 'Product A', value: 42 }, { label: 'Product B', value: 27 }] } },
  'link-card@1': { name: 'LinkCard', defaults: { title: 'Full report', href: 'https://example.com/report', description: '' } },
} satisfies { 'bar-chart@1': { name: string; defaults: ChartProps }; 'link-card@1': { name: string; defaults: LinkProps } };
export const effectiveLayout = (document: DeckSettings, slide: Pick<Slide, 'layout'>): Layout => slide.layout ?? document.defaultLayout;
export const targetKey = (kind: 'entry' | 'notes', id: string) => `${kind}:${id}`;
export function placementCounts(document: DraftDocument): Record<string, number> {
  const counts = Object.fromEntries(Object.keys(document.entries).map(id => [id, 0]));
  for (const slide of document.slides) for (const placements of Object.values(slide.slots)) {
    for (const placement of placements) counts[placement.entryId] = (counts[placement.entryId] ?? 0) + 1;
  }
  return counts;
}
export function initialDocument(): DraftDocument {
  return {
    schemaVersion: 1, title: 'Quarterly review', theme: 'default', defaultLayout: 'default',
    entries: {
      'entry-intro': { type: 'markdown', text: '# Quarterly review\n\nResults and next steps.' },
      'entry-summary': { type: 'markdown', text: '# Revenue\n\nProduct A leads.' },
      'entry-report': { type: 'component', component: 'link-card@1', props: structuredClone(COMPONENTS['link-card@1'].defaults) },
      'entry-chart': { type: 'component', component: 'bar-chart@1', props: structuredClone(COMPONENTS['bar-chart@1'].defaults) },
    },
    slides: [
      { id: 'slide-intro', notes: 'Introduce the review.', slots: { default: [{ id: 'placement-intro', entryId: 'entry-intro' }] } },
      { id: 'slide-results', layout: 'two-cols', notes: '', slots: { default: [{ id: 'placement-summary', entryId: 'entry-summary' }, { id: 'placement-report', entryId: 'entry-report' }], right: [{ id: 'placement-chart-results', entryId: 'entry-chart' }] } },
      { id: 'slide-detail', notes: '', slots: { default: [{ id: 'placement-chart-detail', entryId: 'entry-chart' }] } },
    ],
  };
}
