import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { logResources, sample } from './resource-log.mjs'

test('attribute resource counts to the app without logging private inputs', t => {
  const root = mkdtempSync(join(tmpdir(), 'samples-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const file = (name, value) => writeFileSync(join(root, name), value)
  file('cgroup.procs', [process.pid, 200, 201, 202, 203, 204, 205].join('\n'))
  file('cpu.stat', 'user_usec 1\nusage_usec 19502\n')
  file('memory.current', '1024\n')
  file('memory.peak', '2048\n')
  file('memory.stat', 'anon_thp 512\nanon 420\nfile 0\n')
  file('memory.events', 'oom 4\noom_kill 2\n')
  mkdirSync(root + '/200/fd', { recursive: true })
  symlinkSync('/private/secret.db', root + '/200/fd/4')
  symlinkSync('/private/secret.db-wal', root + '/200/fd/5')
  function child(pid, ppid, args) {
    mkdirSync(root + '/' + pid)
    file(pid + '/stat', pid + ' (node ) test) S ' + ppid + ' 1 1')
    file(pid + '/cmdline', ['node', ...args, '/private/secret', ''].join('\0'))
  }
  child(201, 200, ['scripts/slidev-runner.mjs'])
  child(202, 200, ['--import', './scripts/build-lifetime.mjs', 'scripts/slidev-build.mjs'])
  child(203, 200, ['scripts/s3-helper.mjs'])
  child(204, 201, ['scripts/slidev-runner.mjs'])
  // PID 205 exited between the cgroup and /proc reads.
  assert.deepEqual(sample(200, root, root), {
    cpu_usec: 19502, memory_bytes: 1024, peak_bytes: 2048, anon_bytes: 420, file_bytes: 0,
    oom_kills: 2, previews: 1, builds: 1, db_fds: 1,
  })
  file('memory.current', 'bad input')
  rmSync(root + '/cpu.stat')
  rmSync(root + '/200', { recursive: true })
  const partial = sample(200, root, root)
  assert.equal(partial.cpu_usec, null)
  assert.equal(partial.memory_bytes, null)
  assert.equal(partial.db_fds, null)
  file('cgroup.procs', '200\n')
  assert.equal(sample(200, root, root), null)
  file('cgroup.procs', String(process.pid))
  assert.equal(sample(200, root, root), null)
  assert.equal(sample(200, root + '/missing', root), null)
})

test('sampling defaults off, rejects unsafe intervals and never keeps the service alive', t => {
  const unref = t.mock.fn()
  const schedule = t.mock.method(globalThis, 'setInterval', () => ({ unref }))
  const log = t.mock.method(console, 'error', () => {})
  for (const seconds of [undefined, '', '0']) logResources(100, seconds)
  logResources(undefined, '5')
  assert.equal(log.mock.callCount(), 0)
  for (const seconds of ['4', '-1', 'Infinity', '5.5', '3601']) logResources(100, seconds)
  assert.equal(log.mock.callCount(), 5)
  assert.equal(schedule.mock.callCount(), 0)
  logResources(100, '5')
  logResources(100, '3600')
  assert.deepEqual(schedule.mock.calls.map(c => c.arguments[1]), [5000, 3600000])
  assert.equal(unref.mock.callCount(), 2)
})

test('timer logs a timed sample then stops safely when counters are unavailable', t => {
  const timer = { unref() {} }
  const schedule = t.mock.method(globalThis, 'setInterval', () => timer)
  const cancel = t.mock.method(globalThis, 'clearInterval', () => {})
  const log = t.mock.method(console, 'error', () => {})
  let reading = { cpu_usec: 432, previews: 1 }
  logResources(100, '5', pid => {
    assert.equal(pid, 100)
    return reading
  })
  const tick = schedule.mock.calls[0].arguments[0]
  tick()
  assert.equal(cancel.mock.callCount(), 0)
  const [label, json] = log.mock.calls[0].arguments
  assert.equal(label, 'live-resources')
  const { uptime_ms, ...stats } = JSON.parse(json)
  assert(Number.isInteger(uptime_ms) && uptime_ms >= 0)
  assert.deepEqual(stats, reading)
  reading = null
  tick()
  assert.deepEqual(cancel.mock.calls[0].arguments, [timer])
  assert.match(log.mock.calls[1].arguments[0], /logging disabled/)
  logResources(100, '10', () => { throw Error('private data') })
  schedule.mock.calls[1].arguments[0]()
  assert.equal(cancel.mock.callCount(), 2)
  assert.equal(log.mock.callCount(), 3)
  assert(!JSON.stringify(log.mock.calls.map(c => c.arguments)).includes('private data'))
})
