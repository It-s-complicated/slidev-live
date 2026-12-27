import { readFileSync, readdirSync, readlinkSync } from 'node:fs'

// Sample the supervisor's private cgroup without touching any editor or
// preview route. Only emit aggregate numbers, never paths or command lines.
function read(path) {
  try { return readFileSync(path, 'utf8').trim() } catch { return '' }
}

function number(value) {
  return value && /^\d+$/.test(value) ? Number(value) : null
}

function counter(text, key) {
  return number(text.split('\n').find(line => line.startsWith(key + ' '))?.split(' ')[1])
}

function openDatabases(dir) {
  try {
    let count = 0
    for (const fd of readdirSync(dir)) {
      try { if (readlinkSync(dir + '/' + fd).endsWith('.db')) count++ }
      catch (error) { if (error.code !== 'ENOENT') return null } // descriptor closed
    }
    return count
  } catch { return null }
}

export function sample(serverPid, root = '/sys/fs/cgroup', proc = '/proc') {
  const pids = read(root + '/cgroup.procs').split('\n')
  // Refuse to attribute a parent cgroup's totals to the application.
  if (!pids.includes(String(process.pid)) || !pids.includes(String(serverPid))) return null
  const memory = read(root + '/memory.stat')
  let previews = 0, builds = 0
  for (const pid of pids) {
    if (!/^\d+$/.test(pid)) continue
    const stat = read(proc + '/' + pid + '/stat')
    if (stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1] !== String(serverPid)) continue
    const [, arg, preload, script] = read(proc + '/' + pid + '/cmdline').split('\0', 4)
    if (arg === 'scripts/slidev-runner.mjs') previews++
    if (arg === '--import' && preload === './scripts/build-lifetime.mjs' && script === 'scripts/slidev-build.mjs') builds++
  }
  return {
    cpu_usec: counter(read(root + '/cpu.stat'), 'usage_usec'),
    memory_bytes: number(read(root + '/memory.current')),
    peak_bytes: number(read(root + '/memory.peak')),
    anon_bytes: counter(memory, 'anon'), file_bytes: counter(memory, 'file'),
    oom_kills: counter(read(root + '/memory.events'), 'oom_kill'),
    previews, builds, db_fds: openDatabases(proc + '/' + serverPid + '/fd'),
  }
}

export function logResources(serverPid, seconds, readSample = sample) {
  if (!seconds || seconds === '0' || !serverPid) return
  const interval = Number(seconds)
  if (!Number.isInteger(interval) || interval < 5 || interval > 3600) {
    console.error('Resource logging disabled. Set RESOURCE_LOG_SECONDS to 5–3600 or 0.')
    return
  }
  const timer = setInterval(() => {
    try {
      const stats = readSample(serverPid)
      if (stats) {
        console.error('live-resources', JSON.stringify({ uptime_ms: Math.round(performance.now()), ...stats }))
        return
      }
    } catch { /* Diagnostics must not interrupt the supervised services. */ }
    clearInterval(timer)
    console.error('Resource logging disabled. Check the private cgroup v2 mount and server process.')
  }, interval * 1000)
  timer.unref()
}
