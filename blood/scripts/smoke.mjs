// Run after building. Never inherits real S3 credentials.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createServer } from 'node:http'
import { buffer } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'

process.chdir(resolve(import.meta.dirname, '..'))
const tmp = await mkdtemp((process.env.TMPDIR || '/var/tmp') + '/live-smoke-')
const binary = process.argv[2] || 'target/live'
const origin = 'http://127.0.0.1:39720', preview = 'http://127.0.0.1:39722'
const objects = new Map(), calls = []
const occupied = createServer((_, res) => res.writeHead(503).end())
const delayed = Promise.withResolvers()
const slowViewers = Promise.withResolvers()
let activeViewers = 0, stallReady, deliverReady, manifestFailure, frozenLatest
const latest = '/mock/presentations/demo/latest'
let missingPrefix = '/mock/presentations/missing-bucket/'
const store = createServer(async (req, res) => {
  calls.push(req.method + ' ' + req.url)
  if (missingPrefix && req.url.startsWith(missingPrefix))
    return res.writeHead(404).end('<Error><Code>NoSuchBucket</Code><Message>private detail</Message></Error>')
  const old = objects.get(req.url)
  if (req.method === 'GET') {
    if (req.url === manifestFailure) {
      manifestFailure = null
      return res.writeHead(503).end()
    }
    if (req.url.startsWith('/mock/presentations/slow-viewer-')) {
      if (++activeViewers === 4) slowViewers.resolve()
      await sleep(1750)
      activeViewers--
    }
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
  if (req.url === frozenLatest) return res.writeHead(503).end()
  if (req.url === stallReady) {
    const body = await buffer(req)
    deliverReady = () => {
      assert.equal(req.headers['if-match'], objects.get(req.url).etag)
      objects.set(req.url, { etag, body })
    }
    stallReady = null
    return res.destroy()
  }
  objects.set(req.url, { etag, body: await buffer(req) })
  res.writeHead(200, { etag }).end()
})
store.listen(0, '127.0.0.1')
await once(store, 'listening')
const env = { PATH: process.env.PATH, TMPDIR: tmp, S3_ENDPOINT: 'http://127.0.0.1:' + store.address().port,
  AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_REGION: 'test', CELLD_BUCKET: 's3://mock' }
let child
const localEnv = { PATH: env.PATH, TMPDIR: tmp }
async function start({ data = 'data', runner, builder, publicViewers, proxy = false, remote = true, disposable = false,
  publicOrigin, dropReadOverride, stderr } = {}) {
  const args = ['--listen', '127.0.0.1:39720', '--data-dir', tmp + '/' + data,
    '--preview-port-start', '39721', '--preview-port-end', '39722']
  args.push('--artifacts-dir', tmp + '/' + data + '-artifacts')
  if (builder) args.push('--slidev-build', builder)
  if (publicViewers) args.push('--public-viewers')
  if (!disposable) args.push('--workspace-dir', tmp + '/work')
  if (runner === 'off') args.push('--no-preview')
  else if (runner) args.push('--slidev-runner', runner)
  if (proxy) args.push('--trust-proxy-header', 'X-User', '--public-origin', origin)
  if (publicOrigin) args.push('--public-origin', publicOrigin)
  // Root otherwise bypasses mode 000. Keep the same UID and access to the test workspace.
  const command = dropReadOverride && process.getuid() === 0
    ? ['setpriv', '--bounding-set=-dac_override,-dac_read_search', '--', binary] : [binary]
  child = spawn(command[0], [...command.slice(1), ...args], {
    env: remote ? env : localEnv, stdio: ['inherit', 'inherit', stderr ? 'pipe' : 'inherit'],
  })
  if (stderr) child.stderr.setEncoding('utf8').on('data', chunk => stderr.push(chunk))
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
    ['--data-dir', tmp, '--workspace-dir', '/var/tmp/other-work'],
    ['--artifacts-dir', tmp, '--workspace-dir', '/var/tmp/other-work'],
    ['--data-dir', tmp + '/work', '--workspace-dir', tmp + '/work/deck'],
    ['--data-dir', tmp + '/alias/db', '--workspace-dir', tmp + '/work'],
    ['--data-dir', tmp + '/work', '--workspace-dir', tmp + '/alias'],
    ['--workspace-dir', tmp + '/work', '--artifacts-dir', tmp + '/alias/build'],
    ['--data-dir', tmp + '/db', '--artifacts-dir', tmp + '/db/r'],
    ['--listen', '0.0.0.0:39720', '--allow-adhoc-users'],
    ['--listen', '0.0.0.0:39720', '--public-origin', origin],
    ['--listen', '0.0.0.0:39720', '--allow-adhoc-users', '--public-origin', origin + '/'],
    ['--allow-adhoc-users', '--trust-proxy-header', 'X-User', '--public-origin', origin],
    ['--listen', '127.0.0.1:3045'], ['--trust-proxy-header', 'Host', '--public-origin', origin],
    ['--trust-proxy-header', 'X User', '--public-origin', origin], ['--public-origin', 'https://bad.example/path'],
  ]) assert.equal(spawnSync(binary, flags, { env, timeout: 2000 }).status, 2, flags.join(' '))
  for (const flag of ['--data-dir', '--artifacts-dir', '--workspace-dir']) {
    assert.equal(spawnSync(binary, [flag, tmp + '/work'], { env: { ...env, TMPDIR: tmp + '/alias' }, timeout: 2000 }).status, 2)
  }
  assert.equal(spawnSync(binary, [], { env: { ...env, TMPDIR: resolve('..') }, timeout: 2000 }).status, 2)
  assert.equal(spawnSync(binary, ['--preview-url-template', 'https://preview.example/{slide}'], {
    env: { ...localEnv, PREVIEW_BASE_PREFIX_PORT: '1' }, timeout: 2000,
  }).status, 2)
  console.log('PASS rejected overlapping paths, listen port, malformed trust header and public origin')
  await writeFile(tmp + '/pnpm-workspace.yaml', 'packages: [work/*]\n')
  occupied.listen(39721, '127.0.0.1')
  await once(occupied, 'listening')
  await start({ runner: 'off' })
  const users = async () => (await api('users')).json()
  assert.deepEqual(await users(), { mode: 'adhoc', users: [] })
  const anonymous = await fetch(origin + '/api/sessions', { method: 'POST', headers: { origin } })
  assert.equal(anonymous.status, 201)
  assert.match((await anonymous.json()).owner, /^Editor [a-f0-9]{5}$/)
  for (const name of ['', ' ', 'a,b', 'a\nb', 'a\tb', 'a'.repeat(41), null, 1, {}])
    await api('sessions', null, { name }, 400)
  assert.deepEqual(await users(), { mode: 'adhoc', users: [] })
  const named = async name => (await api('sessions', null, { name }, 201)).json()
  assert.equal((await named('  Zoë  ')).owner, 'Zoë')
  const [same, other] = await Promise.all([named('ZOË'), named('Alex')])
  assert.equal(same.owner, 'Zoë')
  assert.notEqual(same.token, other.token)
  const roster = await users()
  assert.deepEqual(roster.users.toSorted(), ['Alex', 'Zoë'])
  assert.deepEqual(await readdir(tmp + '/data'), ['users.json'])
  assert.deepEqual(JSON.parse(await readFile(tmp + '/data/users.json', 'utf8')), roster.users)
  assert.equal((await stat(tmp + '/data/users.json')).mode & 0o777, 0o600)
  await stop('SIGTERM')
  await start()
  assert.deepEqual(await users(), roster)
  console.log('PASS loopback anonymous and named users, validation, concurrent writes and restart without any deck or remote access')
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
  await api('users', null, null, 401)
  assert.deepEqual(await (await api('users', null, null, 200, headers)).json(), { mode: 'proxy', user: 'Ada' })
  const user = await (await api('sessions', null, { name: 'Spoof' }, 201, headers)).json()
  assert.equal(user.owner, 'Ada')
  const malformed = await fetch(origin + '/api/sessions', { method: 'POST', headers: { ...headers, origin }, body: '{' })
  assert.equal((await malformed.json()).owner, 'Ada')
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
  const rush = Promise.all(Array.from({ length: 6 }, (_, i) => fetch(origin + '/v/slow-viewer-' + i, { headers })))
  await Promise.race([slowViewers.promise, rush.then(() => { throw Error('missing concurrent viewer reads') })])
  const startRead = performance.now()
  await Promise.all([fetch(origin + '/healthz').then(r => r.json()), api('p/demo/snapshot', user, null, 200, headers).then(r => r.json())])
  const elapsed = performance.now() - startRead
  assert(elapsed < 100, 'viewer pool starved editor for ' + elapsed + 'ms')
  assert((await rush).every(r => r.status === 404))
  console.log('PASS health and resident editor during six slow viewers in ' + Math.round(elapsed) + 'ms')
  objects.set('/mock/presentations/broken/latest', { etag: '"bad"', body: '{}' })
  const broken = await api('p/broken/snapshot', user, null, 503, headers)
  assert.match((await broken.json()).message, /Damaged/)
  const unavailable = await api('p/missing-bucket/snapshot', user, null, 503, headers)
  const message = (await unavailable.json()).message
  assert.match(message, /S3 bucket is missing/)
  assert.doesNotMatch(message, /private detail/)
  assert.equal((await fetch(origin + '/v/missing-bucket', { headers })).status, 503)
  console.log('PASS missing storage bucket returns 503 for cold editor and viewer without leaking the response')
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
  await plainHttpEditor()
  await slowPreview()
  await publications()
  await damagedRosters()
  await publicationFaults()
} finally {
  occupied.close()
  if (child?.exitCode === null) await stop('SIGTERM')
  store.close()
  await rm(tmp, { recursive: true, force: true })
}

async function plainHttpEditor() {
  const { chromium } = await import('playwright-core')
  const publicOrigin = 'http://editor.test:39720'
  await start({ data: 'plain', runner: 'off', remote: false, publicOrigin })
  // A directory cannot be atomically replaced by a file, even as root.
  const path = tmp + '/plain/users.json'
  await mkdir(path, { recursive: true })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-proxy-server', '--host-resolver-rules=MAP editor.test 127.0.0.1'] })
  try {
    const page = await browser.newPage({ storageState: { cookies: [], origins: [
      { origin: publicOrigin, localStorage: [{ name: 'slidev:displayName', value: 'Ada' }] },
    ] } })
    page.setDefaultTimeout(10000)
    const sessions = [], ids = [], errors = []
    page.on('pageerror', e => errors.push(e))
    page.on('response', res => {
      if (res.request().method() !== 'POST') return
      const body = res.request().postDataJSON()
      if (res.url().endsWith('/api/sessions')) sessions.push([body, res.status()])
      if (body.op_id || body.submit) ids.push(body.op_id ?? body.submit.op_id)
    })
    await page.goto(publicOrigin + '/p/plain')
    assert.deepEqual(await page.evaluate(() => [isSecureContext, typeof crypto.randomUUID]), [false, 'undefined'])
    await page.locator('#user:enabled').filter({ hasText: /Editor [a-f0-9]{5}/ }).waitFor()
    await page.locator('#rosterWarning').filter({ hasText: /edit anonymously/ }).waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('slidev:displayName')), 'Ada')
    await page.locator('#title').fill('Edited anonymously')
    await page.locator('#saveTitle').click()
    await page.locator('#status').getByText('Accepted rev 2').waitFor()
    assert.deepEqual(sessions, [[{ name: 'Ada' }, 503], [{}, 201]])
    assert.equal(new Set(ids).size, 2)
    for (const id of ids) assert.match(id, /^x[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    await rm(path, { recursive: true })
    // A generic outage must retry the same name, never silently change identity.
    await page.route('**/api/sessions', route => route.fulfill({ status: 503 }), { times: 1 })
    await page.reload()
    await page.locator('#user:enabled').filter({ hasText: 'Ada' }).waitFor()
    assert.deepEqual(sessions.slice(2), [[{ name: 'Ada' }, 503], [{ name: 'Ada' }, 201]])
    assert(await page.locator('#rosterWarning').isHidden())
    assert(await page.locator('#message').isHidden())
    assert.equal(await page.locator('#title').inputValue(), 'Edited anonymously')
    assert.deepEqual(errors, [])
    console.log('PASS plain HTTP Chromium UUIDv4 creation and editing, anonymous fallback, warning and saved name recovery')

    const peer = await browser.newPage()
    peer.setDefaultTimeout(12000)
    peer.on('pageerror', e => errors.push(e))
    await peer.route('**/api/p/plain/events', route => route.fulfill({ status: 401 }), { times: 1 })
    await peer.goto(publicOrigin + '/p/plain')
    await peer.locator('#status').getByText(/Reconnecting.*401/).waitFor()
    await peer.locator('#people').getByText('Ada').waitFor()
    await peer.locator('[data-tab=ai]').click()
    await peer.locator('#propose').click()
    await peer.locator('#message').getByText(/Prepare the context/).waitFor()
    // A missed heartbeat can occur before the stream notices the outage.
    const heartbeat = () => peer.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    const first = Promise.withResolvers(), second = Promise.withResolvers()
    let beats = 0
    await peer.route('**/api/p/plain/commands', async route => {
      if (++beats === 1) {
        await first.promise
        return route.fulfill({ status: 503 })
      }
      await second.promise
      return route.continue()
    })
    await heartbeat()
    await eventually(() => beats >= 1, 'first heartbeat')
    await heartbeat()
    await eventually(() => beats >= 2, 'overlapping heartbeat')
    // The second request is still in flight when the first one fails.
    first.resolve()
    const failed = peer.locator('#status').getByText(/Presence update failed.*503/)
    await failed.waitFor()
    assert.match(await peer.locator('#message').innerText(), /Prepare the context/)
    second.resolve()
    await failed.waitFor({ state: 'hidden' })
    await peer.unroute('**/api/p/plain/commands')
    await page.locator('#entry').getByText('Acquire lease').click()
    await peer.locator('#entry .tag').getByText('Ada').waitFor({ state: 'attached' })
    await stop('SIGTERM')
    for (const tab of [page, peer]) await tab.locator('#status').getByText(/Reconnecting/).waitFor()
    await start({ data: 'plain', runner: 'off', remote: false, publicOrigin })
    await page.locator('#user:enabled').filter({ hasText: 'Ada' }).waitFor()
    await peer.locator('#people').getByText('Ada').waitFor()
    await page.locator('#people').getByText(/Editor /).waitFor()
    assert.equal(await page.locator('#title').inputValue(), 'Edited anonymously')
    assert(await page.locator('#entry').getByText('Acquire lease').isEnabled())
    assert(await page.locator('#message').isHidden())
    assert.match(await peer.locator('#message').innerText(), /Prepare the context/)
    for (const tab of [page, peer]) assert.doesNotMatch(await tab.locator('#status').innerText(), /Reconnecting|401|503/)
    assert.deepEqual(errors, [])
    console.log('PASS two tabs recovered after server restart without stale transport errors or lost action messages')

    // Reopen with two unfinished forms. Resolving just one must not clear
    // the reminder for the other. The last save removes it from the tab.
    await page.evaluate(() => {
      sessionStorage.setItem('slidev:plain:entry:intro', JSON.stringify({ text: '# Local title' }))
      sessionStorage.setItem('slidev:plain:notes:cover', JSON.stringify({ notes: 'Local note' }))
    })
    await page.reload()
    const reminder = page.locator('#message').getByText(/This tab has retained input/)
    await reminder.waitFor()
    await page.locator('#entry').getByText('Acquire lease').click()
    await page.locator('#entry').getByText('Use accepted content').click()
    assert(await reminder.isVisible())
    await page.locator('#notes').getByText('Acquire lease').click()
    await page.locator('#notes').getByText('Use retained input').click()
    await page.locator('#notes').getByText('Save & finish').click()
    await page.locator('#notes').getByText('Available').waitFor()
    assert.equal(await page.locator('#notes textarea').inputValue(), 'Local note')
    assert(await page.locator('#recovery').isHidden())
    assert(await page.locator('#message').isHidden())
    await page.evaluate(() => sessionStorage.setItem('slidev:plain:entry:intro', JSON.stringify({ text: '# Local title' })))
    await page.reload()
    await reminder.waitFor()
    await page.locator('[data-tab=ai]').click()
    await page.locator('#propose').click()
    await page.locator('#message').getByText(/Prepare the context/).waitFor()
    await page.locator('[data-tab=edit]').click()
    await page.locator('#entry').getByText('Acquire lease').click()
    await page.locator('#entry').getByText('Use accepted content').click()
    assert(await page.locator('#recovery').isHidden())
    assert.match(await page.locator('#message').innerText(), /Prepare the context/)
    assert.deepEqual(errors, [])
    console.log('PASS recovery reminder stays until the last retained draft is resolved')
  } finally { await browser.close() }
  await stop('SIGTERM')
}

async function damagedRosters() {
  const path = tmp + '/publishing/users.json'
  const backup = path + '.corrupt'
  for (const [contents, fault] of [['["truncated"', 'invalid'], ['["a","A"]', 'invalid'], ['[""]', 'invalid'],
    ['[null]', 'existing backup'], ['["Private"]', 'denied']]) {
    await writeFile(path, contents)
    if (fault === 'existing backup') await writeFile(backup, 'previous')
    if (fault === 'denied') await chmod(path, 0)
    const stderr = []
    await start({ data: 'publishing', runner: 'off', stderr, dropReadOverride: fault === 'denied' })
    assert.deepEqual(await (await fetch(origin + '/healthz')).json(), { ok: true })
    assert.deepEqual(await (await api('users')).json(), { mode: 'adhoc', users: [] })
    const user = await (await api('sessions', null, {}, 201)).json()
    assert.match(user.owner, /^Editor /)
    assert((await (await api('p/show/snapshot', user)).json()).view.state.rev >= 2)
    assert.match(await (await fetch(origin + '/v/show/1')).text(), /slidev:version/)
    if (fault === 'invalid') {
      await api('sessions', null, { name: 'Lin' }, 201)
      assert.equal(await readFile(backup, 'utf8'), contents)
      assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), ['Lin'])
    } else {
      const error = await (await api('sessions', null, { name: 'Lin' }, 503)).json()
      assert.equal(error.code, 'roster')
      if (fault === 'denied') {
        assert.equal((await stat(path)).mode & 0o777, 0)
        await chmod(path, 0o600)
        await assert.rejects(stat(backup), { code: 'ENOENT' })
      } else assert.equal(await readFile(backup, 'utf8'), 'previous')
      assert.equal(await readFile(path, 'utf8'), contents)
    }
    await stop('SIGTERM')
    assert.match(stderr.join(''), fault === 'denied' ? /Cannot read .*users\.json.*Permission denied/ : /Invalid roster .*users\.json/)
    await rm(backup, { force: true })
  }
  console.log('PASS damaged and permission-denied rosters preserve files, health, anonymous deck access and published viewer')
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
    console.log('PASS Chromium canonical links, active lease acceptance, dirty compare and retained save')
    await page.locator('#add').click()
    await page.locator('#index').getByText('2 / 2').waitFor()
    const roster = Promise.withResolvers()
    await page.route('**/api/users', async route => { await roster.promise; await route.continue() })
    await Promise.all([
      page.waitForRequest('**/api/users'),
      page.goto(origin + '/p/lease?slide=2', { waitUntil: 'domcontentloaded' }),
    ])
    await page.locator('#index').getByText('2 / 2').waitFor()
    await page.locator('#user:enabled').waitFor()
    assert(await page.locator('#picker').isHidden())
    roster.resolve()
    assert.deepEqual(errors, [])
    console.log('PASS Chromium opens slide 2 without waiting for roster or user selection')

    await page.goto(origin + '/p/bucket-repair')
    await page.locator('#status').getByText('Remote · Synced · rev 1').waitFor()
    missingPrefix = '/mock/presentations/bucket-repair/'
    await page.locator('#title').fill('Edited during outage')
    await page.locator('#saveTitle').click()
    await page.locator('#status').getByText('Accepted rev 2').waitFor()
    await page.locator('#status').getByText(/S3 bucket is missing/).waitFor()
    missingPrefix = null
    await page.locator('#status').getByText('Remote · Synced · rev 2').waitFor()
    assert.doesNotMatch(await page.locator('#status').innerText(), /bucket is missing|private detail/)
    assert.equal(await page.locator('#title').inputValue(), 'Edited during outage')
    assert.deepEqual(errors, [])
    console.log('PASS local save with a missing bucket, visible outage and automatic replication after repair')
  } finally { await browser.close() }
}

async function slowPreview() {
  const runner = tmp + '/stubborn.mjs'
  await writeFile(runner, `
    import { appendFileSync } from 'node:fs'
    appendFileSync(process.env.SLIDEV_PREVIEW_CACHE + '/partial', 'temporary')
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
  const caches = async id => (await readdir(tmp + '/work/' + id + '/node_modules')).filter(name => name.startsWith('.live-vite-'))
  const initial = await Promise.all(decks.map(({ id }) => caches(id)))
  for (const names of initial) assert.equal(names.length, 1)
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
  for (const [i, { id }] of decks.entries()) {
    const active = await caches(id)
    assert.equal(active.length, 1)
    assert.notEqual(active[0], initial[i][0])
  }
  await stop('SIGTERM')
  for (const { id } of decks) assert.deepEqual(await caches(id), [])
  console.log('PASS unresponsive children, responsive health, cache cleanup after forced reap and reserved ports')
}

async function publications() {
  const builder = tmp + '/builder.mjs'
  await writeFile(builder, `
    if (process.argv[3].startsWith('/v/show/') && process.argv[3].includes('-r2-g')) process.exit(1)
    await import(${JSON.stringify(resolve('scripts/slidev-build.mjs'))})
  `)
  await start({ data: 'publishing', builder })
  const viewer = '/v/show/1'
  const get = (path, method = 'GET', headers = {}) => fetch(origin + path, { method, headers, redirect: 'manual' })
  const redirect = async () => {
    const res = await get(viewer)
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('location'), pinned + '1')
  }
  assert.equal((await get(viewer)).status, 404)
  const user = await (await api('sessions', null, {}, 201)).json()
  await api('decks', user, { op_id: 'start', id: 'show', title: 'Ready demo' }, 201)
  const stream = events(user, 'show')
  const initial = await until(stream, x => x.preview.preview_state === 'Ready')
  const { generation } = initial.view
  let pid, pinned
  const send = (body, code) => api('p/show/commands', user, body, code)
  const publish = { publish: { op_id: 'first', expected_rev: 1, expected_generation: generation } }
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  try {
    const editor = await browser.newPage()
    const backgrounds = []
    const recordBackground = request => {
      const url = new URL(request.url())
      if (url.pathname.endsWith('/none') || url.hostname === 'source.unsplash.com') backgrounds.push(url.href)
    }
    editor.on('request', recordBackground)
    await editor.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: value => { window.copied = value } } })
    })
    editor.setDefaultTimeout(20000)
    await editor.goto(origin + '/p/show')
    await editor.locator('#publish:enabled').waitFor()
    const frame = editor.frameLocator('#stage iframe')
    await frame.getByText('New presentation', { exact: true }).first().waitFor()
    const checkCover = async (target, selector = '.slidev-layout.cover') => {
      const layout = target.locator(selector).first()
      await layout.waitFor()
      assert.equal(await layout.evaluate(node => getComputedStyle(node).backgroundImage), 'none')
    }
    await checkCover(frame)
    await editor.locator('#status').getByText('Preview · Ready').waitFor()
    pid = await (await send(publish, 202)).json()
    assert.equal(pid.split('~')[0], 'pub-1-r1-g' + generation)
    assert.match(pid, /~\d+$/)
    pinned = '/v/show/r/' + pid + '/'
    await until(stream, x => x.view.publications.history[0]?.status === 'Building')
    await editor.locator('#build').getByText('Building…').waitFor()
    const t = performance.now()
    const target = { entry: { id: 'intro' } }
    const { token } = await (await send({ acquire: { target } })).json()
    const edit = { 'update-entry': { id: 'intro', body: { markdown: { text: '# Live revision two' } } } }
    await send({ submit: { generation, op_id: 'update', token, op: { edit: { guard: { version: { version: 1 } }, edit } } } })
    assert.equal((await get('/healthz')).status, 200)
    const ms = performance.now() - t
    assert(ms < 1000, 'health and live editing blocked for ' + ms)
    const changed = await until(stream, x => x.view.state.rev === 2)
    assert.equal(changed.view.publications.history[0].status, 'Building')
    assert.equal(await (await send(publish, 202)).json(), pid)
    await frame.getByText('Live revision two', { exact: true }).first().waitFor()
    console.log('PASS HTTP health, lease and edit during build in ' + Math.round(ms) + 'ms, real preview shows rev 2')
    const result = await until(stream, x => x.view.publications.history[0]?.status.Ready || x.view.publications.history[0]?.status.Failed)
    assert.equal(result.view.publications.ready_publication_id, pid, JSON.stringify(result.view.publications))
    await redirect()
    assert.equal((await get('/v/show')).headers.get('location'), pinned + '1')
    assert.equal((await get(pinned.slice(0, -1))).headers.get('location'), pinned)
    assert.equal((await get(pinned)).status, 200)
    assert.equal((await get(pinned + 'presenter/1')).status, 200)
    for (const suffix of ['0', 'foo', 'missing.js', 'assets/nothing.css', 'x.map', 'manifest.json'])
      assert.equal((await get(pinned + suffix)).status, 404, suffix)
    for (const suffix of ['%2fetc', 'assets//x']) assert([400, 404].includes((await get(pinned + suffix)).status))
    assert.equal((await get(viewer, 'POST')).status, 405)
    const html = await get(pinned + '1')
    assert.equal(html.headers.get('cache-control'), 'public, max-age=60')
    assert.match(await html.text(), /slidev:version/)
    const page = await browser.newPage()
    const assets = [], errors = []
    page.on('request', recordBackground)
    page.on('response', r => { if (/\.(css|js)$/.test(r.url())) assets.push(r) })
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(origin + viewer)
    await page.getByText('New presentation', { exact: true }).first().waitFor()
    assert.equal(page.url(), origin + pinned + '1')
    await checkCover(page)
    for (const type of ['.js', '.css']) assert(assets.some(r => r.url().endsWith(type)))
    for (const r of assets) {
      assert(r.url().startsWith(origin + pinned + 'assets/'), r.url())
      assert.equal(r.status(), 200)
      assert.equal(r.headers()['cache-control'], 'public, max-age=31536000, immutable')
      assert.equal(r.headers()['x-content-type-options'], 'nosniff')
    }
    for (const [label, target] of [['Share Ready Link', viewer], ['Pinned Link', pinned + '1']]) {
      await editor.getByText(label, { exact: true }).click()
      assert.equal(await editor.evaluate(() => window.copied), origin + target)
    }
    const attempts = []
    await editor.route('**/api/p/show/commands', async route => {
      const body = route.request().postDataJSON()
      if (!body.publish) return route.continue()
      attempts.push(body.publish)
      if (attempts.length === 1) {
        assert.equal((await route.fetch()).status(), 202)
        return route.abort()
      }
      return route.continue()
    })
    await editor.locator('#publish').click()
    const retry = editor.getByRole('button', { name: 'Retry Publish' })
    await retry.waitFor()
    const title = { 'set-deck': { title: 'After lost response', theme: 'default', default_layout: 'default' } }
    await send({ submit: { generation, op_id: 'advance', token: null, op: { edit: { guard: { revision: { rev: 2 } }, edit: title } } } })
    await editor.waitForFunction(() => document.getElementById('title').value === 'After lost response')
    await retry.click()
    await editor.getByRole('button', { name: 'Publish Ready' }).waitFor()
    assert.equal(attempts.length, 2)
    assert.deepEqual(attempts[0], attempts[1])
    assert.equal(attempts[1].expected_rev, 2)
    assert.equal((await (await api('p/show/snapshot', user)).json()).view.publications.history.length, 2)
    console.log('PASS Chromium publish retry reuses original operation and guards')
    await until(stream, x => x.view.publications.history[1]?.status.Failed)
    await editor.getByText('Slidev build failed', { exact: true }).waitFor()
    await redirect()
    await page.reload()
    await page.getByText('New presentation', { exact: true }).first().waitFor()
    assert.deepEqual(errors, [])
    console.log('PASS real static Slidev HTML, ' + assets.length + ' Chromium JS/CSS responses, failed rev 2 preserves ready rev 1')
    await stream.return()

    // Seriph supplies an external image when the prop is omitted. Wait for
    // its centered cover so the assertion can't race the old preview.
    await editor.goto(origin + '/p/seriph')
    await editor.locator('#publish:enabled').waitFor()
    await editor.locator('#theme').selectOption('seriph')
    await editor.getByText('Accepted rev 2', { exact: true }).waitFor()
    await checkCover(frame, '.slidev-layout.cover.text-center')
    await editor.locator('#status').getByText('Preview · Ready').waitFor()
    await editor.locator('#publish').click()
    await editor.getByText('Live · rev 2', { exact: true }).waitFor({ timeout: 60000 })
    await page.goto(origin + '/v/seriph/1')
    await checkCover(page, '.slidev-layout.cover.text-center')
    assert.deepEqual(backgrounds, [])
    assert.deepEqual(errors, [])
    console.log('PASS Default and Seriph covers load no background image in previews or published viewers')
  } finally { await browser.close() }
  await stop('SIGTERM')
  await start({ data: 'viewer', runner: 'off', proxy: true })
  assert.equal((await get(viewer)).status, 401)
  assert.equal((await get(pinned + '1')).status, 401)
  const privatePage = await get(pinned + '1', 'GET', { 'X-User': 'Ada' })
  assert.equal(privatePage.status, 200)
  assert.equal(privatePage.headers.get('cache-control'), 'private, no-store')
  await stop('SIGTERM')
  await start({ data: 'viewer', runner: 'off', proxy: true, publicViewers: true })
  const offset = calls.length
  await redirect()
  assert.equal((await get(pinned + '1', 'HEAD')).status, 200)
  assert.match(await (await get(pinned + '1')).text(), /slidev:version/)
  const png = [...objects.keys()].find(k => k.startsWith('/mock/presentations/show/builds/') && k.endsWith('.png'))
  const binary = await get(pinned + png.split('/' + pid + '/')[1])
  assert.deepEqual(Buffer.from(await binary.arrayBuffer()), objects.get(png).body)
  assert(calls.slice(offset).every(k => /^GET \/mock\/presentations\/show\/(ready\.json|builds\/)/.test(k)))
  assert.deepEqual(await readdir(tmp + '/viewer').catch(e => e.code === 'ENOENT' ? [] : Promise.reject(e)), [])
  const headers = { 'X-User': 'Ada' }
  const session = await (await api('sessions', null, {}, 201, headers)).json()
  const restored = await (await api('p/show/snapshot', session, null, 200, headers)).json()
  assert.equal(restored.view.publications.ready_publication_id, pid)
  assert(restored.view.publications.history[1].status.Failed)
  await stop('SIGTERM')
  console.log('PASS authenticated and public viewer policy, cold binary S3 assets, no actor DB or latest reads, snapshot restore')
}

async function eventually(read, what) {
  for (let i = 0; i < 250; i++) {
    const value = await read()
    if (value) return value
    await sleep(50)
  }
  throw Error('timeout waiting for ' + what)
}

async function publicationFaults() {
  const builder = tmp + '/stub.mjs', slow = tmp + '/slow.mjs'
  await writeFile(builder, `
    import { mkdir, readFile, writeFile } from 'node:fs/promises'
    const dir = process.argv[2]
    await mkdir(dir + '/dist')
    await writeFile(dir + '/dist/index.html', await readFile(dir + '/slides.md'))
    console.log('["index.html"]')
  `)
  await writeFile(slow, `
    import { writeFile } from 'node:fs/promises'
    await writeFile(${JSON.stringify(tmp + '/started')}, JSON.stringify([process.pid, process.argv[2]]))
    await new Promise(resolve => setTimeout(resolve, 4000))
    await import('./stub.mjs')
  `)
  let user
  async function boot(data, script = builder, remote = true) {
    await start({ data, runner: 'off', builder: script, remote })
    user = await (await api('sessions', null, {}, 201)).json()
  }
  const create = (id, title) => api('decks', user, { id, title, op_id: 'create' }, 201)
  const snapshot = async id => (await (await api('p/' + id + '/snapshot', user)).json()).view
  const send = (id, body, status) => api('p/' + id + '/commands', user, body, status)
  async function publish(id, op_id) {
    const { generation, state } = await snapshot(id)
    return (await send(id, { publish: { op_id, expected_rev: state.rev, expected_generation: generation } }, 202)).json()
  }
  const settled = (id, pid) => eventually(async () => {
    const view = await snapshot(id)
    const p = view.publications.history.find(x => x.pub_id === pid)
    assert(!p?.status.Failed, JSON.stringify(p))
    return view.publications.ready_publication_id === pid
  }, pid)
  const get = path => fetch(origin + '/v/' + path, { redirect: 'manual' })
  const pin = (id, pid) => id + '/r/' + pid + '/1'
  const redirect = async (id, pid) => assert.equal((await get(id)).headers.get('location'), '/v/' + pin(id, pid))
  const started = () => eventually(() => readFile(tmp + '/started', 'utf8').then(JSON.parse).catch(() => null), 'slow build')
  const absent = path => assert.rejects(stat(path), { code: 'ENOENT' })
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const id = signal.toLowerCase()
    await rm(tmp + '/started', { force: true })
    await boot(id, slow, false)
    await create(id, signal)
    const pid = await publish(id, 'resume')
    const [processId, scratch] = await started()
    if (signal === 'SIGTERM') {
      const t = performance.now()
      await stop(signal)
      const elapsed = performance.now() - t
      assert(elapsed < 1500, 'slow shutdown ' + elapsed)
      assert.throws(() => process.kill(processId, 0), { code: 'ESRCH' })
      await absent(scratch)
      console.log('PASS SIGTERM interrupted four-second build in ' + Math.round(elapsed) + 'ms')
    } else {
      const exited = once(child, 'exit')
      child.kill(signal)
      await exited
      child = null
      await eventually(async () => {
        try {
          process.kill(processId, 0)
          // A container init may defer collecting an already-dead orphan.
          return (await readFile('/proc/' + processId + '/stat', 'utf8')).includes(') Z ')
        } catch (e) { return ['ESRCH', 'ENOENT'].includes(e.code) }
      }, 'orphaned builder shutdown')
      await stat(scratch + '/slides.md')
    }
    await boot(id, builder, false)
    await absent(scratch)
    await settled(id, pid)
    await redirect(id, pid)
    await stop('SIGTERM')
    console.log('PASS ' + signal + ' scratch cleanup and SQLite recovery')
  }
  await boot('late')
  await create('late', 'Delayed')
  const a = await publish('late', 'a')
  await settled('late', a)
  stallReady = '/mock/presentations/late/ready.json'
  const b = await publish('late', 'b')
  await eventually(() => deliverReady, 'dropped conditional PUT')
  manifestFailure = '/mock/presentations/late/builds/' + b + '/manifest.json'
  await eventually(() => !manifestFailure, 'manifest retry after dropped PUT')
  assert((await snapshot('late')).publications.history[1].status.Promoting)
  await redirect('late', a)
  deliverReady()
  await redirect('late', b)
  assert.equal((await get(pin('late', b))).status, 200)
  await settled('late', b)
  await stop('SIGTERM')
  await boot('cold-late')
  await redirect('late', b)
  const offset = calls.length
  const pages = await Promise.all(Array.from({ length: 4 }, () => get(pin('late', b))))
  assert(pages.every(r => r.status === 200))
  assert.equal(calls.slice(offset).filter(k => k.endsWith('/manifest.json')).length, 1)
  for (const pid of [a, b]) assert.equal((await get(pin('late', pid))).status, 200)
  await stop('SIGTERM')
  console.log('PASS delayed ready PUT, dropped response, manifest 503, late delivery and cold committed pins')

  const replicated = (prefix, pid, phase = 'Ready') => eventually(() => {
    const latest = objects.get(prefix + 'latest')
    if (!latest) return
    const at = JSON.parse(latest.body)
    const book = JSON.parse(objects.get(prefix + at.generation + '/' + at.rev + '-' + at.checksum).body).state.publications
    const publication = book?.history.at(-1)
    if (publication?.pub_id !== pid) return
    if (publication.status === phase || publication.status[phase]) return book
  }, prefix + pid + ' snapshot at ' + phase)
  async function editTitle(id, title) {
    const { generation, state } = await snapshot(id)
    const edit = { 'set-deck': { title, theme: 'default', default_layout: 'default' } }
    await send(id, { submit: { generation, op_id: 'edit' + state.rev, token: null,
      op: { edit: { guard: { revision: { rev: state.rev } }, edit } } } })
  }
  async function deliverAfterCrash() {
    await eventually(() => deliverReady, 'dropped conditional PUT on lagging volume')
    const exited = once(child, 'exit')
    child.kill('SIGKILL')
    assert.deepEqual(await exited, [null, 'SIGKILL'])
    child = null
    deliverReady()
    deliverReady = null
    frozenLatest = null
  }
  {
    const id = 'lag', prefix = '/mock/presentations/lag/'
    const gate = tmp + '/gated.mjs'
    await writeFile(gate, `
      import { existsSync } from 'node:fs'
      import { setTimeout as sleep } from 'node:timers/promises'
      if (process.argv[3].includes('-r2-g'))
        while (!existsSync(${JSON.stringify(tmp + '/release')})) await sleep(20)
      await import('./stub.mjs')
    `)
    await boot(id, gate)
    await create(id, 'A')
    const first = await publish(id, 'a')
    await settled(id, first)
    await replicated(prefix, first)
    await editTitle(id, 'Second revision')
    const second = await publish(id, 'b')
    const saved = await replicated(prefix, second, 'Building')
    assert.equal(saved.history[1].status, 'Building')
    frozenLatest = prefix + 'latest'
    stallReady = prefix + 'ready.json'
    deliverReady = null
    await writeFile(tmp + '/release', '')
    await deliverAfterCrash()
    assert.equal((await replicated(prefix, second, 'Building')).history[1].status, 'Building')
    const root = prefix + 'builds/' + second + '/'
    assert(!objects.has(root + 'published.json'))
    await boot('cold-lag')
    await redirect(id, second)
    assert.equal((await get(pin(id, second))).status, 200)
    const offset = calls.length
    manifestFailure = root + 'manifest.json'
    assert.equal((await snapshot(id)).publications.history[1].status, 'Building')
    await eventually(() => !manifestFailure, 'cold worker manifest 503')
    await settled(id, second)
    assert((await snapshot(id)).publications.history[1].status.Ready)
    assert(!calls.slice(offset).includes('PUT ' + prefix + 'ready.json'))
    assert.equal(JSON.parse(objects.get(root + 'published.json').body).pub_id, second)
    await redirect(id, second)
    await editTitle(id, 'Third revision')
    const third = await publish(id, 'c')
    await settled(id, third)
    await redirect(id, third)
    await stop('SIGTERM')
    await boot('cold-after-third')
    await redirect(id, third)
    const page = await get(pin(id, second))
    assert.equal(page.status, 200)
    assert.match(await page.text(), /Second revision/)
    await stop('SIGTERM')
    console.log('PASS lagging Building snapshot, delayed PUT after SIGKILL, cold manifest 503, Ready and sealed pin after C')
  }
  {
    const id = 'pre-capture', prefix = '/mock/presentations/pre-capture/'
    await boot(id)
    await create(id, 'A')
    const first = await publish(id, 'a')
    await settled(id, first)
    await replicated(prefix, first)
    frozenLatest = prefix + 'latest'
    await editTitle(id, 'Only in B')
    stallReady = prefix + 'ready.json'
    const second = await publish(id, 'b')
    await deliverAfterCrash()
    const root = prefix + 'builds/' + second + '/'
    const previous = JSON.parse(objects.get(prefix + 'ready.json').body).current
    assert.equal(previous.pub_id, second)
    assert.equal(previous.pub_seq, 2)
    assert.deepEqual((await replicated(prefix, first)).history.map(p => p.pub_id), [first])
    await boot('cold-' + id)
    assert.deepEqual((await snapshot(id)).publications.history.map(p => p.pub_id), [first])
    await redirect(id, second)
    assert.equal((await get(pin(id, second))).status, 200)
    assert(!objects.has(root + 'published.json'))
    await editTitle(id, 'C')
    const offset = calls.length
    const third = await publish(id, 'c')
    await settled(id, third)
    await redirect(id, third)
    const book = await replicated(prefix, third)
    assert.deepEqual(book.history.map(p => p.pub_seq), [1, 3])
    const writes = calls.slice(offset)
    const manifest = writes.indexOf('GET ' + root + 'manifest.json')
    const seal = writes.indexOf('PUT ' + root + 'published.json')
    assert(manifest >= 0 && manifest < seal && seal < writes.indexOf('PUT ' + prefix + 'ready.json'))
    assert.deepEqual(JSON.parse(objects.get(root + 'published.json').body), previous)
    assert.equal((await get(pin(id, second))).status, 200)
    await stop('SIGTERM')
    await boot('after-' + id)
    assert.equal((await snapshot(id)).publications.ready_publication_id, third)
    const fourth = await publish(id, 'd')
    await settled(id, fourth)
    await redirect(id, fourth)
    const page = await get(pin(id, second))
    assert.equal(page.status, 200)
    assert.match(await page.text(), /Only in B/)
    await stop('SIGTERM')
    console.log('PASS snapshot before B capture, PUT after SIGKILL, first C gets sequence 3 and B stays pinned through D')
  }
  {
    const id = 'backup', prefix = '/mock/presentations/backup/'
    await boot(id)
    await create(id, 'Original')
    const first = await publish(id, 'a')
    await settled(id, first)
    await replicated(prefix, first)
    const { generation } = await snapshot(id)
    await stop('SIGTERM')
    for (const suffix of ['', '-artifacts'])
      await cp(tmp + '/' + id + suffix, tmp + '/restored' + suffix, { recursive: true })
    await boot(id)
    await editTitle(id, 'Discarded branch')
    const discarded = await publish(id, 'publish-two')
    await settled(id, discarded)
    await replicated(prefix, discarded)
    const previous = JSON.parse(objects.get(prefix + 'ready.json').body).current
    assert.equal(previous.pub_id, discarded)
    await stop('SIGTERM')
    await boot('restored')
    assert.equal((await snapshot(id)).generation, generation)
    await editTitle(id, 'Surviving branch')
    const seen = await eventually(async () => (await snapshot(id)).status.diverged, 'backup divergence')
    assert.equal(seen.generation, generation)
    assert.equal(seen.rev, 2)
    await send(id, { reconcile: { seen, expected_local_rev: 2, keep: 'local' } })
    await redirect(id, first)
    await stop('SIGTERM')
    await boot('restored')
    const next = await publish(id, 'publish-two')
    assert.notEqual(next, discarded)
    await settled(id, next)
    assert.equal(await publish(id, 'publish-two'), next)
    const view = await snapshot(id)
    assert(view.publications.ready_pub_seq > previous.pub_seq)
    assert.equal(view.publications.history.at(-1).source_rev, 2)
    assert(view.publications.history.at(-1).status.Ready)
    await redirect(id, next)
    assert.equal((await replicated(prefix, next)).ready_publication_id, next)
    await stop('SIGTERM')
    await boot('backup-cold-viewer')
    assert.equal((await snapshot(id)).publications.ready_publication_id, next)
    assert.equal(await publish(id, 'publish-two'), next)
    const page = await get(pin(id, next))
    assert.equal(page.status, 200)
    const text = await page.text()
    assert.match(text, /Surviving branch/)
    assert.doesNotMatch(text, /Discarded branch/)
    assert.match(await (await get(pin(id, discarded))).text(), /Discarded branch/)
    await stop('SIGTERM')
    console.log('PASS same-generation SQLite and artifact backup, divergent revision 2, Keep.Local and distinct surviving pin')
  }

  for (const keep of ['remote', 'local', 'slow']) {
    const id = 'fork-' + keep, prefix = '/mock/presentations/' + id + '/'
    const latest = prefix + 'latest', ready = prefix + 'ready.json'
    await boot(id + '-foreign')
    await create(id, 'Foreign')
    const foreign = await publish(id, 'same')
    await settled(id, foreign)
    await stop('SIGTERM')
    const foreignLatest = objects.get(latest), foreignReady = objects.get(ready)
    objects.delete(latest)
    objects.delete(ready)
    await rm(tmp + '/started', { force: true })
    await boot(id, keep === 'slow' ? slow : builder)
    await create(id, 'Ours')
    const ours = await publish(id, 'same')
    assert.notEqual(ours, foreign)
    if (keep === 'slow') await started()
    else {
      await settled(id, ours)
      await stop('SIGTERM')
      await boot(id)
    }
    const before = await snapshot(id)
    // No ready conflict can mask a missing actor fence on the slow path.
    if (keep !== 'slow') objects.set(ready, foreignReady)
    if (keep === 'local') {
      const failedId = await publish(id, 'conflict')
      await eventually(async () => (await snapshot(id)).publications.history.at(-1).status.Failed, 'ready conflict')
      assert(objects.has(prefix + 'builds/' + failedId + '/manifest.json'))
      assert.equal((await get(pin(id, failedId))).status, 404)
      await stop('SIGTERM')
      await boot('cold-failed')
      assert.equal((await get(pin(id, failedId))).status, 404)
      await stop('SIGTERM')
      await boot(id)
      // The winning local bundle must also survive a missing remote copy.
      for (const key of objects.keys()) if (key.startsWith(prefix + 'builds/' + ours + '/')) objects.delete(key)
    }
    objects.set(latest, foreignLatest)
    const edit = { 'set-deck': { title: 'Edited here', theme: 'default', default_layout: 'default' } }
    await send(id, { submit: { generation: before.generation, op_id: 'change', token: null,
      op: { edit: { guard: { revision: { rev: 1 } }, edit } } } })
    const seen = await eventually(async () => (await snapshot(id)).status.diverged, 'divergence')
    if (keep === 'slow') {
      await eventually(() => objects.has(prefix + 'builds/' + ours + '/manifest.json'), 'staged slow build')
      assert.equal((await get(id)).status, 404)
      assert.equal((await snapshot(id)).publications.history[0].status, 'Building')
      assert.equal((await get(pin(id, ours))).status, 404)
    }
    await send(id, { reconcile: { seen, expected_local_rev: 2, keep: keep === 'local' ? 'local' : 'remote' } })
    const chosen = keep === 'local' ? ours : foreign
    const view = await snapshot(id)
    assert.equal(view.publications.ready_publication_id, chosen)
    assert.equal(view.state.document.deck.title, keep === 'local' ? 'Edited here' : 'Foreign')
    assert.equal(JSON.parse(await readFile(tmp + '/' + id + '-artifacts/' + id + '/ready.json')).current.pub_id, chosen)
    await redirect(id, chosen)
    assert.match(await (await get(pin(id, foreign))).text(), /Foreign/)
    if (keep !== 'slow') assert.match(await (await get(pin(id, ours))).text(), /Ours/)
    else assert.equal((await get(pin(id, ours))).status, 404)
    const next = await publish(id, 'after')
    await settled(id, next)
    await redirect(id, next)
    assert.equal((await get(pin(id, chosen))).status, 200)
    await stop('SIGTERM')
    await boot('cold-' + id)
    await redirect(id, next)
    assert.equal((await get(pin(id, chosen))).status, 200)
    assert.equal((await snapshot(id)).publications.ready_publication_id, next)
    await stop('SIGTERM')
    console.log('PASS competing generations, pinned visibility, ' + keep + ' reconciliation and subsequent publication')
  }
}
