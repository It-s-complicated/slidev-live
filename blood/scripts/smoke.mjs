// Run from blood/ after building. Never inherits real S3 credentials.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createServer } from 'node:http'
import { text } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'

const tmp = await mkdtemp((process.env.TMPDIR || '/var/tmp') + '/live-smoke-')
const binary = process.argv[2] || 'target/live'
const origin = 'http://127.0.0.1:39720', preview = 'http://127.0.0.1:39722'
const objects = new Map(), calls = []
const occupied = createServer((_, res) => res.writeHead(503).end())
const delayed = Promise.withResolvers()
const latest = '/mock/presentations/demo/latest'
const store = createServer(async (req, res) => {
  calls.push(req.method + ' ' + req.url)
  const old = objects.get(req.url)
  if (req.method === 'GET') {
    if (req.url === '/mock/presentations/slow/latest') {
      delayed.resolve()
      await sleep(1750)
    }
    if (!old) return res.writeHead(404).end()
    return res.writeHead(200, { etag: old.etag }).end(old.body)
  }
  if (old ? req.headers['if-match'] !== old.etag : req.headers['if-none-match'] !== '*')
    return res.writeHead(412).end()
  const etag = '"' + calls.length + '"'
  objects.set(req.url, { etag, body: await text(req) })
  res.writeHead(200, { etag }).end()
})
store.listen(0, '127.0.0.1')
await once(store, 'listening')
const env = { PATH: process.env.PATH, TMPDIR: tmp, S3_ENDPOINT: 'http://127.0.0.1:' + store.address().port,
  AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_REGION: 'test', CELLD_BUCKET: 's3://mock' }
let child
const localEnv = { PATH: env.PATH, TMPDIR: tmp }
async function start({ data = 'data', runner, proxy = false, remote = true, disposable = false } = {}) {
  const args = ['--listen', '127.0.0.1:39720', '--data-dir', tmp + '/' + data,
    '--preview-port-start', '39721', '--preview-port-end', '39722']
  if (!disposable) args.push('--workspace-dir', tmp + '/work')
  if (runner === 'off') args.push('--no-preview')
  else if (runner) args.push('--slidev-runner', runner)
  if (proxy) args.push('--trust-proxy-header', 'X-User', '--public-origin', origin)
  child = spawn(binary, args, { env: remote ? env : localEnv, stdio: 'inherit' })
  for (let i = 0; i < 80; i++) {
    await sleep(50)
    assert.equal(child.exitCode, null)
    if (await fetch(origin + '/healthz').then(r => r.ok).catch(() => false)) return
  }
  throw Error('server startup timeout')
}
async function stop(signal) {
  const exit = once(child, 'exit')
  child.kill(signal)
  const timer = setTimeout(() => child.kill('SIGKILL'), 7000)
  const result = await exit
  clearTimeout(timer)
  child = null
  assert.deepEqual(result, [0, null])
}
async function api(path, session, data, status = 200, headers = {}) {
  const res = await fetch(origin + '/api/' + path, { method: data ? 'POST' : 'GET',
    headers: { origin, 'Content-Type': 'application/json', authorization: 'Bearer ' + session?.token, ...headers },
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(35000) })
  if (res.status !== status) throw Error(path + ' ' + res.status + ' ' + await res.text())
  return res
}
async function* events(session, id = 'demo') {
  const res = await api('p/' + id + '/events', session)
  assert.equal(res.headers.get('x-live-deck'), null)
  assert.equal(res.headers.get('x-live-expiry'), null)
  assert.match(res.headers.get('content-type'), /text\/event-stream/)
  let buffer = ''
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const frames = (buffer + chunk).split('\n\n')
    buffer = frames.pop()
    for (const frame of frames) {
      if (!frame.startsWith('event: snapshot')) continue
      assert.match(frame, /id: \d+-\d+/)
      assert(!frame.includes('"token"'))
      yield JSON.parse(frame.split('data: ')[1])
    }
  }
  throw Error('stream ended')
}
async function until(stream, predicate) {
  while (true) {
    const { value } = await stream.next()
    if (predicate(value)) return value
  }
}
try {
  await mkdir(tmp + '/work/sibling', { recursive: true })
  await symlink(tmp + '/work', tmp + '/alias')
  for (const flags of [
    ['--data-dir', tmp + '/work', '--workspace-dir', tmp + '/work/deck'],
    ['--data-dir', tmp + '/alias/db', '--workspace-dir', tmp + '/work'],
    ['--data-dir', tmp + '/work', '--workspace-dir', tmp + '/alias'],
    ['--listen', '127.0.0.1:3045'], ['--trust-proxy-header', 'Host', '--public-origin', origin],
    ['--trust-proxy-header', 'X User', '--public-origin', origin], ['--public-origin', 'https://bad.example/path'],
  ]) assert.equal(spawnSync(binary, flags, { env, timeout: 2000 }).status, 2, flags.join(' '))
  console.log('PASS rejected overlapping paths, listen port, malformed trust header and public origin')
  await writeFile(tmp + '/pnpm-workspace.yaml', 'packages: [work/*]\n')
  occupied.listen(39721, '127.0.0.1')
  await once(occupied, 'listening')
  await start()
  assert.equal(calls.length, 0)
  assert.deepEqual(await (await fetch(origin + '/healthz')).json(), { ok: true })
  assert.match(await (await fetch(origin + '/p/demo?slide=1&tab=edit')).text(), /Acquire lease|Content library/)
  assert.equal((await fetch(origin + '/?slide=1&tab=edit', { redirect: 'manual' })).headers.get('location'), '/p/welcome?slide=1&tab=edit')
  await api('sessions', null, {}, 403, { origin: 'https://other.invalid' })
  await api('p/demo/events', null, null, 401)
  const missingOrigin = await fetch(origin + '/api/sessions', { method: 'POST' })
  assert.equal(missingOrigin.status, 403)
  const session = async () => (await api('sessions', null, {}, 201)).json()
  const a = await session(), b = await session()
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.token, b.token)
  const deck = { op_id: 'start', id: 'demo', title: 'Demo' }
  for (let i = 0; i < 2; i++) await api('decks', a, deck, 201)
  const streams = [events(a), events(b)]
  const both = predicate => Promise.all(streams.map(s => until(s, predicate)))
  const [first] = await both(f => f.preview.preview_state === 'Ready' && f.view.status.remote_synced_rev === 1)
  const original = objects.get(latest)
  assert.equal(first.preview.url, preview + '/{slide}')
  const repo = resolve(import.meta.dirname, '../..')
  for (const path of ['sibling/marker.txt', 'parent.txt', 'demo/.env.test', 'demo/test.pem', 'demo/.dev.vars', 'demo/.npmrc']) {
    const file = tmp + '/work/' + path
    await writeFile(file, 'harmless-marker')
    const response = await fetch(preview + '/@fs/' + file)
    assert.equal(response.status, 403, path)
    const html = await response.text()
    assert(!html.includes('harmless-marker'))
    const allow = [...html.matchAll(/<br\/>- ([^<]+)/g)].map(m => m[1])
    assert.deepEqual(allow.sort(), [tmp + '/work/demo', repo + '/apps/structured-poc/node_modules', repo + '/node_modules'].sort())
  }
  console.log('PASS occupied port recovery, resolved allow list, sibling and parent markers, Vite sensitive files')
  assert.equal((await fetch(preview + '/1')).status, 200)
  assert.equal((await fetch(preview + '/__mcp')).status, 403)
  assert.equal((await fetch(preview + '/', { method: 'POST' })).status, 403)
  console.log('PASS health, editor, origin, sessions, two streams, Slidev 200, read-only policy and S3 rev 1')
  const cmd = (s, data, code) => api('p/demo/commands', s, data, code)
  const target = { entry: { id: 'intro' } }
  const grant = await (await cmd(a, { acquire: { target } })).json()
  await cmd(b, { acquire: { target } }, 409)
  const { generation } = first.view
  const op = { edit: { guard: { version: { version: grant.version } }, edit: {
    'update-entry': { id: 'intro', body: { markdown: { text: '# Live fan-out' } } },
  } } }
  await cmd(a, { submit: { generation, op_id: 'edit', op, token: grant.token } })
  const updated = await both(f => f.view.status.materialized_rev === 2)
  for (const f of updated) {
    assert.equal(f.view.state.document.entries[0].body.markdown.text, '# Live fan-out')
    assert.equal(f.preview.preview_version, first.preview.preview_version)
  }
  const source = await readFile(tmp + '/work/demo/slides.md', 'utf8')
  assert.match(source, /# Live fan-out/)
  assert.equal(await (await api('p/demo/source', b)).text(), source)
  console.log('PASS lease contention, rev 2 on both streams, exact slides.md and stable HMR version')
  const theme = { edit: { guard: { revision: { rev: 2 } }, edit: {
    'set-deck': { title: 'Demo', theme: 'seriph', default_layout: 'default' },
  } } }
  await cmd(b, { submit: { generation, op_id: 'theme', op: theme, token: null } })
  await both(f => f.view.status.remote_synced_rev === 3 && f.preview.preview_state === 'Ready' &&
    f.preview.preview_version > first.preview.preview_version)
  assert.equal((await fetch(preview + '/1')).status, 200)
  const moved = objects.get(latest)
  await stop('SIGTERM')
  occupied.close()
  assert.equal(await fetch(preview + '/1').then(() => true).catch(() => false), false)
  console.log('PASS Seriph restart, rev 3 remote CAS and SIGTERM teardown')
  await start({ data: 'cold', runner: 'off', proxy: true })
  await api('sessions', null, {}, 401)
  const headers = { 'X-User': 'Ada' }
  const user = await (await api('sessions', null, {}, 201, headers)).json()
  await api('p/demo/snapshot', user, null, 401, { 'X-User': 'Other' })
  const cold = await (await api('p/demo/snapshot', user, null, 200, headers)).json()
  assert.equal(cold.view.state.rev, 3)
  assert.equal(cold.preview.preview_state, 'Stopped')
  assert(calls.every(call => /^(GET|PUT) \/mock\/presentations\/demo\//.test(call)))
  const slow = api('p/slow/snapshot', user, null, 404, headers)
  await Promise.race([delayed.promise, slow.then(() => { throw Error('missing delayed read') })])
  const t = performance.now()
  const responses = await Promise.all([fetch(origin + '/healthz'), api('p/demo/snapshot', user, null, 200, headers)])
  await Promise.all(responses.map(r => r.json()))
  const ms = performance.now() - t
  assert(ms < 250, 'blocked reactor for ' + ms + 'ms')
  await slow
  console.log('PASS health and resident snapshot during 1750ms S3 read in ' + Math.round(ms) + 'ms')
  objects.set('/mock/presentations/broken/latest', { etag: '"bad"', body: '{}' })
  const broken = await api('p/broken/snapshot', user, null, 503, headers)
  assert.match((await broken.json()).message, /Damaged/)
  await stop('SIGINT')
  console.log('PASS proxy identity, cold restore, no bucket listings, preview disabled and SIGINT')
  await start({ data: 'compare', runner: 'off' })
  objects.delete(latest)
  const reviewer = await session()
  await api('decks', reviewer, { ...deck, title: 'Local branch' }, 201)
  objects.set(latest, original)
  const changes = events(reviewer)
  await until(changes, f => f.view.status.diverged)
  const pair = await (await api('p/demo/divergence', reviewer)).json()
  assert.match(pair.local_source, /Local branch/)
  assert.match(pair.remote_source, /Demo/)
  const local = (await (await api('p/demo/snapshot', reviewer)).json()).view
  const draft = { id: 'ai', base_rev: 1, author: 'Spoof', note: 'review', guard: { version: { version: 1 } }, edit: op.edit.edit }
  await cmd(reviewer, { submit: { generation: local.generation, op_id: 'p1', token: null, op: { propose: { generation: 1, draft } } } })
  const proposed = await until(changes, f => f.view.state.rev === 2)
  assert.equal(proposed.view.state.proposals[0].draft.author, reviewer.owner)
  await cmd(reviewer, { reconcile: { seen: pair.seen, keep: 'remote', expected_local_rev: pair.expected_local_rev } }, 409)
  await cmd(reviewer, { reconcile: { seen: pair.seen, keep: 'local' } }, 422)
  console.log('PASS inspection, stale local revision, required guard and authenticated proposal author')
  await browserChecks(moved)
  await changes.return()
  await stop('SIGTERM')
  await start({ data: 'local', runner: 'off', remote: false, disposable: true })
  const workspaces = async () => (await readdir(tmp)).filter(name => name.startsWith('slidev-live-'))
  const roots = await workspaces()
  assert.equal(roots.length, 1)
  assert.equal((await stat(tmp + '/' + roots[0])).mode & 0o777, 0o700)
  await largeDeck(await session())
  await stop('SIGTERM')
  assert.deepEqual(await workspaces(), [])
  await slowPreview()
} finally {
  occupied.close()
  if (child?.exitCode === null) await stop('SIGTERM')
  store.close()
  await rm(tmp, { recursive: true, force: true })
}

async function largeDeck(session) {
  await api('decks', session, { op_id: 'start', id: 'large', title: 'Large' }, 201)
  const { view } = await (await api('p/large/snapshot', session)).json()
  const send = body => api('p/large/commands', session, body)
  const text = '"'.repeat(19800) + ' UTF-8 ✓'
  for (let rev = 1; rev <= 9; rev++) {
    const edit = { 'create-entry': { id: 'e' + rev, body: { markdown: { text } } } }
    await send({ submit: { generation: view.generation, op_id: 'op' + rev, token: null,
      op: { edit: { guard: { revision: { rev } }, edit } } } })
  }
  const stream = events(session, 'large')
  const initial = await until(stream, () => true)
  const size = Buffer.byteLength(JSON.stringify(initial))
  assert(size > 300 * 1024)
  assert.equal(initial.view.state.document.entries.at(-1).body.markdown.text, text)
  const edit = { 'set-deck': { title: 'Updated', theme: 'default', default_layout: 'default' } }
  await send({ submit: { generation: view.generation, op_id: 'title', token: null,
    op: { edit: { guard: { revision: { rev: 10 } }, edit } } } })
  await until(stream, f => f.view.state.document.deck.title === 'Updated')
  await api('p/large/commands', session, { presence: { slide: null } }, 204)
  await until(stream, f => f.view.presence.some(p => p.session === session.id))
  await stream.return()
  console.log('PASS initial ' + size + '-byte snapshot, subsequent edit and presence on one SSE connection')
}

async function browserChecks(moved) {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', e => errors.push(e))
    page.on('dialog', d => d.accept())
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: value => { window.copied = value } } })
    })
    await page.goto(origin + '/p/demo')
    await page.getByText('Compare histories').click()
    await page.getByText('Remote · rev 1', { exact: true }).waitFor()
    objects.set(latest, moved)
    await page.getByText('Keep Remote').click()
    await page.getByText('Remote · rev 3', { exact: true }).waitFor()
    assert.match(await page.locator('.histories').innerText(), /Live fan-out/)
    await page.getByText('Keep Remote').click()
    await page.locator('#divergence').waitFor({ state: 'hidden' })
    console.log('PASS Chromium reloads comparison after remote pointer conflict and applies reviewed history')

    await page.goto(origin + '/p/lease?secret=private&slide=1&tab=edit&entry=bad#fragment')
    await page.locator('#entry').getByText('Acquire lease').click()
    await page.getByText('Saved · v1').waitFor()
    await page.locator('#share').click()
    const copied = await page.evaluate(() => window.copied)
    assert.equal(copied, page.url())
    assert.equal(new URL(copied).hash, '')
    assert.deepEqual([...new URL(copied).searchParams.keys()], ['slide', 'entry', 'tab'])
    assert.equal(new URL(copied).searchParams.get('entry'), 'intro')
    for (const dirty of [false, true]) {
      await page.locator('[data-tab=ai]').click()
      await page.locator('#prepare').click()
      const text = dirty ? '# Accepted twice' : '# Accepted once'
      await page.locator('#draft').fill(JSON.stringify({ note: 'Improve', edit: {
        'update-entry': { id: 'intro', body: { markdown: { text } } },
      } }))
      await page.locator('#propose').click()
      await page.getByText('Accept', { exact: true }).waitFor()
      if (dirty) {
        // Type and accept before the 750ms autosave timer can run.
        await page.evaluate(() => {
          const field = document.querySelector('#entry textarea')
          field.value = 'unpublished'
          field.dispatchEvent(new Event('input'))
          document.querySelector('#pending button').click()
        })
      } else await page.getByText('Accept', { exact: true }).click()
      await page.locator('[data-tab=edit]').click()
      const field = page.locator('#entry textarea')
      if (dirty) {
        await page.getByText('Use accepted content').waitFor()
        assert.equal(await field.inputValue(), text)
        assert.match(await page.locator('#entry pre').textContent(), /unpublished/)
        await page.getByText('Use retained input').click()
        assert.equal(await field.inputValue(), 'unpublished')
        await page.getByText('Save now').click()
        await page.getByText('Saved · v6').waitFor()
      } else {
        await page.getByText('Saved · v3').waitFor()
        assert.equal(await field.inputValue(), text)
      }
    }
    assert.deepEqual(errors, [])
    console.log('PASS Chromium canonical links, active lease acceptance, dirty compare and retained save')
  } finally { await browser.close() }
}

async function slowPreview() {
  const runner = tmp + '/stubborn.mjs'
  await writeFile(runner, `
    import { appendFileSync } from 'node:fs'
    const log = line => appendFileSync(process.env.TMPDIR + '/children', line + '\\n')
    process.on('SIGTERM', () => log('term ' + process.pid))
    setInterval(() => {}, 1000)
    log('up ' + process.pid + ' ' + process.argv[3])
    console.log('{"type":"ready"}')
  `)
  await start({ data: 'stubborn', runner, remote: false })
  const user = await (await api('sessions', null, {}, 201)).json()
  const decks = await Promise.all(['one', 'two'].map(async id => {
    await api('decks', user, { op_id: 'start', id, title: id }, 201)
    const stream = events(user, id)
    const f = await until(stream, x => x.preview.preview_state === 'Ready')
    return { id, stream, f }
  }))
  const before = (await readFile(tmp + '/children', 'utf8')).trim().split('\n')
  await Promise.all(decks.map(({ id, f }) => api('p/' + id + '/commands', user, { submit: {
    generation: f.view.generation, op_id: 'restart', token: null, op: { edit: { guard: { revision: { rev: 1 } },
      edit: { 'set-deck': { title: id, theme: 'seriph', default_layout: 'default' } } } },
  } })))
  for (let i = 0; i < 80; i++) {
    if ((await readFile(tmp + '/children', 'utf8')).match(/term /g)?.length === 2) break
    await sleep(20)
  }
  const log = await readFile(tmp + '/children', 'utf8')
  assert.equal(log.match(/term /g)?.length, 2)
  assert.equal(log.match(/up /g)?.length, 2)
  const t = performance.now()
  assert.equal((await fetch(origin + '/healthz')).status, 200)
  assert(performance.now() - t < 250)
  await Promise.all(decks.map(({ stream, f }) => until(stream, x => x.preview.preview_state === 'Ready' &&
    x.preview.preview_version > f.preview.preview_version)))
  for (const line of before) assert.throws(() => process.kill(Number(line.split(' ')[1]), 0), { code: 'ESRCH' })
  await stop('SIGTERM')
  console.log('PASS simultaneous unresponsive children, responsive health, reap and reserved ports')
}
