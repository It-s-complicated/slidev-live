// One private directory per invocation. Blood owns its lifetime, including timeouts.
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { prepare, modules, scope, slidevAliases } from './slidev-workspace.mjs'
import { readOnlySourcePreview, restrictPreview } from '../../apps/source-poc/preview-policy.mjs'

const send = process.stdout.write.bind(process.stdout)
process.stdout.write = process.stderr.write.bind(process.stderr)
const root = await realpath(process.argv[2]), base = process.argv[3]
const repo = resolve(import.meta.dirname, '../..')
if (root === repo || root.startsWith(repo + '/') || !/^\/v\/[a-z0-9-]+\/r\/pub-[1-9]\d*-r[1-9]\d*-g[A-Za-z0-9][\w-]{0,79}(?:~(?:0|[1-9]\d{0,19}))?\/$/.test(base))
  throw Error('Invalid build location')
const entry = resolve(root, 'slides.md'), outDir = resolve(root, 'dist')
const pin = JSON.parse(await readFile(resolve(root, 'pin.json'), 'utf8'))
const version = async pkg => JSON.parse(await readFile(resolve(modules, '@slidev', pkg, 'package.json'), 'utf8')).version
if (!['default', 'seriph'].includes(pin.theme) || await version('cli') !== pin.slidev ||
    await version('theme-' + pin.theme) !== pin.theme_version) throw Error('Unpinned package')
await prepare(root)
// The runtime image carries the original lockfile beside this script.
const lock = resolve(repo, 'pnpm-lock.yaml')
for (const [file, digest] of [[existsSync(lock) ? lock : resolve(import.meta.dirname, 'pnpm-lock.yaml'), pin.lock_sha256],
  ['components/BarChart.vue', pin.bar_chart_sha256], ['components/LinkCard.vue', pin.link_card_sha256]]) {
  if (createHash('sha256').update(await readFile(file)).digest('hex') !== digest) throw Error('Build inputs changed')
}
const dist = resolve(modules, '@slidev/cli/dist')
const { resolveOptions } = await import(resolve(dist, 'index.mjs'))
// Invoke the same command implementation as Slidev 53's CLI with the embedding policy applied.
const [command] = (await readdir(dist)).filter(f => /^build-[\w-]+\.mjs$/.test(f))
const { build } = await import(resolve(dist, command))
const { allow, deny, isolation } = scope(root)
const options = restrictPreview(await resolveOptions({ entry, base, withoutNotes: true, routerMode: 'history' }, 'build'))
options.userWorkspaceRoot = root
options.data.config.download = false
if (options.data.config.theme !== pin.theme) throw Error('Theme mismatch')
await build(options, {
  base, configFile: false, envFile: false, logLevel: 'error',
  resolve: { alias: slidevAliases },
  server: { fs: { strict: true, allow: [...allow], deny } },
  plugins: [readOnlySourcePreview(), isolation, {
    name: 'live:offline-assets',
    transformIndexHtml: {
      order: 'post',
      handler: html => html.replace(/<link [^>]*href="https?:[^>]+>/g, ''),
    },
  }],
  build: { outDir, sourcemap: false },
}, {})

const files = []
let size = 0
async function walk(dir) {
  const path = resolve(outDir, dir)
  if (!(await lstat(path)).isDirectory()) throw Error('Invalid build directory')
  for (const name of (await readdir(path)).sort()) {
    const rel = dir + name
    if (!/^[\w-][\w.-]*$/.test(name) || rel.includes('..') || rel.length > 240 || ['manifest.json', 'published.json'].includes(rel))
      throw Error('Invalid output path ' + rel)
    const stat = await lstat(resolve(path, name))
    if (stat.isDirectory()) await walk(rel + '/')
    else {
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8388608 || (size += stat.size) > 67108864 || files.length >= 512)
        throw Error('Invalid or oversized build')
      files.push(rel)
    }
  }
}
await walk('')
if (!files.includes('index.html') || !(await readFile(resolve(outDir, 'index.html'), 'utf8')).includes(base + 'assets/'))
  throw Error('Missing pinned entry point')
send(JSON.stringify(files))
