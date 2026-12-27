// POSIX sh has no portable wait-for-either. Run as PID 1 and reap both services.
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { config, previewOrigin } from './preview-proxy.mjs'
import { logResources } from './resource-log.mjs'

const { PREVIEW_PROXY_LISTEN, PREVIEW_PORT_START, PREVIEW_PORT_END, TRUST_PROXY_HEADER, ADHOC_USERS,
  PREVIEW_URL_TEMPLATE, PUBLIC_ORIGIN } = process.env
const args = process.argv.slice(2)

function invalid(message) {
  console.error(message)
  process.exit(2)
}

// Match the native CLI's argument boundaries, including values that look like flags.
function checkAccess(args) {
  const flags = new Map()
  for (let i = 0; i < args.length; i++) {
    const key = args[i]
    if (!key.startsWith('--') || key.includes('=') || flags.has(key)) invalid('Invalid or duplicate Blood option: ' + key)
    if (['--allow-adhoc-users', '--public-viewers', '--no-preview'].includes(key)) flags.set(key, true)
    else {
      if (++i === args.length) invalid('Missing value for ' + key)
      flags.set(key, args[i])
    }
  }
  const header = flags.get('--trust-proxy-header')
  const adhoc = flags.has('--allow-adhoc-users')
  if ((TRUST_PROXY_HEADER && ADHOC_USERS === '1') || (adhoc && header !== undefined))
    invalid('ADHOC_USERS=1 and TRUST_PROXY_HEADER are mutually exclusive')
  if (adhoc !== (ADHOC_USERS === '1') || header === '' || header?.toLowerCase() !== (TRUST_PROXY_HEADER || undefined)?.toLowerCase())
    invalid('Blood --allow-adhoc-users and --trust-proxy-header must match ADHOC_USERS and TRUST_PROXY_HEADER')
  if (flags.get('--listen')?.startsWith('0.0.0.0:')) {
    if (!header && !adhoc) invalid('Public Blood listener requires TRUST_PROXY_HEADER or ADHOC_USERS=1')
    if (!(flags.get('--public-origin') ?? PUBLIC_ORIGIN)) invalid('Public Blood listener requires PUBLIC_ORIGIN')
  }
}

checkAccess(args)
const proxyEnv = {
  PREVIEW_PROXY_LISTEN, PREVIEW_PORT_START, PREVIEW_PORT_END, TRUST_PROXY_HEADER, ADHOC_USERS,
  PREVIEW_ORIGIN: previewOrigin(PREVIEW_URL_TEMPLATE, PUBLIC_ORIGIN),
}
try { config(proxyEnv) } catch (error) { invalid(error.message) }
const timeout = Number(process.env.SUPERVISOR_SHUTDOWN_MS ?? 15000)
if (!Number.isInteger(timeout) || timeout < 1 || timeout > 45000) throw Error('Invalid SUPERVISOR_SHUTDOWN_MS')

const services = new Set()
let deadline

// Each detached service leads a session. Blood starts previews and publishers
// in additional process groups within it, which a kill of -pid alone misses.
function killSession(pid) {
  if (!pid) return // spawn failed
  const groups = new Set([pid])
  if (process.platform === 'linux') {
    for (const entry of readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue
      try {
        const stat = readFileSync('/proc/' + entry + '/stat', 'utf8')
        const [, , group, session] = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
        if (Number(session) === pid && Number(group) > 1) groups.add(Number(group))
      } catch { /* process exited or is inaccessible */ }
    }
  }
  for (const group of groups) {
    try { process.kill(-group, 'SIGKILL') } catch (error) {
      if (error.code !== 'ESRCH') console.error('Cannot kill service group', group, error.code)
    }
  }
}

function stop(signal) {
  if (deadline) return
  for (const child of services) child.kill(signal)
  deadline = setTimeout(() => {
    console.error('Supervisor shutdown deadline exceeded')
    process.exitCode ||= 1
    for (const child of services) killSession(child.pid)
  }, timeout)
}
process.on('SIGINT', stop).on('SIGTERM', stop)

function launch(command, args, env) {
  const child = spawn(command, args, { stdio: 'inherit', env, detached: true })
  services.add(child)
  child.on('error', () => console.error('Could not run', command))
  child.once('close', code => {
    services.delete(child)
    if (!deadline) {
      console.error('Unexpected exit of', command)
      process.exitCode = code > 0 ? code : 1
      stop('SIGTERM')
    }
    // A leader can exit on TERM while a descendant ignores it.
    killSession(child.pid)
    if (!services.size) clearTimeout(deadline)
  })
  return child.pid
}

launch(process.execPath, ['scripts/preview-proxy.mjs'], proxyEnv)
const serverPid = launch('target/live', args, process.env)
logResources(serverPid, process.env.RESOURCE_LOG_SECONDS)
