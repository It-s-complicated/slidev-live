import { MarkdownExit } from 'markdown-exit';
import { COMPONENTS, effectiveLayout, LAYOUTS, placementCounts, THEMES } from './catalogue.mjs';

export class DraftError extends Error {
  constructor(status, field, message) { super(`${field}: ${message}`); this.status = status; this.field = field; }
}
export function requireThat(condition, field, message, status = 400) {
  if (!condition) throw new DraftError(status, field, message);
}
export function object(value, field, allowed) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value), field, 'Expected an object');
  requireThat(Object.keys(value).every(key => allowed.includes(key)), field, 'Unknown field');
}
export function identifier(value, field = 'id') {
  requireThat(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value)
    && !['constructor', 'prototype', '__proto__'].includes(value), field, 'Expected a stable alphanumeric ID (up to 80 characters)');
}
function text(value, field, max = 20000) {
  requireThat(typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value), field, `Expected text of at most ${max} characters without control characters`);
}
export function httpUrl(value, field) {
  text(value, field, 2000);
  let url;
  try { url = new URL(value); } catch {}
  requireThat(url && /^https?:\/\//i.test(value) && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
    && !/[\s\\]/.test(value), field, 'Use an absolute HTTP(S) URL without credentials or whitespace');
}

const markdown = new MarkdownExit({ html: true });
// Inspect even URLs the parser would normally leave as literal text.
markdown.validateLink = () => true;
const STATIC_LANGUAGES = /^(text|txt|md|markdown|js|javascript|ts|typescript|json|yaml|yml|css|html|vue|bash|sh|shell|python|py|sql|java|c|cpp|rust|go|diff)?$/;
export function validateMarkdown(value, field = 'text') {
  text(value, field);
  const source = value.replace(/\r\n?/g, '\n');
  const lines = source.split('\n');
  const env = {};
  const tokens = markdown.parse(source, env);
  const literalLines = new Set();
  for (const token of tokens) {
    requireThat(token.type !== 'code_block', field, 'Use a fenced code block instead of indented code');
    if (token.type === 'fence') {
      requireThat(lines[token.map[0]].startsWith(token.markup), field, 'Code fences must start at the beginning of a line, outside lists and quotes');
      for (let i = token.map[0]; i < token.map[1]; i++) literalLines.add(i);
      requireThat(STATIC_LANGUAGES.test(token.info.trim()), field, 'Only static code fences with a plain language name are supported');
      const last = lines[token.map[1] - 1]?.trim();
      requireThat(token.map[1] > token.map[0] + 1 && new RegExp(`^${token.markup[0]}{${token.markup.length},}\\s*$`).test(last), field, 'Close the code fence before saving');
    }
    for (const child of [token, ...(token.children ?? [])]) {
      requireThat(!['html_inline', 'html_block', 'image'].includes(child.type), field, 'HTML, Vue, comments, and images are unsupported; use Markdown or a catalogue component');
      if (child.type === 'link_open') httpUrl(child.attrGet('href'), field);
      // Entity decoding must not turn harmless-looking text into Vue expressions/attributes.
      if (child.type === 'text') requireThat(!/[{}]/.test(child.content), field, 'Expressions and attribute/directive syntax are unsupported');
    }
  }
  for (const reference of Object.values(env.references ?? {})) httpUrl(reference.href, field);
  for (let i = 0; i < lines.length; i++) {
    if (literalLines.has(i)) continue;
    requireThat(!/^\s*(?:---|\+{3,}\s*$|::|<<<|(?:src|layout|theme)\s*:)/.test(lines[i]), field, 'Use the slide/layout controls instead of separators, frontmatter, slots, or imports');
    requireThat(!lines[i].includes('<!--'), field, 'Comments are reserved for presenter notes; put literal examples in fenced code');
    requireThat(!/^\s*```/.test(lines[i]) && !/^\s*~~~/.test(lines[i]), field, 'Use a closed top-level static code fence');
  }
  return value;
}
export function validateEntry(entry, field = 'entry') {
  object(entry, field, entry?.type === 'markdown' ? ['type', 'text'] : ['type', 'component', 'props']);
  if (entry.type === 'markdown') return validateMarkdown(entry.text, `${field}.text`);
  requireThat(entry.type === 'component' && typeof entry.component === 'string' && Object.hasOwn(COMPONENTS, entry.component), field, 'Choose a pinned catalogue component');
  const p = entry.props;
  if (entry.component === 'link-card@1') {
    object(p, `${field}.props`, ['title', 'href', 'description']);
    text(p.title, `${field}.props.title`, 300); httpUrl(p.href, `${field}.props.href`);
    if (p.description !== undefined) text(p.description, `${field}.props.description`, 2000);
  } else {
    object(p, `${field}.props`, ['title', 'items']); text(p.title, `${field}.props.title`, 300);
    requireThat(Array.isArray(p.items) && p.items.length <= 100, `${field}.props.items`, 'Use at most 100 rows');
    p.items.forEach((item, i) => {
      object(item, `${field}.props.items.${i}`, ['label', 'value']); text(item.label, `${field}.props.items.${i}.label`, 300);
      requireThat(typeof item.value === 'number' && Number.isFinite(item.value) && item.value >= 0, `${field}.props.items.${i}.value`, 'Use a finite, non-negative number');
    });
  }
}
export function validateDocument(document) {
  object(document, 'document', ['schemaVersion', 'title', 'theme', 'defaultLayout', 'entries', 'slides']);
  requireThat(document.schemaVersion === 1, 'schemaVersion', 'Unsupported schema version');
  text(document.title, 'title', 300);
  requireThat(THEMES.includes(document.theme), 'theme', 'Choose an installed theme');
  requireThat(typeof document.defaultLayout === 'string' && Object.hasOwn(LAYOUTS, document.defaultLayout), 'defaultLayout', 'Unknown layout');
  requireThat(document.entries && typeof document.entries === 'object' && !Array.isArray(document.entries) && Object.keys(document.entries).length <= 500, 'entries', 'Use at most 500 entries');
  for (const [id, entry] of Object.entries(document.entries)) { identifier(id, 'entryId'); validateEntry(entry, `entries.${id}`); }
  requireThat(Array.isArray(document.slides) && document.slides.length >= 1 && document.slides.length <= 100, 'slides', 'Keep between 1 and 100 slides');
  const slideIds = new Set(), placementIds = new Set();
  for (const slide of document.slides) {
    object(slide, 'slide', ['id', 'layout', 'notes', 'slots']); identifier(slide.id, 'slide.id');
    requireThat(!slideIds.has(slide.id), 'slide.id', 'Duplicate slide ID'); slideIds.add(slide.id);
    text(slide.notes, `slides.${slide.id}.notes`);
    if (slide.layout !== undefined) requireThat(typeof slide.layout === 'string' && Object.hasOwn(LAYOUTS, slide.layout), 'layout', 'Unknown layout');
    const slots = LAYOUTS[effectiveLayout(document, slide)].map(slot => slot.name);
    object(slide.slots, `slides.${slide.id}.slots`, slots);
    requireThat(slots.every(name => Array.isArray(slide.slots[name]) && slide.slots[name].length <= 200), 'slots', 'Every registered slot needs an array (at most 200 placements)');
    for (const placements of Object.values(slide.slots)) for (const p of placements) {
      object(p, 'placement', ['id', 'entryId']); identifier(p.id, 'placement.id'); identifier(p.entryId, 'placement.entryId');
      requireThat(!placementIds.has(p.id), 'placement.id', 'Duplicate placement ID'); placementIds.add(p.id);
      requireThat(Object.hasOwn(document.entries, p.entryId), 'placement.entryId', 'Missing content entry');
    }
  }
  requireThat(JSON.stringify(document).length <= 200000, 'document', 'Draft exceeds the 200,000 character PoC limit');
  return document;
}

function slideById(document, id) {
  identifier(id, 'slideId'); const slide = document.slides.find(s => s.id === id);
  requireThat(slide, 'slideId', 'Slide no longer exists', 409); return slide;
}
function entryById(document, id) {
  identifier(id, 'entryId'); requireThat(Object.hasOwn(document.entries, id), 'entryId', 'Content no longer exists', 409); return document.entries[id];
}
function insertBefore(items, item, beforeId) {
  if (beforeId === null || beforeId === undefined) { items.push(item); return; }
  identifier(beforeId, 'beforeId'); const index = items.findIndex(value => value.id === beforeId);
  requireThat(index >= 0, 'beforeId', 'Insertion anchor no longer exists', 409); items.splice(index, 0, item);
}
function findPlacement(document, id) {
  identifier(id, 'placementId');
  for (const slide of document.slides) for (const [slot, items] of Object.entries(slide.slots)) {
    const index = items.findIndex(p => p.id === id);
    if (index >= 0) return { slide, slot, items, index, placement: items[index] };
  }
  throw new DraftError(409, 'placementId', 'Placement no longer exists');
}
function reconcileSlots(document, slide) {
  const names = LAYOUTS[effectiveLayout(document, slide)].map(s => s.name);
  slide.slots = Object.fromEntries(names.map(name => [name, slide.slots[name] ?? []]));
}

export function applyCommand(original, command, checkUnlocked = () => {}) {
  const document = structuredClone(original);
  requireThat(command && typeof command.op === 'string', 'command', 'Expected an editing command');
  const c = command;
  switch (c.op) {
    case 'settings':
      object(c.settings, 'settings', ['title', 'theme', 'defaultLayout']);
      Object.assign(document, c.settings);
      requireThat(typeof document.defaultLayout === 'string' && Object.hasOwn(LAYOUTS, document.defaultLayout), 'defaultLayout', 'Unknown layout');
      document.slides.forEach(slide => reconcileSlots(document, slide));
      break;
    case 'slide.insert':
      identifier(c.id); requireThat(!document.slides.some(s => s.id === c.id), 'id', 'Slide already exists', 409);
      insertBefore(document.slides, { id: c.id, notes: '', slots: Object.fromEntries(LAYOUTS[document.defaultLayout].map(s => [s.name, []])) }, c.beforeId); break;
    case 'slide.delete': {
      const slide = slideById(document, c.slideId); checkUnlocked(`notes:${slide.id}`);
      document.slides.splice(document.slides.indexOf(slide), 1); break;
    }
    case 'slide.move': {
      const slide = slideById(document, c.slideId); requireThat(c.beforeId !== slide.id, 'beforeId', 'Cannot move a slide before itself');
      document.slides.splice(document.slides.indexOf(slide), 1); insertBefore(document.slides, slide, c.beforeId); break;
    }
    case 'slide.layout': {
      const slide = slideById(document, c.slideId);
      if (c.layout === null) delete slide.layout;
      else { requireThat(typeof c.layout === 'string' && Object.hasOwn(LAYOUTS, c.layout), 'layout', 'Unknown layout'); slide.layout = c.layout; }
      reconcileSlots(document, slide); break;
    }
    case 'notes.update': slideById(document, c.slideId).notes = c.notes; break;
    case 'entry.create':
      identifier(c.id); requireThat(!Object.hasOwn(document.entries, c.id), 'id', 'Entry already exists', 409);
      document.entries[c.id] = structuredClone(c.entry); break;
    case 'entry.duplicate':
      identifier(c.id); requireThat(!Object.hasOwn(document.entries, c.id), 'id', 'Entry already exists', 409);
      document.entries[c.id] = structuredClone(entryById(document, c.entryId)); break;
    case 'entry.update': {
      const previous = entryById(document, c.entryId);
      requireThat(previous.type === c.entry?.type && previous.component === c.entry?.component, 'entry', 'An entry cannot change its kind or component');
      document.entries[c.entryId] = structuredClone(c.entry); break;
    }
    case 'entry.delete':
      entryById(document, c.entryId); checkUnlocked(`entry:${c.entryId}`);
      requireThat(placementCounts(document)[c.entryId] === 0, 'entryId', 'Remove every placement before permanently deleting content', 409);
      delete document.entries[c.entryId]; break;
    case 'placement.insert': {
      identifier(c.id); entryById(document, c.entryId); const slide = slideById(document, c.slideId);
      requireThat(typeof c.slot === 'string' && Object.hasOwn(slide.slots, c.slot), 'slot', 'Destination slot no longer exists', 409);
      insertBefore(slide.slots[c.slot], { id: c.id, entryId: c.entryId }, c.beforeId); break;
    }
    case 'placement.remove': { const found = findPlacement(document, c.placementId); found.items.splice(found.index, 1); break; }
    case 'placement.move': {
      const found = findPlacement(document, c.placementId), slide = slideById(document, c.slideId);
      requireThat(typeof c.slot === 'string' && Object.hasOwn(slide.slots, c.slot), 'slot', 'Destination slot no longer exists', 409);
      requireThat(c.beforeId !== c.placementId, 'beforeId', 'Cannot move a placement before itself');
      found.items.splice(found.index, 1); insertBefore(slide.slots[c.slot], found.placement, c.beforeId); break;
    }
    default: throw new DraftError(400, 'op', 'Unsupported editing command');
  }
  validateDocument(document);
  const previousCounts = placementCounts(original), nextCounts = placementCounts(document);
  const oldPlacements = original.slides.flatMap(s => Object.values(s.slots).flat());
  const nextIds = new Set(document.slides.flatMap(s => Object.values(s.slots).flat()).map(p => p.id));
  return { document, report: {
    removedPlacements: oldPlacements.filter(p => !nextIds.has(p.id)).map(p => p.id),
    becameUnplaced: Object.keys(document.entries).filter(id => previousCounts[id] > 0 && nextCounts[id] === 0),
  } };
}

function normalizedMarkdown(value) {
  const source = value.replace(/\r\n?/g, '\n');
  const lines = source.split('\n');
  for (const token of markdown.parse(source, {}).filter(t => t.type === 'fence').reverse()) {
    // Slidev's splitter understands backticks, not CommonMark's tilde fences.
    const longest = Math.max(2, ...token.content.split('\n').map(line => line.match(/^\s*(`+)/)?.[1].length ?? 0));
    const fence = '`'.repeat(longest + 1);
    lines.splice(token.map[0], token.map[1] - token.map[0], `${fence}${token.info.trim()}\n${token.content}${fence}`);
  }
  return lines.join('\n');
}
const escapeAttribute = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll("'", '&#39;');
export function generate(document) {
  validateDocument(document);
  // Slidev 53 ends YAML at any literal triple dash, including inside a quoted scalar.
  const title = JSON.stringify(document.title).replaceAll('-', '\\u002d');
  const slides = document.slides.map((slide, index) => {
    const head = index === 0 ? `theme: ${document.theme}\ntitle: ${title}\n` : '';
    let output = `---\n${head}layout: ${effectiveLayout(document, slide)}\nbackground: none\n---\n\n`;
    for (const slot of LAYOUTS[effectiveLayout(document, slide)]) {
      if (slot.name !== 'default') output += `::${slot.name}::\n\n`;
      for (const p of slide.slots[slot.name]) {
        const entry = document.entries[p.entryId];
        output += entry.type === 'markdown' ? normalizedMarkdown(entry.text) : `<${COMPONENTS[entry.component].name} v-bind="${escapeAttribute(JSON.stringify(entry.props))}" />`;
        output += '\n\n';
      }
    }
    if (slide.notes) output += `<!--\n${slide.notes.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}\n-->\n\n`;
    return output;
  });
  return slides.join('').trimEnd() + '\n';
}
