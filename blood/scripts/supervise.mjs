// POSIX sh has no portable wait-for-either. Run as PID 1 and reap both services.
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { config, previewOrigin } from './preview-proxy.mjs'

const { PREVIEW_PROXY_LISTEN, PREVIEW_PORT_START, PREVIEW_PORT_END, TRUST_PROXY_HEADER,
  PREVIEW_URL_TEMPLATE, PUBLIC_ORIGIN } = process.env
const proxyEnv = {
  PREVIEW_PROXY_LISTEN, PREVIEW_PORT_START, PREVIEW_PORT_END, TRUST_PROXY_HEADER,
  PREVIEW_ORIGIN: previewOrigin(PREVIEW_URL_TEMPLATE, PUBLIC_ORIGIN),
}
config(proxyEnv) // Reject bad public configuration before either listener starts.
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
}

launch(process.execPath, ['scripts/preview-proxy.mjs'], proxyEnv)
launch('target/live', process.argv.slice(2), process.env)
