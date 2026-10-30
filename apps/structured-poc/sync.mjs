import { createCollection } from '@tanstack/vue-db';

export function snapshotRows(snapshot) {
  const d = snapshot.document;
  const rows = [{ id: 'settings', kind: 'settings', position: 0, value: { title: d.title, theme: d.theme, defaultLayout: d.defaultLayout } }];
  for (const [entryId, entry] of Object.entries(d.entries)) rows.push({ id: `entry:${entryId}`, entityId: entryId, kind: 'entry', position: 0, value: entry });
  d.slides.forEach((slide, position) => {
    rows.push({ id: `slide:${slide.id}`, entityId: slide.id, kind: 'slide', position, value: { id: slide.id, notes: slide.notes, layout: slide.layout } });
    for (const [slot, placements] of Object.entries(slide.slots)) placements.forEach((p, position) => {
      rows.push({ id: `placement:${p.id}`, entityId: p.id, kind: 'placement', slideId: slide.id, slot, entryId: p.entryId, position, value: p });
    });
  });
  return rows;
}
export function createAcceptedCollection() {
  let controls, current, previous = new Map();
  const retiredEpochs = new Set();
  const collection = createCollection({
    id: `accepted-draft-${crypto.randomUUID()}`, getKey: row => row.id, startSync: true,
    sync: { rowUpdateMode: 'full', sync: api => { controls = api; return () => { controls = undefined; }; } },
  });
  return {
    collection,
    apply(snapshot) {
      if (retiredEpochs.has(snapshot.epoch) || (current && (snapshot.revision < current.revision || (snapshot.epoch === current.epoch && snapshot.sequence <= current.sequence)))) return false;
      if (current && current.epoch !== snapshot.epoch) retiredEpochs.add(current.epoch);
      const rows = new Map(snapshotRows(snapshot).map(row => [row.id, row]));
      // One physical collection and one sync commit: references and content cannot
      // publish from different revisions. Live queries provide the logical views.
      controls.begin();
      for (const [key, value] of previous) if (!rows.has(key)) controls.write({ type: 'delete', key, value });
      for (const [key, value] of rows) {
        if (JSON.stringify(value) !== JSON.stringify(previous.get(key))) controls.write({ type: previous.has(key) ? 'update' : 'insert', key, value });
      }
      controls.commit(); controls.markReady(); previous = rows; current = snapshot;
      return true;
    },
  };
}
