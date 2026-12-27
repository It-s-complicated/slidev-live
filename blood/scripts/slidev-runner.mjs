import { readFile } from 'node:fs/promises'
import { prepare, modules, scope, slidevAliases } from './slidev-workspace.mjs'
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

// Only the embedded dev preview needs to report its first rendered layout.
// The parent supplies a one-use reply port. Send no slide data or credentials.
function reportSlide(event) {
  if (parent === window || event.source !== parent || event.data?.type !== 'slidev-live:check' || !event.ports[0]) return
  // Only follow in-frame navigation after a successful render. Otherwise
  // the reload URL may be Slidev's fallback for a missing slide.
  const [navigation] = performance.getEntriesByType('navigation')
  const route = event.data.confirmed && navigation?.type === 'reload'
    && new URL(navigation.name).pathname.match(/\/(\d+)\/?$/)
  const slide = route ? Number(route[1]) : event.data.slide
  if (!Number.isSafeInteger(slide) || slide < 1) return
  window.removeEventListener('message', reportSlide)
  const observer = new MutationObserver(check)
  function check() {
    // Slidev also mounts hidden neighbours and redirects missing slides.
    const page = document.querySelector(`#slide-container [data-slidev-no="${slide}"]`)
    if (!page?.querySelector('.slidev-layout') || page.style.display === 'none') return
    observer.disconnect()
    event.ports[0].postMessage('rendered')
    event.ports[0].close()
  }
  observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['style', 'data-slidev-no'] })
  check()
}
// Each editor selects its own slide. Keep Slidev's reactive state and Vite
// HMR, but never send navigation writes through the read-only preview proxy.
const localNavigation = {
  name: 'live:local-navigation',
  enforce: 'pre',
  resolveId(id) {
    if (id === 'server-reactive:nav') return '\0live:local-navigation'
  },
  load(id) {
    if (id === '\0live:local-navigation')
      return "import nav from '/@server-reactive/nav'; nav.$syncUp = false; export default nav"
  },
}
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
    // Slidev serves its own precomputed dev HTML without transformIndexHtml.
    options.utils.indexHtml = options.utils.indexHtml.replace('</body>',
      () => `<script>window.addEventListener('message', ${reportSlide})</script></body>`)
    server = await createServer(options, {
      base, cacheDir: process.env.SLIDEV_PREVIEW_CACHE,
      resolve: { alias: slidevAliases },
      server: {
        host: '127.0.0.1', port, strictPort: true, cors: false,
        fs: { strict: true, allow: [...allow], deny },
      },
      plugins: [readOnlySourcePreview(), base !== '/' && basePolicy, localNavigation, isolation],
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
input.on('line', line => { if (line === 'materialized' && !server) start() })
start()
