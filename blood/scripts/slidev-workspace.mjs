import { copyFile, mkdir, symlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const poc = resolve(import.meta.dirname, '../../apps/structured-poc')
export const modules = resolve(poc, 'node_modules')
const workspaceModules = resolve(import.meta.dirname, '../../node_modules')

// Slidev installs the Twoslash client on every deck. Our Markdown policy only
// accepts static code fences, so install FloatingVue directly for Slidev's UI.
// The Twoslash wrapper patches private Popper fields absent in FloatingVue 5.4.
export const slidevAliases = { '@shikijs/vitepress-twoslash/client': 'floating-vue' }

export function scope(root) {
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
  return { allow, deny, isolation }
}

export async function prepare(root) {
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
