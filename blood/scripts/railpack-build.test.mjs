import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// Exercise the real build driver offline. Stub the verified installation and
// compiler so we can reproduce a loader rejection on a v3 development machine.
function build(t, scenario, arch = 'x86_64') {
  const cwd = mkdtempSync(join(tmpdir(), 'railpack build-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  mkdirSync(join(cwd, 'blood/scripts'), { recursive: true })
  const script = (name, body) => writeFileSync(join(cwd, name), '#!/bin/sh\nset -eu\n' + body, { mode: 0o700 })
  for (const name of ['sh', 'mktemp', 'rm', 'mkdir', 'cat', 'grep', 'cp'])
    symlinkSync('/bin/' + name, join(cwd, name))
  script('uname', 'echo "$ARCH"')
  script('blood/scripts/install-blood.sh', `
    mkdir "$1"
    cp compiler "$1/blood"
    echo 0.0.24
  `)
  script('compiler', `
    if [ "$1" = --version ]; then
      case "$SCENARIO" in
        warning) echo 'note on stderr' >&2 ;;
        broken) echo 'missing library' >&2; exit 127 ;;
        wrong) echo 'blood 0.0.21'; exit 0 ;;
        isa|missing) if [ "$MODE" = native ]; then echo 'blood: CPU ISA level is lower than required' >&2; exit 127; fi ;;
      esac
      echo 'blood 0.0.24 (test)'
      exit 0
    fi
    echo "$MODE $BLOOD_CPU $*" >> "$LOG"
  `)
  if (scenario !== 'missing') script('qemu-x86_64', `
    test "$1 $2" = '-cpu max'
    test "$BLOOD_RELEASE_CC" = clang
    shift 2
    MODE=emulated exec "$@"
  `)
  const log = join(cwd, 'calls')
  writeFileSync(log, '')
  const result = spawnSync('/bin/sh', [join(import.meta.dirname, 'railpack-build.sh')], {
    cwd, encoding: 'utf8', timeout: 5000,
    env: { PATH: cwd, SCENARIO: scenario, TMPDIR: cwd, LOG: log, ARCH: arch, MODE: 'native', BLOOD_CPU: 'native' },
  })
  return { ...result, calls: readFileSync(log, 'utf8') }
}

for (const [scenario, arch, mode] of [
  ['warning', 'x86_64', 'native'], ['success', 'aarch64', 'native'], ['isa', 'x86_64', 'emulated'],
]) test('Railpack builds a generic server on ' + arch + ' with ' + scenario, t => {
  const run = build(t, scenario, arch)
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.calls, `${mode} generic pkg fetch\n${mode} generic build server.main -o target/live\n`)
  if (scenario === 'warning') assert.match(run.stderr, /note on stderr/)
})

for (const [scenario, arch, message] of [
  ['broken', 'x86_64', /missing library/], ['wrong', 'x86_64', /Unexpected Blood/],
  ['missing', 'x86_64', /qemu-x86_64/], ['isa', 'aarch64', /CPU ISA/],
]) test('Railpack stops before building on ' + arch + ' with ' + scenario, t => {
  const run = build(t, scenario, arch)
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, message)
  assert.equal(run.calls, '')
})
