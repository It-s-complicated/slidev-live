import { mkdtempSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { prepare, modules, scope } from './slidev-workspace.mjs'
import { basename, dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { readOnlySourcePreview, restrictPreview } from '../../apps/source-poc/preview-policy.mjs'

// Reserve stdout for lifecycle messages even when Slidev/Vite log during import.
const send = process.stdout.write.bind(process.stdout)
process.stdout.write = process.stderr.write.bind(process.stderr)
const report = type => send(JSON.stringify({ type }) + '\n')
const entry = resolve(process.argv[2]), root = dirname(entry), port = Number(process.argv[3])
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port')
const base = process.env.PREVIEW_BASE_PREFIX_PORT === '1' ? `/${port}/${basename(root)}/` : '/'
const { allow, deny, isolation } = scope(root)
// The source policy runs before Vite strips the base from incoming URLs.
const basePolicy = {
  name: 'live:prefixed-preview',
  enforce: 'pre',
  configureServer(vite) {
    vite.middlewares.use((req, res, next) => {
      // Vite can serve a fallback page for a different base. An expired
      // preview link must never render the next deck assigned this port.
      if (!req.url.startsWith(base)) return res.writeHead(404, { 'Cache-Control': 'no-store' }).end()
      if (req.url.startsWith(base + '__mcp')) return res.writeHead(403).end()
      next()
    })
  },
}
let server, stopping = false, pending = Promise.resolve()

function start() {
  pending = pending.then(async () => {
    if (stopping) return
    report('starting')
    await server?.close()
    server = undefined
    const { createServer, resolveOptions } = await import(resolve(modules, '@slidev/cli/dist/index.mjs'))
    const load = async () => ({ ...restrictPreview(await resolveOptions({ entry, base }, 'dev')), userWorkspaceRoot: root })
    const source = await readFile(entry, 'utf8')
    const options = await load()
    server = await createServer(options, {
      base, cacheDir,
      server: {
        host: '127.0.0.1', port, strictPort: true, cors: false,
        fs: { strict: true, allow: [...allow], deny },
      },
      plugins: [readOnlySourcePreview(), base !== '/' && basePolicy, isolation],
    }, {
      async loadData() {
        const next = await load()
        if (['config', 'features'].some(k => JSON.stringify(next.data[k]) !== JSON.stringify(options.data[k]))) {
          setTimeout(start, 0)
          return false
        }
        return next.data
      },
    })
    const fs = server.config.server.fs
    if (!fs.strict || fs.allow.length !== allow.length || !fs.allow.every(path => allow.includes(path)))
      throw Error('Unexpected Vite filesystem scope')
    await server.listen()
    if (await readFile(entry, 'utf8') !== source) server.watcher.emit('change', entry)
    report('ready')
  }).catch(async error => {
    await server?.close().catch(() => {})
    server = undefined
    const conflict = error.code === 'EADDRINUSE' || error.message === `Port ${port} is already in use`
    report(conflict ? 'port_in_use' : 'error')
    console.error('Slidev startup failed', error.message)
  })
}

async function stop() {
  if (stopping) return
  stopping = true
  await pending
  await server?.close()
  process.exit(0)
}
process.on('SIGINT', stop).on('SIGTERM', stop)
const input = createInterface({ input: process.stdin })
input.on('close', stop)
await prepare(root)
// Vite has its own SIGTERM/stdin handlers that can call process.exit()
// before our asynchronous stop completes. Only clean this child's files.
const cacheDir = mkdtempSync(resolve(root, 'node_modules/.live-vite-'))
process.once('exit', () => {
  try { rmSync(cacheDir, { recursive: true, force: true }) }
  catch { console.error('Preview cache cleanup failed') }
})
input.on('line', line => { if (line === 'materialized' && !server) start() })
start()
