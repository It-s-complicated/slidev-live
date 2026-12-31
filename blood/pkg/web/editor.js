const $ = id => document.getElementById(id)
const slug = document.body.dataset.deck, base = '/api/p/' + slug
const params = new URLSearchParams(location.search)
const layouts = ['default', 'cover', 'two-cols']
const tabs = ['edit', 'ai', 'source']
function uuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // On plain HTTP, getRandomValues is available even outside secure contexts.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
const uid = () => 'x' + uuid()
const pretty = value => JSON.stringify(value, null, 2)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
let session, view, doc, preview, remote, online = false, pinned, titleBase, sourceRequest = 0
let reconnectLabel = 'Reconnecting…', presenceError = ''
let presenceRequest = 0, presenceSettled = 0
let tab = tabs.includes(params.get('tab')) ? params.get('tab') : 'edit'
let slideId = params.get('slide'), entryId = params.get('entry')
let current, entry, index, mounted, waitingFor
const byId = (rows, id) => rows.find(row => row.id === id)
const lease = key => view.leases.find(item => item.target === key)
const label = e => (e?.body.markdown?.text.replace(/^#+\s*/, '') || e?.body['link-card']?.title ||
  e?.body['bar-chart']?.title || e?.id || 'Empty slide').split('\n')[0].slice(0, 60)
const slots = s => (s.layout ?? doc.deck.default_layout) === 'two-cols' ? ['default', 'right'] : ['default']

function el(tag, text = '', className = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}
function message(text, kind = 'action') {
  $('message').dataset.kind = kind
  $('message').hidden = !text
  $('message').replaceChildren(button('×', () => message('')), text)
}
function attempt(fn) {
  return async () => {
    try { await fn() }
    catch (error) { message(error.message); if (view) render() }
  }
}
function button(text, fn, className = '', disabled = false) {
  const node = el('button', text, className)
  node.disabled = disabled
  node.onclick = attempt(fn)
  return node
}
function select(name, values, active, change) {
  const node = el('select')
  node.ariaLabel = name
  for (const value of values) node.add(new Option(value, value))
  node.value = active
  node.onchange = attempt(() => change(node.value))
  return node
}
function tag(text, tone = '') { return el('span', text, 'tag ' + tone) }
function choices(id, values, change) {
  $(id).replaceChildren(...values.map(x => new Option(x, x)))
  $(id).onchange = attempt(() => change($(id).value))
}

async function request(path, data, signal) {
  const headers = session ? { Authorization: 'Bearer ' + session.token } : {}
  const options = { headers, signal }
  if (data !== undefined) {
    options.method = 'POST'
    headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(data)
  }
  const res = await fetch(path, options)
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}))
    throw Object.assign(new Error(detail.message || detail.detail || 'Request failed (' + res.status + ')'),
      { status: res.status, code: detail.code })
  }
  return res
}
async function api(path, data) {
  const res = await request(path, data, AbortSignal.timeout(20000))
  if (res.status !== 204) return res.json()
}
const nameKey = 'slidev:displayName'
const adhoc = document.body.dataset.mode === 'adhoc'
const commands = new Set()
let chosen, connection, switching = false
if (adhoc) {
  try { chosen = localStorage.getItem(nameKey) } catch { /* Tab-only names still work. */ }
}

async function newSession() {
  if (!chosen) return api('/api/sessions', {})
  try {
    const next = await api('/api/sessions', { name: chosen })
    $('rosterWarning').hidden = true
    return next
  } catch (error) {
    if (error.status === 503 && error.code === 'roster') {
      const next = await api('/api/sessions', {})
      $('rosterWarning').hidden = false
      return next
    }
    if (error.status !== 400) throw error
    chosen = null
    try { localStorage.removeItem(nameKey) } catch { /* Storage is optional. */ }
    return api('/api/sessions', {})
  }
}

function renderUser() {
  $('identity').hidden = adhoc || !session
  $('user').hidden = !adhoc || !session
  $('user').disabled = !online || switching
  if (!session) return
  const label = 'User: ' + session.owner
  if (adhoc) $('user').textContent = label + ' · Switch'
  else $('identity').textContent = label
}

let rosterRequest = 0
async function refreshUsers() {
  const request = ++rosterRequest
  const result = await api('/api/users')
  if (request !== rosterRequest || result.mode !== 'adhoc') return
  $('users').replaceChildren(...result.users.map(name => {
    const current = name === session?.owner
    const item = button(name, () => switchUser(name), current ? 'good' : '', current)
    if (current) item.setAttribute('aria-current', 'true')
    return item
  }))
}

const picker = $('picker')
$('user').onclick = () => {
  $('pickerError').textContent = ''
  picker.showModal()
  $('newUser').focus()
  refreshUsers().catch(error => { $('pickerError').textContent = error.message })
}
$('closePicker').onclick = () => picker.close()
picker.oncancel = event => { if (switching) event.preventDefault() }
$('join').onsubmit = event => {
  event.preventDefault()
  switchUser($('newUser').value)
}

async function switchUser(name) {
  if (switching) return
  if (titleBase || [...edits.values()].some(f => f.dirty || f.saving || f.compare)) {
    $('pickerError').textContent = 'Save or resolve your edits before switching users.'
    return
  }
  if (!online || pendingPublish) {
    $('pickerError').textContent = online ? 'Retry publishing before switching users.' : 'Reconnect before switching users.'
    return
  }
  switching = picker.inert = true
  const previous = connection
  try {
    // Let in-flight heartbeats and acquisitions finish before leaving under the old bearer.
    await Promise.allSettled(commands)
    const next = await api('/api/sessions', { name })
    if (!online || previous !== connection) throw Error('Reconnected. Please try again.')
    await api(base + '/commands', 'leave')
    if (!online || previous !== connection) throw Error('Reconnected. Please try again.')
    online = false
    previous.abort()
    for (const form of edits.values()) lose(form)
    session = next
    chosen = next.owner
    $('rosterWarning').hidden = true
    try { localStorage.setItem(nameKey, chosen) }
    catch { message('This name is only saved for the current tab.') }
    $('join').reset()
    picker.close()
  } catch (error) {
    $('pickerError').textContent = error.message
  } finally {
    switching = picker.inert = false
    renderUser()
  }
}

async function command(body) {
  if (!online || switching) throw Error('Reconnect before editing.')
  const pending = api(base + '/commands', body)
  commands.add(pending)
  try { return await pending }
  finally { commands.delete(pending) }
}
function submit(op, token = null, generation = view.generation) {
  return command({ submit: { generation, op_id: uid(), op, token } })
}
async function edit(change, rev = view.state.rev, generation = view.generation) {
  const result = await submit({ edit: { guard: { revision: { rev } }, edit: change } }, null, generation)
  if (result.unplaced_entries.length) message('Kept in the library: ' + result.unplaced_entries.join(', '))
  return result
}
async function presence() {
  if (!online || switching) return
  const request = ++presenceRequest
  let failure = ''
  try { await command({ presence: { slide: slideId } }) }
  catch (error) { failure = 'Presence update failed · ' + error.message }
  // The timeout is longer than the heartbeat interval. Only a newer result
  // or a new connection supersedes a failure, not another pending request.
  if (!online || request <= presenceSettled) return
  presenceSettled = request
  if (presenceError === failure) return
  presenceError = failure
  renderHeader()
}
function choose(slide, selected) {
  const moved = slideId !== slide
  slideId = slide
  entryId = selected
  render()
  if (moved) presence()
}
function followAfter(id, kind) {
  waitingFor = { id, kind }
  render()
}
function resolveSelection() {
  if (waitingFor) {
    const { id, kind } = waitingFor
    if (kind === 'slide' && byId(doc.slides, id)) {
      slideId = id
      entryId = null
      waitingFor = null
      presence()
    } else if (kind === 'entry' && byId(doc.entries, id)) {
      entryId = id
      waitingFor = null
    }
  }
  current = byId(doc.slides, slideId) || doc.slides[Number(slideId) - 1] || doc.slides[0]
  slideId = current.id
  index = doc.slides.indexOf(current)
  entry = byId(doc.entries, entryId) || byId(doc.entries, current.placements[0]?.entry_id) || doc.entries[0]
  entryId = entry?.id
  const nextUrl = shareUrl()
  if (nextUrl !== location.href) history.replaceState(null, '', nextUrl)
}
function shareUrl() {
  const url = new URL('/p/' + encodeURIComponent(slug), location.origin)
  if (current) url.searchParams.set('slide', current.id)
  if (entry) url.searchParams.set('entry', entry.id)
  url.searchParams.set('tab', tab)
  return url.href
}

function deckEdit(fields, rev, history) {
  const { title, theme, default_layout } = doc.deck
  return edit({ 'set-deck': { title, theme, default_layout, ...fields } }, rev, history)
}
let publishing = false, pendingPublish
function readyLink(text, href) {
  const a = el('a', text)
  Object.assign(a, { href, target: '_blank', rel: 'noopener noreferrer' })
  return a
}
function copyReady(label, path) {
  return button(label, async () => {
    await navigator.clipboard.writeText(new URL(path, location.origin).href)
    message('Copied ' + path)
  })
}
function renderPublications() {
  const { history, ready_url, ready_publication_id } = view.publications
  const ready = history.find(p => p.pub_id === ready_publication_id)
  const building = history.some(p => ['Pending', 'Building'].includes(p.status) || p.status.Promoting)
  const dirty = titleBase || [...edits.values()].some(f => f.dirty || f.saving)
  $('publish').textContent = pendingPublish && !publishing ? 'Retry Publish' : 'Publish Ready'
  $('publish').disabled = !!(!online || publishing || view.status.diverged || !pendingPublish &&
    (building || dirty || ready && ready.source_rev >= view.state.document_rev))
  $('build').textContent = building || publishing ? 'Building…' : dirty ? 'Save changes first' :
    ready ? 'Live · rev ' + ready.source_rev : 'Unpublished'
  $('links').replaceChildren()
  if (ready) $('links').append(copyReady('Share Ready Link', ready_url), copyReady('Pinned Link', ready.pinned_url),
    readyLink('Open Ready ↗', ready_url))
  $('revisions').replaceChildren(...history.toReversed().map(p => {
    const row = el('div', '', 'row')
    const status = typeof p.status === 'string' ? p.status : Object.keys(p.status)[0]
    row.append(el('strong', 'Rev ' + p.source_rev), tag(status, status === 'Failed' ? 'warn' : status === 'Ready' ? 'good' : ''))
    if (status === 'Ready') row.append(readyLink('Open ↗', p.pinned_url), copyReady('Copy pinned', p.pinned_url))
    if (status === 'Failed') row.append(el('small', p.status.Failed.reason))
    return row
  }))
}
$('publish').onclick = attempt(async () => {
  publishing = true
  renderPublications()
  try {
    pendingPublish ??= { op_id: uid(), expected_rev: view.state.rev, expected_generation: view.generation }
    await command({ publish: pendingPublish })
    pendingPublish = undefined
  } catch (error) {
    if ([400, 404, 409, 422].includes(error.status)) pendingPublish = undefined
    throw error
  } finally { publishing = false; renderPublications() }
})

function renderHeader() {
  renderUser()
  renderPublications()
  document.title = doc.deck.title + ' · Slidev Live'
  if (!titleBase) $('title').value = doc.deck.title
  $('theme').value = doc.deck.theme
  $('layout').value = doc.deck.default_layout
  const conflict = titleBase && (titleBase.rev !== view.state.rev || titleBase.history !== view.generation)
  $('saveTitle').hidden = !titleBase
  $('saveTitle').disabled = !!conflict
  $('compare').hidden = !conflict
  if (conflict) $('compare').replaceChildren('Accepted title at rev ' + view.state.rev + ' — ' + doc.deck.title,
    button('Rebase my title', () => { titleBase = titleGuard(); renderHeader() }),
    button('Use accepted title', () => { titleBase = null; renderHeader() }))
  const s = view.status, diverged = s.diverged
  const sync = !remote ? 'Local only' : diverged ? 'Diverged' : s.remote_error ? 'Offline' : s.remote_synced_rev < s.accepted_rev ? 'Pending' : 'Synced'
  const warning = online ? presenceError : reconnectLabel
  const stage = mounted?.state ?? preview.preview_state
  $('status').replaceChildren(...(warning ? [tag(warning, 'warn')] : []),
    tag('Accepted rev ' + s.accepted_rev, 'good'),
    tag('Materialized rev ' + s.materialized_rev + (s.materialization_error ? ' · ' + s.materialization_error : s.ready ? '' : ' · Writing'), s.ready ? 'good' : 'warn'),
    tag('Remote · ' + sync + ' · rev ' + s.remote_synced_rev +
      (s.remote_error === 'S3 bucket is missing' ? ' · ' + s.remote_error : ''), remote && sync !== 'Synced' ? 'warn' : ''),
    tag('Preview · ' + stage, stage === 'Ready' ? 'good' : ['Waiting', 'Error', 'Still loading'].includes(stage) ? 'warn' : ''))
  renderDivergence(diverged)
}

let comparison, comparisonKey
function renderDivergence(pointer) {
  const panel = $('divergence')
  panel.hidden = !pointer
  const key = pointer && pretty([view.generation, view.state.rev, pointer])
  if (comparisonKey === key) return
  comparisonKey = key
  comparison = null
  panel.replaceChildren()
  if (!pointer) return
  panel.append('Remote history differs at rev ' + pointer.rev + '. Replication paused.',
    button('Compare histories', inspect))
}
async function inspect() {
  const key = comparisonKey
  const pair = await api(base + '/divergence')
  if (key !== comparisonKey || pair.expected_local_rev !== view.state.rev || pretty(pair.seen) !== pretty(view.status.diverged))
    throw Error('The histories changed. Compare again.')
  comparison = pair
  const columns = el('div', '', 'histories')
  for (const [label, rev, source] of [['Local', pair.expected_local_rev, pair.local_source], ['Remote', pair.seen.rev, pair.remote_source]]) {
    const column = el('section')
    column.append(el('h2', label + ' · rev ' + rev), el('pre', source))
    columns.append(column)
  }
  $('divergence').replaceChildren(columns, button('Keep Local', () => reconcile(pair, 'local')),
    button('Keep Remote', () => reconcile(pair, 'remote')))
}
async function reconcile(pair, keep) {
  if (pair !== comparison || !confirm('Keep the ' + keep + ' history? This replaces the other copy.')) return
  try {
    await command({ reconcile: { seen: pair.seen, expected_local_rev: pair.expected_local_rev, keep } })
  } catch (error) {
    if (error.status !== 409) throw error
    comparisonKey = undefined
    renderDivergence(view.status.diverged)
    const previous = view
    const frame = await api(base + '/snapshot')
    // An intervening SSE frame wins. Keep its exact decimal epoch, which
    // JSON.parse cannot represent for nanosecond timestamps.
    if (view === previous && Number(view.epoch) === frame.view.epoch && frame.view.seq >= view.seq) {
      frame.view.epoch = view.epoch
      accept(frame)
    }
    if (view.status.diverged) await inspect()
    message('The histories changed. Review the refreshed comparison before choosing again.')
  }
}
function titleGuard() { return { rev: view.state.rev, history: view.generation } }
$('title').oninput = () => { titleBase ??= titleGuard(); renderHeader() }
$('saveTitle').onclick = attempt(async () => {
  const value = $('title').value
  await deckEdit({ title: value }, titleBase.rev, titleBase.history)
  if ($('title').value === value) titleBase = null
  renderHeader()
})
choices('theme', ['default', 'seriph'], theme => deckEdit({ theme }))
choices('layout', layouts, default_layout => deckEdit({ default_layout }))
$('share').onclick = attempt(async () => { await navigator.clipboard.writeText(shareUrl()); message('Link copied') })
$('add').onclick = attempt(async () => {
  const id = uid()
  await edit({ 'insert-slide': { id, layout: null, before: doc.slides[index + 1]?.id ?? null } })
  followAfter(id, 'slide')
})
function renderSlides() {
  const slides = doc.slides
  $('slides').replaceChildren(...slides.map((slide, i) => {
    const item = button('', () => choose(slide.id), slide === current ? 'active' : '')
    const title = el('span', label(byId(doc.entries, slide.placements[0]?.entry_id)))
    const people = view.presence.filter(p => p.slide === slide.id && p.session !== session?.id)
    title.append(el('small', [slide.layout ?? doc.deck.default_layout, ...people.map(p => '● ' + p.name)].join(' · ')))
    item.append(el('b', String(i + 1).padStart(2, '0')), title)
    return item
  }))
  const move = n => edit({ 'move-slide': { id: slideId, before: slides[n]?.id ?? null } })
  const actions = el('div', '', 'actions')
  actions.append(button('↑ Up', () => move(index - 1), '', index === 0),
    button('↓ Down', () => move(index + 2), '', index === slides.length - 1),
    button('Delete', () => confirm('Delete this slide and its notes? Entries stay in the library.') &&
      edit({ 'delete-slide': { id: slideId } }), 'danger', slides.length === 1))
  $('slideActions').replaceChildren(el('small', 'Slide layout '),
    select('Slide layout', ['inherit', ...layouts], current.layout ?? 'inherit',
      value => edit({ 'set-layout': { slide: slideId, layout: value === 'inherit' ? null : value } })), actions)
  $('people').replaceChildren('In this deck ', ...view.presence.map(p => tag(p.session === session?.id ? 'You' : p.name)))
}
const templates = {
  Markdown: { markdown: { text: '# New heading' } },
  'Link card': { 'link-card': { title: 'Link', href: 'https://example.com', description: '' } },
  'Bar chart': { 'bar-chart': { title: 'Chart', items: [{ label: 'A', value: 10 }] } },
}
async function create(body) {
  const id = uid()
  await edit({ 'create-entry': { id, body } })
  followAfter(id, 'entry')
}
$('create').onclick = attempt(() => create(templates[$('kind').value]))
function renderLibrary() {
  const counts = new Map()
  for (const s of doc.slides) for (const p of s.placements) counts.set(p.entry_id, (counts.get(p.entry_id) || 0) + 1)
  $('library').replaceChildren(...doc.entries.map(e => {
    const item = button('', () => choose(slideId, e.id), e === entry ? 'active' : '')
    const count = counts.get(e.id), owner = lease('entry:' + e.id)?.owner
    const name = el('span', label(e))
    name.append(el('small', Object.keys(e.body)[0] + ' · ' + (count ? count + ' placed' : 'Unplaced')))
    item.append(name)
    if (owner) item.append(tag(owner, 'warn'))
    return item
  }))
  $('reuse').replaceChildren()
  if (entry) {
    for (const slot of slots(current))
      $('reuse').append(button('Reuse in ' + slot, () => edit({ 'insert-placement': { id: uid(), entry: entryId, slide: slideId, slot, before: null } })))
    $('reuse').append(button('Duplicate', () => create(entry.body)),
      button('Delete', () => confirm('Permanently delete this unplaced entry?') && edit({ 'delete-entry': { id: entryId } }),
        'danger', counts.has(entryId) || !!lease('entry:' + entryId)))
  }
  const destinations = doc.slides.flatMap((s, i) => slots(s).map(slot => ({ slide: s.id, slot, label: (i + 1) + ' · ' + slot })))
  const rows = current.placements.map(p => {
    const row = el('div', '', 'row')
    const group = current.placements.filter(other => other.slot === p.slot), i = group.indexOf(p)
    const move = (slide, slot, before = null) => edit({ 'move-placement': { id: p.id, slide, slot, before } })
    row.append(button(label(byId(doc.entries, p.entry_id)), () => choose(slideId, p.entry_id)),
      select('Move to slide and slot', destinations.map(d => d.label), (index + 1) + ' · ' + p.slot, name => {
        const d = destinations.find(dest => dest.label === name)
        return move(d.slide, d.slot)
      }), button('↑', () => move(slideId, p.slot, group[i - 1].id), '', !i),
      button('↓', () => move(slideId, p.slot, group[i + 2]?.id), '', i === group.length - 1),
      button('Unplace', () => edit({ 'remove-placement': { id: p.id } })))
    return row
  })
  $('placements').replaceChildren(...(rows.length ? rows : [el('p', 'Select a library entry and reuse it here.')]))
}

// Only field values go to sessionStorage. Tokens and leases live in this module.
const edits = new Map(), prefix = 'slidev:' + slug + ':', retained = new Map()
try {
  for (const key of Object.keys(sessionStorage))
    if (key.startsWith(prefix)) retained.set(key.slice(prefix.length), JSON.parse(sessionStorage.getItem(key)))
} catch { message('Tab storage unavailable. Copy unsaved work before leaving.') }

function retain(key, fields) {
  if (fields) retained.set(key, structuredClone(fields))
  else retained.delete(key)
  try {
    if (fields) sessionStorage.setItem(prefix + key, JSON.stringify(fields))
    else sessionStorage.removeItem(prefix + key)
  } catch { message('Tab storage unavailable. Copy unsaved work before leaving.') }
  recovery()
}
function recovery() {
  $('recovery').hidden = !retained.size
  if (!retained.size && $('message').dataset.kind === 'recovery') message('')
  $('retained').replaceChildren(...Array.from(retained, ([key, value]) => {
    const row = el('article', key)
    row.append(el('pre', pretty(value)))
    return row
  }))
}
function lose(form) {
  clearTimeout(form.timer)
  if (edits.get(form.key) === form) edits.delete(form.key)
}
async function release(form) {
  lose(form)
  if (online) await command({ release: { target: form.target, token: form.token } })
}
async function acquire(key, kind, fields, expected) {
  const [type, id] = key.split(':'), target = { [type]: { id } }
  const history = view.generation, epoch = view.epoch
  const grant = await command({ acquire: { target } })
  if (!online || view.epoch !== epoch || grant.version !== expected) {
    if (online) await command({ release: { target, token: grant.token } })
    throw Error('This content changed. Review the current version and acquire again.')
  }
  const form = { key, kind, id, fields, target, token: grant.token, version: grant.version,
    history, compare: retained.has(key), dirty: false, seen: lease(key)?.session === session.id }
  edits.set(key, form)
  render()
}
function schedule(form) {
  clearTimeout(form.timer)
  form.timer = setTimeout(attempt(() => save(form)), 750)
}
async function save(form, finish = false) {
  clearTimeout(form.timer)
  if (form.compare || edits.get(form.key) !== form) return
  if (form.saving) {
    await form.saving
    if (finish) await save(form, true)
    return
  }
  if (form.dirty) {
    const sent = structuredClone(form.fields)
    form.saving = (async () => {
      const fields = { ...sent }
      if (form.kind === 'bar-chart') fields.items = JSON.parse(fields.items)
      const change = form.kind === 'notes' ? { 'update-notes': { slide: form.id, notes: fields.notes } }
        : { 'update-entry': { id: form.id, body: { [form.kind]: fields } } }
      const result = await submit({ edit: { guard: { version: { version: form.version } }, edit: change } }, form.token, form.history)
      if (edits.get(form.key) !== form) return
      if (result.document_changed) form.version = result.rev
      form.dirty = pretty(sent) !== pretty(form.fields)
      if (form.dirty) schedule(form)
      else retain(form.key, null)
    })()
    try { await form.saving }
    catch (error) {
      if (edits.get(form.key) === form) await release(form).catch(() => {})
      throw error
    } finally { form.saving = null; render() }
  }
  if (finish && edits.get(form.key) === form && !form.dirty) {
    await release(form)
    render()
  }
}
// An accepted proposal can update a target without changing its lease.
// Save acknowledgements may race their own SSE event, so defer comparison
// until the acknowledgement has advanced the form's version.
function syncForm(form) {
  if (form.saving) return
  const notes = form.kind === 'notes'
  const item = byId(notes ? doc.slides : doc.entries, form.id)
  if (!item) return
  const version = notes ? item.notes_version : item.version
  if (version <= form.version) return
  clearTimeout(form.timer)
  form.version = version
  form.refresh = version
  if (form.dirty || form.compare) {
    form.compare = true
    return
  }
  form.fields = notes ? { notes: item.notes } : entryFields(item)
}
function entryFields(item) {
  const fields = { ...Object.values(item.body)[0] }
  if (item.body['bar-chart']) fields.items = pretty(fields.items)
  return fields
}
function renderForm(container, key, kind, accepted, version) {
  const holder = lease(key), form = edits.get(key)
  const editable = form && !form.compare
  const header = el('div', '', 'row')
  const name = { markdown: 'Markdown', 'link-card': 'Link card', 'bar-chart': 'Bar chart', notes: 'Presenter notes' }[kind]
  header.append(el('h2', name), tag(holder?.owner ?? 'Available', holder ? 'warn' : ''))
  if (!form) header.append(button('Acquire lease', () => acquire(key, kind, accepted, version), 'primary', !!holder || !online))
  const actions = el('div', '', 'actions')
  if (form?.compare) {
    actions.append(el('small', 'Compare the retained input below with the accepted content above.'),
      el('pre', pretty(retained.get(key))),
      button('Use retained input', () => {
        if (Object.keys(accepted).join() !== Object.keys(retained.get(key)).join())
          throw Error('This entry changed type. Copy retained fields manually.')
        form.fields = structuredClone(retained.get(key))
        form.compare = false
        form.dirty = true
        render()
      }), button('Use accepted content', () => {
        retain(key, null)
        form.fields = accepted
        form.dirty = false
        form.compare = false
        render()
      }))
  } else if (editable) {
    actions.append(button('Save now', () => save(form), 'primary'), button('Save & finish', () => save(form, true)),
      el('small', form.saving ? 'Saving…' : form.dirty ? 'Unsaved' : 'Saved · v' + form.version))
  } else if (retained.has(key)) actions.append(el('small', 'Input retained in this tab. Acquire the lease to compare.'))
  // Keep the actual fields mounted through lease heartbeats, HMR and save acknowledgements.
  const signature = view.generation + '/' + key + '/' + kind + '/' + (editable ? form.token + '/' + (form.refresh ?? 0) : version)
  if (container.signature !== signature) {
    container.signature = signature
    const body = el('div')
    for (const [field, value] of Object.entries(editable ? form.fields : accepted)) {
      const long = ['text', 'notes', 'description', 'items'].includes(field)
      const control = el(long ? 'textarea' : 'input')
      control.value = value
      control.readOnly = !editable
      control.ariaLabel = name + ' ' + field
      control.oninput = () => {
        form.fields[field] = control.value
        form.dirty = true
        renderPublications()
        retain(key, form.fields)
        schedule(form)
        container.lastChild.lastChild.textContent = 'Unsaved'
      }
      const line = el('label', field === 'items' ? 'Items · JSON array of { label, value }' : long && field !== 'description' ? '' : field)
      line.append(control)
      body.append(line)
    }
    container.replaceChildren(header, body, actions)
  } else {
    container.firstChild.replaceWith(header)
    container.lastChild.replaceWith(actions)
  }
}
function renderForms() {
  if (entry) {
    const kind = Object.keys(entry.body)[0], fields = entryFields(entry)
    renderForm($('entry'), 'entry:' + entryId, kind, fields, entry.version)
  } else {
    $('entry').replaceChildren()
    $('entry').signature = null
  }
  renderForm($('notes'), 'notes:' + slideId, 'notes', { notes: current.notes }, current.notes_version)
  recovery()
}
setInterval(() => {
  if (switching) return
  for (const form of edits.values()) {
    command({ renew: { target: form.target, token: form.token } }).catch(error => {
      if (edits.get(form.key) !== form) return
      // Renewal may have succeeded even if its response was lost. Release
      // only this grant, leaving our other forms and collaborators untouched.
      release(form).catch(() => {})
      message(error.message)
      render()
    })
  }
}, 5000)
setInterval(presence, 12000)
window.addEventListener('pagehide', () => {
  if (!session || !view) return
  // One best-effort departure covers presence and every lease in this tab.
  fetch(base + '/commands', { method: 'POST', keepalive: true, headers: {
    Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json',
  }, body: JSON.stringify('leave') }).catch(() => {})
})
window.addEventListener('pageshow', event => { if (event.persisted) presence() })

$('prepare').onclick = () => {
  pinned = { generation: view.generation, rev: view.state.rev, next_proposal: view.state.next_proposal,
    document: structuredClone(doc) }
  const example = { note: 'Improve opening title', edit: { 'set-deck': { ...doc.deck } } }
  delete example.edit['set-deck'].version
  $('context').value = pretty({ ...pinned, instruction: 'Return one JSON object with note and edit. Keep IDs stable.',
    example, contentExample: entry && { note: 'Revise text', edit: { 'update-entry': { id: entry.id, body: entry.body } } } })
  $('context').hidden = false
  $('context').select()
  if (!$('draft').value) $('draft').value = pretty(example)
}
$('propose').onclick = attempt(async () => {
  if (!pinned) throw Error('Prepare the context before submitting.')
  const { note, edit } = JSON.parse($('draft').value)
  const e = edit['update-entry'], n = edit['update-notes']
  const version = e ? byId(pinned.document.entries, e.id)?.version : n ? byId(pinned.document.slides, n.slide)?.notes_version : null
  if (version === undefined) throw Error('Target missing from prepared context.')
  const guard = version === null ? { revision: { rev: pinned.rev } } : { version: { version } }
  const draft = { id: uid(), author: '', note, edit, guard, base_rev: pinned.rev }
  await submit({ propose: { generation: pinned.next_proposal, draft } }, null, pinned.generation)
  $('draft').value = ''
})
function renderProposals() {
  const pending = view.state.proposals.map(p => {
    const proposal = { history: view.generation, id: p.draft.id, generation: p.generation, checksum: p.checksum }
    const card = el('article', p.draft.author + ' · rev ' + p.draft.base_rev)
    card.append(el('p', p.draft.note), el('pre', pretty(p.draft.edit)),
      button('Accept', () => submit({ 'accept-proposal': { proposal } }, null, proposal.history), 'primary'),
      button('Discard', () => submit({ 'discard-proposal': { proposal } }, null, proposal.history)))
    return card
  })
  $('pending').replaceChildren(...(pending.length ? pending : [el('p', 'No pending proposals.')]))
}
async function refresh() {
  const seq = ++sourceRequest
  const text = await (await request(base + '/source')).text()
  if (seq === sourceRequest) $('markdown').textContent = text
}
$('refresh').onclick = attempt(refresh)
for (const node of document.querySelectorAll('[data-tab]')) node.onclick = () => {
  tab = node.dataset.tab
  render()
  if (tab === 'source') attempt(refresh)()
}
const retryPreview = button('Retry preview', () => { unmountPreview(); render() })
retryPreview.hidden = true
$('open').before(retryPreview)
function unmountPreview() {
  if (!mounted) return
  clearTimeout(mounted.timer)
  mounted.port?.close()
  mounted.frame.remove()
  mounted = null
  retryPreview.hidden = true
}
function mountPreview(href, slide) {
  const frame = el('iframe')
  const item = { frame, href, version: preview.preview_version, epoch: view.epoch }
  mounted = item
  function loading() {
    item.state = 'Loading slide…'
    retryPreview.hidden = true
    $('placeholder').textContent = item.state
    $('placeholder').hidden = false
    clearTimeout(item.timer)
    item.timer = setTimeout(() => {
      if (item !== mounted || item.state === 'Ready') return
      item.state = 'Still loading'
      retryPreview.hidden = false
      $('placeholder').hidden = true
      renderHeader()
    }, 20000)
  }
  loading()
  frame.title = 'Slidev preview'
  frame.src = href
  // The runner is listening, but even an error document fires load. Only
  // accept a rendering acknowledgement from the current preview document.
  frame.onload = () => {
    if (item !== mounted) return
    const confirmed = item.state === 'Ready'
    if (item.port) {
      // Vite can reload the same iframe without a new preview version.
      item.port.close()
      loading()
      renderHeader()
    }
    const { port1, port2 } = new MessageChannel()
    item.port = port1
    port1.onmessage = event => {
      if (item !== mounted || item.port !== port1 || event.data !== 'rendered') return
      port1.close()
      clearTimeout(item.timer)
      item.state = 'Ready'
      retryPreview.hidden = true
      $('placeholder').hidden = true
      renderHeader()
    }
    frame.contentWindow.postMessage({ type: 'slidev-live:check', slide, confirmed }, new URL(frame.src).origin, [port2])
  }
  $('stage').append(frame)
}
function renderPreview() {
  const n = index + 1
  $('index').textContent = n + ' / ' + doc.slides.length
  $('previous').disabled = index === 0
  $('next').disabled = n === doc.slides.length
  $('previous').onclick = () => choose(doc.slides[index - 1].id)
  $('next').onclick = () => choose(doc.slides[n].id)
  const ready = preview.preview_state === 'Ready'
  $('open').hidden = !ready
  if (!ready) {
    $('placeholder').textContent = preview.preview_state === 'Waiting'
      ? 'Waiting for a preview slot. You can keep editing.'
      : 'Preview · ' + preview.preview_state
    unmountPreview()
    $('placeholder').hidden = false
    return
  }
  const href = preview.url.replaceAll('{slide}', n)
  $('open').href = href
  if (!mounted || mounted.version !== preview.preview_version || mounted.epoch !== view.epoch || mounted.href !== href) {
    unmountPreview()
    mountPreview(href, n)
  }
}
function render() {
  if (!view) return
  resolveSelection()
  for (const name of tabs) $(name).hidden = name !== tab
  for (const node of document.querySelectorAll('[data-tab]')) node.classList.toggle('active', node.dataset.tab === tab)
  // Hidden targets must not hold leases indefinitely after navigation.
  for (const form of edits.values()) {
    syncForm(form)
    if (form.key === 'entry:' + entryId || form.key === 'notes:' + slideId) continue
    if (!form.dirty && !form.saving) release(form).catch(error => message(error.message))
  }
  renderPreview()
  renderHeader()
  renderSlides()
  renderLibrary()
  renderForms()
  renderProposals()
}

function accept(frame) {
  const next = frame.view
  const reset = !online || next.epoch !== view?.epoch || next.generation !== view?.generation
  const changed = reset || next.state.rev !== view.state.rev
  if (reset) {
    presenceSettled = presenceRequest
    presenceError = ''
    for (const form of edits.values()) lose(form)
  } else for (const form of edits.values()) {
    const holder = next.leases.find(item => item.target === form.key)
    if (holder?.session === session.id) form.seen = true
    else if (form.seen || holder) lose(form)
  }
  view = next
  doc = next.state.document
  preview = frame.preview
  remote = frame.remote_enabled
  online = true
  render()
  if (reset) {
    presence()
    if (retained.size && $('message').hidden)
      message('This tab has retained input. Acquire a lease to compare it.', 'recovery')
  }
  if (tab === 'source' && changed) attempt(refresh)()
}
async function stream(signal) {
  const res = await request(base + '/events', undefined, signal)
  let pending = ''
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    if (signal.aborted) return
    pending += chunk
    const frames = pending.split('\n\n')
    pending = frames.pop()
    for (const frame of frames) {
      const line = frame.split('\n').find(s => s.startsWith('data: '))
      if (!line) continue
      const value = JSON.parse(line.slice(6))
      if (frame.startsWith('event: error')) throw Error(value)
      // Epoch is a nanosecond u64. Preserve the exact decimal string from the SSE ID.
      value.view.epoch = frame.match(/^id: (\d+)-/m)[1]
      accept(value)
    }
  }
}
async function start() {
  let interrupted
  while (true) {
    connection = new AbortController()
    const fresh = !session
    let reason
    try {
      // We discarded the grants on disconnect. Settle earlier acquisitions
      // before releasing them, and never leave under a replacement bearer.
      if (session && interrupted === session) {
        await Promise.allSettled(commands)
        await api(base + '/commands', 'leave')
      }
      interrupted = null
      session ??= await newSession()
      await stream(connection.signal)
      if (connection.signal.aborted) continue
    } catch (error) {
      if (connection.signal.aborted) continue
      if (error.status === 401 && session) {
        // Expiry on restart is expected. Rejection of a new bearer isn't.
        if (fresh) reason = error.message
        online = false
        session = null
      } else if (error.status === 404 && session && !view) {
        try {
          await api('/api/decks', { id: slug, title: slug, op_id: uid() })
          continue
        } catch (createError) { if (createError.status !== 409) reason = createError.message }
      } else reason = error.message
    }
    // Transport failures belong to the offline status. A fresh snapshot
    // replaces it without discarding unrelated messages about user actions.
    reconnectLabel = reason ? 'Reconnecting… ' + reason : 'Reconnecting…'
    if (online) interrupted = session
    online = false
    for (const form of edits.values()) lose(form)
    if (view) render()
    else $('status').textContent = reconnectLabel
    await pause(1500)
  }
}

// Roster discovery never delays the session, deck or preview.
refreshUsers().catch(() => {}) // The picker refreshes again on open.
start()
