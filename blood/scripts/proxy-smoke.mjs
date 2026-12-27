// Run from the repository root or a staged Railpack runtime directory on Linux.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { request } from 'node:http'
import { chromium } from 'playwright-core'

const tmp = await mkdtemp((process.env.TMPDIR || '/var/tmp') + '/proxy-smoke-')
const checkIdle = process.argv.includes('--idle')
const origin = 'http://127.0.0.1:39730'
const listen = '127.0.0.1:39731'
const headers = { 'X-User': 'tester' }
const env = {
  PATH: process.env.PATH, TMPDIR: tmp, NODE_ENV: 'production',
  DATA_DIR: tmp + '/authority', ARTIFACTS_DIR: tmp + '/artifacts',
  PORT: '39730', PUBLIC_ORIGIN: origin, TRUST_PROXY_HEADER: 'X-User',
  PREVIEW_PORT_START: '39732', PREVIEW_PORT_END: '39733',
  PREVIEW_PROXY_LISTEN: listen, PREVIEW_BASE_PREFIX_PORT: '1',
  PREVIEW_URL_TEMPLATE: 'http://' + listen + '/{port}/{slide}',
}
function descendants(pid) {
  const table = execFileSync('ps', ['-eo', 'pid=,ppid=,comm='], { encoding: 'utf8' })
  const rows = table.trim().split('\n').map(line => {
    const [pid, parent, name] = line.trim().split(/\s+/)
    return { pid: Number(pid), parent: Number(parent), name }
  })
  const tree = [{ pid }]
  for (const row of tree) tree.push(...rows.filter(child => child.parent === row.pid))
  return tree
}

function alive(pid) {
  try { process.kill(pid, 0); return true } catch (error) {
    if (error.code !== 'ESRCH') throw error
    return false
  }
}

function killTree(tree) {
  for (const { pid } of tree) if (alive(pid)) process.kill(pid, 'SIGKILL')
}

async function checkOrigin() {
  for (const fields of [
    { host: 'localhost:39730', origin: 'http://localhost:39730' },
    { host: 'other.example', origin }, { origin: 'https://other.example' }, {}, { origin: [origin, origin] },
  ]) {
    const req = request(origin + '/api/sessions', { method: 'POST', headers: fields })
    const response = once(req, 'response')
    req.end()
    const [res] = await response
    res.resume()
    assert.equal(res.statusCode, 403)
  }
}

function checkClient(page, errors) {
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.host === listen && !['GET', 'HEAD'].includes(request.method()))
      errors.push(request.method() + ' ' + url.pathname)
  })
  page.on('console', message => {
    if (message.type() === 'error' && message.text().includes('FloatingVue')) errors.push(message.text())
  })
  page.on('pageerror', error => errors.push(error.message))
}

async function namedEditors(browser) {
  const context = await browser.newContext()
  const errors = []
  const open = async (blankFirst = false) => {
    const page = await context.newPage()
    checkClient(page, errors)
    // Drop only the editor stream. The bearer, server and second editor stay live.
    await page.addInitScript(() => {
      if (window !== top) return
      const request = window.fetch
      window.fetch = (url, options) => {
        if (typeof url === 'string' && url.endsWith('/events')) {
          const connection = new AbortController()
          window.interruptEvents = () => connection.abort()
          options = { ...options, signal: AbortSignal.any([connection.signal, options.signal]) }
        }
        return request(url, options)
      }
    })
    const messages = []
    page.on('websocket', ws => {
      if (ws.url().startsWith('ws://' + listen + '/39732/shared/'))
        ws.on('framereceived', ({ payload }) => messages.push(JSON.parse(payload).type))
    })
    if (blankFirst) {
      // An iframe load event also fires for an error document.
      await page.route('http://' + listen + '/39732/shared/1', route =>
        route.fulfill({ contentType: 'text/html', body: '<p>Preview unavailable</p>' }), { times: 1 })
    }
    await page.goto(origin + '/p/shared?slide=2', { waitUntil: 'domcontentloaded' })
    const frame = page.frameLocator('#stage iframe')
    if (blankFirst) {
      await frame.getByText('Preview unavailable').waitFor()
      assert.match(await page.locator('#status').innerText(), /Preview · Loading slide/)
      assert(await page.locator('#open').isVisible())
      await page.getByRole('button', { name: 'Retry preview' }).click({ timeout: 30000 })
    }
    await frame.getByText('New presentation', { exact: true }).first().waitFor()
    await page.locator('#status').getByText('Preview · Ready').waitFor()
    assert(await page.locator('#placeholder').isHidden())
    assert(await page.getByRole('button', { name: 'Retry preview' }).isHidden())
    assert(messages.includes('connected'))
    return { page, frame, messages }
  }
  async function join(page, name) {
    await page.locator('#newUser').fill(name)
    await page.getByText('Join as user').click()
    await page.locator('#user:enabled').filter({ hasText: name }).waitFor({ timeout: 5000 })
  }
  const first = await open(true)
  const a = first.page
  assert.match(await a.locator('#user').textContent(), /Editor [a-f0-9]{5}/)
  await a.locator('#user').click()
  await join(a, 'Fabian')
  await a.locator('#entry').getByText('Acquire lease').click()
  await a.getByText('Saved · v1').waitFor()
  await a.locator('[data-tab=ai]').click()
  await a.locator('#prepare').click()
  await a.locator('#propose').click()
  await a.locator('#pending article').filter({ hasText: 'Fabian · rev' }).waitFor()
  await a.locator('[data-tab=edit]').click()

  const second = await open()
  const b = second.page
  assert.match(await b.locator('#user').textContent(), /Fabian/)
  await b.locator('#user').click()
  await b.locator('#users [aria-current]').filter({ hasText: 'Fabian' }).waitFor()
  await join(b, 'Alex')
  await a.locator('#people').getByText('Alex').waitFor()
  await b.locator('#people').getByText('Fabian').waitFor()
  await b.locator('#entry .tag').filter({ hasText: 'Fabian' }).waitFor()
  assert.match(await a.locator('#user').textContent(), /Fabian/)
  assert.deepEqual(await a.evaluate(() => ({ ...localStorage })), { 'slidev:displayName': 'Alex' })
  await b.locator('[data-tab=ai]').click()
  await b.locator('#pending article').filter({ hasText: 'Fabian · rev' }).waitFor()
  await b.locator('[data-tab=edit]').click()
  for (const tab of [first, second]) tab.messages.length = 0
  await a.locator('#entry textarea').fill('# Shared revision')
  for (const { frame, messages } of [first, second]) {
    await frame.getByText('Shared revision', { exact: true }).first().waitFor()
    assert(messages.includes('update') || messages.includes('custom'))
  }
  console.log('PASS Fabian and Alex in two tabs, shared roster, presence, lease, AI author and proxied HMR')

  await a.locator('#title').fill('Pending title')
  await a.locator('#user').click()
  await a.locator('#users').getByText('Alex').click()
  await a.locator('#pickerError').getByText(/Save or resolve/).waitFor()
  await a.locator('#closePicker').click()
  assert.equal(await a.locator('#title').inputValue(), 'Pending title')
  await a.locator('#saveTitle').click()
  await a.locator('#saveTitle').waitFor({ state: 'hidden' })
  await a.locator('#user').click()
  await a.locator('#users').getByText('Alex').click()
  await a.locator('#user:enabled').filter({ hasText: 'Alex' }).waitFor()
  await b.locator('#entry').getByText('Available').waitFor()
  await b.locator('#people').getByText('Fabian').waitFor({ state: 'hidden', timeout: 3000 })
  assert.deepEqual(errors, [])
  console.log('PASS dirty title preserved and clean switch released lease and removed old presence')

  // Both tabs now have the same display name, but different capabilities.
  await b.locator('#notes').getByText('Acquire lease').click()
  await b.locator('#notes textarea:not([readonly])').waitFor()
  await a.locator('#entry').getByText('Acquire lease').click()
  await a.locator('#entry textarea:not([readonly])').waitFor()
  await a.evaluate(() => {
    const field = document.querySelector('#entry textarea')
    field.value = '# Interrupted draft'
    field.dispatchEvent(new Event('input'))
    window.interruptEvents()
  })
  await a.locator('#status').getByText('Reconnecting…').waitFor()
  await a.locator('#entry').getByText('Acquire lease').click({ timeout: 6000 })
  await a.locator('#entry pre').filter({ hasText: 'Interrupted draft' }).waitFor()
  assert.equal(await a.locator('#entry textarea').inputValue(), '# Shared revision')
  await a.getByText('Use accepted content').click()
  await b.locator('#entry .tag').getByText('Alex').waitFor()
  let renewalStatus
  const dropRenewal = async route => {
    if (!route.request().postDataJSON()?.renew) return route.continue()
    // The server extended the lease but the client never received the response.
    const response = await route.fetch()
    renewalStatus = response.status()
    await route.abort()
  }
  await a.route('**/commands', dropRenewal)
  await b.locator('#entry').getByText('Available').waitFor({ timeout: 8000 })
  await a.unroute('**/commands', dropRenewal)
  assert.equal(renewalStatus, 200)
  await a.locator('#entry').getByText('Acquire lease').click()
  await a.locator('#entry textarea:not([readonly])').waitFor()
  await a.reload({ waitUntil: 'domcontentloaded' })
  await a.locator('#user:enabled').waitFor()
  await b.locator('#entry').getByText('Available').waitFor({ timeout: 3000 })
  await a.locator('#people').getByText('Alex').waitFor()
  await b.locator('#people').getByText('Alex').waitFor()
  for (const page of [a, b]) assert.equal(await page.locator('#people .tag').count(), 2)
  await a.locator('#add').click()
  await a.locator('#index').getByText('2 / 2').waitFor()
  await b.locator('#index').getByText('1 / 2').waitFor()
  await a.locator('#create').click()
  await a.locator('#library .active').getByText('New heading').waitFor()
  await a.getByText('Reuse in default').click()
  await first.frame.getByText('New heading', { exact: true }).first().waitFor()
  await second.frame.getByText('Shared revision', { exact: true }).first().waitFor()
  for (const page of [a, b]) await page.locator('#status').getByText('Preview · Ready').waitFor()
  assert(await b.locator('#notes textarea').isEditable())
  assert.deepEqual(errors, [])
  console.log('PASS two collaborators follow different slides while editing the same deck')

  // Slidev preloads hidden neighbours. Their layouts must not make a broken
  // slide look ready, even if a full frame reload had previously succeeded.
  await a.locator('#previous').click()
  await first.frame.getByText('Shared revision', { exact: true }).first().waitFor()
  await a.locator('#status').getByText('Preview · Ready').waitFor()
  // The previous frame can still request slide 2 as a hidden neighbour.
  // Keep the failure active until the selected slide shows the error.
  const moduleUrl = '**/@slidev/slides/2/md*'
  await a.route(moduleUrl, route => route.fulfill({ status: 500 }))
  await a.locator('#next').click()
  await first.frame.getByText(/An error occurred on this slide/).waitFor()
  await a.unroute(moduleUrl)
  await first.frame.locator('[data-slidev-no="1"] .slidev-layout').waitFor({ state: 'attached' })
  assert.match(await a.locator('#status').innerText(), /Preview · Loading slide/)
  const reloadAtFirst = async () => {
    await a.locator('#stage iframe').evaluate(frame => {
      delete frame.dataset.loaded
      frame.addEventListener('load', () => { frame.dataset.loaded = 'yes' }, { once: true })
    })
    await first.frame.locator('body').evaluate(() => {
      history.replaceState(history.state, '', '1')
      location.reload()
    })
    await a.locator('#stage iframe[data-loaded]').waitFor()
    await first.frame.getByText('Shared revision', { exact: true }).first().waitFor()
    await first.frame.locator('[data-slidev-no="2"] .slidev-layout').waitFor({ state: 'attached' })
  }
  // Slidev can rewrite a missing slide's URL to a fallback before Vite
  // reloads. That fallback must not confirm a slide that never rendered.
  await reloadAtFirst()
  assert.match(await a.locator('#status').innerText(), /Preview · Loading slide/)
  const reload = () => a.locator('#stage iframe').evaluate(frame => { frame.src = frame.src })
  await reload()
  await first.frame.getByText('New heading', { exact: true }).first().waitFor()
  await a.locator('#status').getByText('Preview · Ready').waitFor()
  // After slide 2 rendered, a viewer can navigate inside the frame and reload.
  await reloadAtFirst()
  await a.locator('#status').getByText('Preview · Ready').waitFor({ timeout: 5000 })
  await a.route('http://' + listen + '/39732/shared/2', route =>
    route.fulfill({ contentType: 'text/html', body: '<p>Reload failed</p>' }), { times: 1 })
  await reload()
  await first.frame.getByText('Reload failed').waitFor()
  await a.locator('#status').getByText(/Preview · Loading slide/).waitFor({ timeout: 5000 })
  assert.deepEqual(errors, [])
  console.log('PASS a hidden neighbour and a failed reload cannot signal preview readiness')
  await a.close()
  await b.locator('#people').getByText('Alex').waitFor({ state: 'hidden', timeout: 3000 })
  assert(await b.locator('#notes textarea').isEditable())
  await b.locator('#notes textarea').fill('Still my lease')
  await b.locator('#notes').getByText('Save & finish').click()
  await b.locator('#notes').getByText('Available').waitFor()
  assert.equal(await b.locator('#notes textarea').inputValue(), 'Still my lease')
  assert.deepEqual(errors, [])
  await context.close()
  console.log('PASS reconnect retained input, reload and close cleared only the departed session')
}

async function handoff(browser, original, second) {
  const standby = await browser.newPage({ extraHTTPHeaders: headers })
  await standby.goto(origin + '/p/standby', { waitUntil: 'domcontentloaded' })
  await standby.locator('#placeholder').getByText(/Waiting for a preview slot/).waitFor()
  await standby.locator('#entry').getByText('Acquire lease').click()
  await standby.locator('#entry textarea:not([readonly])').fill('# Edited while waiting')
  await standby.locator('#entry').getByText('Save & finish').click()
  await standby.locator('#status').getByText('Accepted rev 2').waitFor()
  console.log('PASS full preview pool reports waiting and still accepts edits')
  if (!checkIdle) return standby.close()

  const modules = tmp + '/work/one/node_modules'
  const caches = async () => (await readdir(modules)).filter(name => name.startsWith('.live-vite-'))
  assert.equal((await caches()).length, 1)
  await mkdir(modules + '/.vite', { recursive: true })
  await writeFile(modules + '/.vite/keep', 'untouched')
  const old = await original.locator('#open').getAttribute('href')
  const ready = await original.getByText('Open Ready ↗').getAttribute('href')
  await original.close()
  await standby.frameLocator('#stage iframe').getByText('Edited while waiting', { exact: true })
    .first().waitFor({ timeout: 175000 })
  assert.equal(await standby.locator('#open').getAttribute('href'), old.replace('/one/', '/standby/'))
  assert.equal((await fetch(old, { headers })).status, 404)
  assert.deepEqual(await caches(), [])
  assert.equal(await readFile(modules + '/.vite/keep', 'utf8'), 'untouched')
  assert.equal((await fetch(new URL(ready, origin), { headers })).status, 200)
  await second.frame.getByText('New presentation', { exact: true }).first().waitFor()
  console.log('PASS idle port reassignment, old URL rejection, private cache cleanup and independent ready viewer')
}

async function exercise(stall, adhoc = false) {
  const settings = { ...env }
  if (checkIdle && !stall && !adhoc) settings.WORKSPACE_DIR = tmp + '/work'
  if (stall) settings.SUPERVISOR_SHUTDOWN_MS = '300'
  if (adhoc) {
    delete settings.TRUST_PROXY_HEADER
    settings.ADHOC_USERS = '1'
    settings.LISTEN = '0.0.0.0:39730'
    settings.PREVIEW_PROXY_LISTEN = '0.0.0.0:39731'
  }
  const child = spawn('sh', ['blood/scripts/start.sh'], {
    env: settings, stdio: 'inherit', detached: true,
  })
  const exit = once(child, 'exit')
  let browser, tree, started
  try {
    for (let i = 0; i < 100; i++) {
      assert.equal(child.exitCode, null)
      const ready = await fetch(origin + '/healthz').then(r => r.ok).catch(() => false)
      if (ready && await fetch('http://' + listen + '/').then(() => true).catch(() => false)) break
      await sleep(50)
    }
    if (adhoc) {
      await checkOrigin()
      browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      await namedEditors(browser)
      return
    }
    assert.equal((await fetch(origin + '/')).status, 401)
    // The volume contains the ad-hoc roster from the previous run.
    assert.deepEqual(await (await fetch(origin + '/api/users', { headers })).json(), { mode: 'proxy', user: 'tester' })
    assert.equal((await fetch('http://' + listen + '/39732/1')).status, 401)
    for (const address of [origin + '/', 'http://' + listen + '/39732/1'])
      assert.equal((await fetch(address, { headers: { 'X-User': 'alice, bob' } })).status, 401)
    const upgrade = request('http://' + listen + '/39732/', { headers: {
      ...headers, origin, connection: 'Upgrade', upgrade: 'websocket',
    }, signal: AbortSignal.timeout(2000) })
    const response = once(upgrade, 'response')
    upgrade.end()
    const [rejected] = await response
    rejected.resume()
    assert.equal(rejected.statusCode, 403)
    console.log('PASS rejected combined identities and editor-origin WebSocket upgrade')
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
    const pages = []
    const clientErrors = []
    const decks = stall ? [['stall', 39732]] : [['one', 39732], ['two', 39733]]
    for (const [id, port] of decks) {
      const page = await browser.newPage({ extraHTTPHeaders: headers })
      checkClient(page, clientErrors)
      const messages = []
      page.on('websocket', ws => {
        const url = new URL(ws.url())
        if (url.host === listen && url.pathname === '/' + port + '/' + id + '/')
          ws.on('framereceived', ({ payload }) => messages.push(JSON.parse(payload).type))
      })
      await page.goto(origin + '/p/' + id, { waitUntil: 'domcontentloaded' })
      const frame = page.frameLocator('#stage iframe')
      await frame.getByText('New presentation', { exact: true }).first().waitFor()
      assert.equal(await page.locator('#identity').textContent(), 'User: tester')
      assert(await page.locator('#user').isHidden())
      const prefix = 'http://' + listen + '/' + port + '/'
      const base = prefix + id + '/'
      assert.equal(await page.locator('#stage iframe').getAttribute('src'), base + '1')
      for (const stale of ['1', 'shared/1', 'shared/@vite/client']) {
        const response = await fetch(prefix + stale, { headers })
        assert.equal(response.status, 404, stale)
        assert.equal(response.headers.get('cache-control'), 'no-store')
      }
      assert.equal((await fetch(base + '__mcp', { headers })).status, 403)
      assert(messages.includes('connected'), 'missing Vite WebSocket connection')
      pages.push({ page, frame, messages })
    }
    if (stall) {
      tree = descendants(child.pid)
      const blood = tree.find(row => row.parent === child.pid && row.name === 'live')
      const proxy = tree.find(row => row.parent === child.pid && row.name.startsWith('node'))
      assert(blood && proxy, 'expected Blood and proxy services')
      const runner = tree.find(row => row.parent === blood.pid && row.name.startsWith('node'))
      assert(runner, 'expected a live preview descendant')
      process.kill(runner.pid, 'SIGSTOP')
      process.kill(blood.pid, 'SIGSTOP')
      started = Date.now()
      process.kill(proxy.pid, 'SIGKILL')
      return
    }
    const [{ page, frame, messages }, second] = pages
    await page.locator('#entry').getByText('Acquire lease').click()
    await page.getByText('Saved · v1').waitFor()
    messages.length = 0
    await page.locator('#entry textarea').fill('# Proxied revision')
    await frame.getByText('Proxied revision', { exact: true }).first().waitFor()
    assert(messages.includes('update') || messages.includes('custom'))
    await second.frame.getByText('New presentation', { exact: true }).first().waitFor()
    console.log('PASS two authenticated Slidev previews and isolated WebSocket HMR')
    await page.locator('#publish:enabled').click()
    await page.getByText('Open Ready ↗').waitFor({ timeout: 125000 })
    const viewer = await browser.newPage({ extraHTTPHeaders: headers })
    checkClient(viewer, clientErrors)
    await viewer.goto(new URL(await page.getByText('Open Ready ↗').getAttribute('href'), origin).href)
    await viewer.getByText('Proxied revision', { exact: true }).first().waitFor()
    await viewer.close()
    assert.deepEqual(clientErrors, [])
    console.log('PASS published viewer, read-only browser traffic and Slidev client startup')
    await handoff(browser, page, second)
    tree = descendants(child.pid)
    assert(tree.length >= 5)
  } finally {
    tree ??= descendants(child.pid)
    if (!started) child.kill('SIGTERM')
    const timer = setTimeout(() => killTree(tree), stall ? 5000 : 20000)
    const result = await exit
    const elapsed = Date.now() - started
    clearTimeout(timer)
    await browser?.close()
    try {
      if (started) {
        assert.deepEqual(result, [1, null])
        assert(elapsed >= 300 && elapsed < 4000, 'unexpected shutdown time ' + elapsed)
      } else if (!stall) assert.deepEqual(result, [0, null])
      for (let i = 0; i < 100 && tree.some(row => alive(row.pid)); i++) await sleep(20)
      for (const { pid } of tree) assert(!alive(pid), 'surviving process ' + pid)
      for (let port = 39730; port <= 39733; port++)
        await assert.rejects(fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(1000) }),
          e => e.cause?.code === 'ECONNREFUSED')
    } finally { killTree(tree) }
  }
}

try {
  const conflict = spawnSync('sh', ['blood/scripts/start.sh'], {
    env: { ...env, ADHOC_USERS: '1' }, encoding: 'utf8', timeout: 5000,
  })
  assert.equal(conflict.status, 2)
  assert.match(conflict.stderr, /mutually exclusive/)
  const invalid = spawnSync('sh', ['blood/scripts/start.sh'], {
    env: { ...env, PREVIEW_URL_TEMPLATE: 'https://preview.example/{slide}' },
    encoding: 'utf8', timeout: 5000,
  })
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /PREVIEW_URL_TEMPLATE/)
  console.log('PASS refused invalid template before launch')
  await exercise(false, true)
  await exercise(false)
  console.log('PASS SIGTERM reaped both services and released all four ports')
  await exercise(true)
  console.log('PASS sibling failure escalated and cleared stopped Blood and preview groups')
} finally {
  await rm(tmp, { recursive: true, force: true })
}
