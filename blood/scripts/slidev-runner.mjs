import { copyFile, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { readOnlySourcePreview, restrictPreview } from '../../apps/source-poc/preview-policy.mjs'

// Reserve stdout for lifecycle messages even when Slidev/Vite log during import.
const send = process.stdout.write.bind(process.stdout)
process.stdout.write = process.stderr.write.bind(process.stderr)
const report = type => send(JSON.stringify({ type }) + '\n')
const entry = resolve(process.argv[2]), root = dirname(entry), port = Number(process.argv[3])
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port')
const poc = resolve(import.meta.dirname, '../../apps/structured-poc')
const modules = resolve(poc, 'node_modules')
const workspaceModules = resolve(import.meta.dirname, '../../node_modules')
const allow = [root, modules, workspaceModules]
// Vite replaces the default deny list when the caller provides one.
const deny = ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
  '**/.env*', '**/.dev.vars', '**/authority/**']
const isolation = {
  name: 'live:workspace-isolation',
  enforce: 'post',
  configResolved(config) {
    // Slidev merges the enclosing pnpm workspace into Vite's inline allow list.
    config.server.fs.strict = true
    config.server.fs.allow = [...allow]
  },
}
let server, stopping = false, pending = Promise.resolve()

async function prepare() {
  await mkdir(resolve(root, 'components'), { recursive: true })
  await writeFile(resolve(root, 'package.json'), '{"private":true,"type":"module"}\n')
  for (const file of ['LinkCard.vue', 'BarChart.vue'])
    await copyFile(resolve(poc, 'fixtures', file), resolve(root, 'components', file))
  // Also resolve themes and Vue for disposable workspaces outside the repository.
  await mkdir(resolve(root, 'node_modules/@slidev'), { recursive: true })
  for (const pkg of ['@slidev/cli', '@slidev/theme-default', '@slidev/theme-seriph', 'vue']) {
    await symlink(resolve(modules, pkg), resolve(root, 'node_modules', pkg), 'dir')
      .catch(e => { if (e.code !== 'EEXIST') throw e })
  }
  process.chdir(root)
}

function start() {
  pending = pending.then(async () => {
    if (stopping) return
    report('starting')
    await server?.close()
    server = undefined
    const { createServer, resolveOptions } = await import(resolve(modules, '@slidev/cli/dist/index.mjs'))
    const load = async () => ({ ...restrictPreview(await resolveOptions({ entry }, 'dev')), userWorkspaceRoot: root })
    const source = await readFile(entry, 'utf8')
    const options = await load()
    server = await createServer(options, {
      server: {
        host: '127.0.0.1', port, strictPort: true, cors: false,
        fs: { strict: true, allow: [...allow], deny },
      },
      plugins: [readOnlySourcePreview(), isolation],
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
  stopping = true
  await pending
  await server?.close()
  process.exit(0)
}
process.on('SIGINT', stop).on('SIGTERM', stop)
const input = createInterface({ input: process.stdin })
input.on('close', stop)
await prepare()
input.on('line', line => { if (line === 'materialized' && !server) start() })
start()
