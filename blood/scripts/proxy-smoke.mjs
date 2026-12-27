// Run from the repository root or a staged Railpack runtime directory on Linux.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { request } from 'node:http'
import { chromium } from 'playwright-core'

const tmp = await mkdtemp((process.env.TMPDIR || '/var/tmp') + '/proxy-smoke-')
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

async function exercise(stall) {
  const child = spawn('sh', ['blood/scripts/start.sh'], {
    env: stall ? { ...env, SUPERVISOR_SHUTDOWN_MS: '300' } : env, stdio: 'inherit', detached: true,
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
    assert.equal((await fetch(origin + '/')).status, 401)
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
    const decks = stall ? [['stall', 39732]] : [['one', 39732], ['two', 39733]]
    for (const [id, port] of decks) {
      const page = await browser.newPage({ extraHTTPHeaders: headers })
      const messages = []
      page.on('websocket', ws => {
        const url = new URL(ws.url())
        if (url.host === listen && url.pathname === '/' + port + '/')
          ws.on('framereceived', ({ payload }) => messages.push(JSON.parse(payload).type))
      })
      await page.goto(origin + '/p/' + id, { waitUntil: 'domcontentloaded' })
      const frame = page.frameLocator('#stage iframe')
      await frame.getByText('New presentation', { exact: true }).first().waitFor()
      const base = 'http://' + listen + '/' + port + '/'
      assert.equal(await page.locator('#stage iframe').getAttribute('src'), base + '1')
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
    console.log('PASS published through the container entrypoint')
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
  const invalid = spawnSync('sh', ['blood/scripts/start.sh'], {
    env: { ...env, PREVIEW_URL_TEMPLATE: 'https://preview.example/{slide}' },
    encoding: 'utf8', timeout: 5000,
  })
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /PREVIEW_URL_TEMPLATE/)
  console.log('PASS refused invalid template before launch')
  await exercise(false)
  console.log('PASS SIGTERM reaped both services and released all four ports')
  await exercise(true)
  console.log('PASS sibling failure escalated and cleared stopped Blood and preview groups')
} finally {
  await rm(tmp, { recursive: true, force: true })
}
