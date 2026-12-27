import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

// Run the actual supervisor entrypoint, failing at the first attempted child launch.
const guard = 'data:text/javascript,' + encodeURIComponent(`
  import childProcess from 'node:child_process'
  import { syncBuiltinESMExports } from 'node:module'
  childProcess.spawn = () => { throw Error('Unexpected spawn') }
  syncBuiltinESMExports()
`)
const adhoc = { ADHOC_USERS: '1' }, proxy = { TRUST_PROXY_HEADER: 'X-User' }
const trusted = ['--trust-proxy-header', 'X-User'], allowed = ['--allow-adhoc-users']
for (const [label, mode, flags] of [
  ['ad-hoc proxy with trusted editor', adhoc, trusted],
  ['trusted proxy with ad-hoc editor', proxy, allowed],
  ['different trusted headers', proxy, ['--trust-proxy-header', 'X-Other']],
  ['trusted proxy without editor flag', proxy, []],
  ['ad-hoc proxy without editor flag', adhoc, []],
  ['both flags', proxy, [...trusted, ...allowed]],
  ['both environment modes', { ...proxy, ...adhoc }, trusted],
  ['public editor without access mode', {}, []],
  ['flag consumed as an option value', adhoc, ['--data-dir', ...allowed]],
]) {
  test('supervisor rejects ' + label + ' before spawning either service', () => {
    const result = spawnSync(process.execPath, ['--import', guard, 'supervise.mjs', '--listen', '0.0.0.0:3040', ...flags], {
      cwd: import.meta.dirname, encoding: 'utf8', timeout: 3000,
      env: { ...mode, PREVIEW_PROXY_LISTEN: '127.0.0.1:3041', PUBLIC_ORIGIN: 'https://editor.example',
        PREVIEW_URL_TEMPLATE: 'https://preview.example/{port}/{slide}' },
    })
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /TRUST_PROXY_HEADER|ADHOC_USERS/)
  })
}
