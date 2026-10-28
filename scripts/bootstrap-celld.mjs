#!/usr/bin/env node
// Node 20.12+, curl with SigV4, celld, and esbuild. Secrets never enter argv.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { prepareRestart, checkRestart } from './lib/celld-restart.mjs';

class CheckFailed extends Error {}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const stateDirectory = join(root, '.celld', 'smoke');
const mode = process.argv[2] ?? '--verify';
let temporaryDirectory;

function check(condition, message) {
  if (!condition) throw new CheckFailed(message);
  console.log('PASS ' + message);
}

function command(program, args, options = {}) {
  return spawnSync(program, args, { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, ...options });
}

export function confirmEmptyFleet(values, runCommand = command) {
  const endpoint = new URL(values.S3_ENDPOINT);
  const spec = values.CELLD_BUCKET.trim().replace(/^s3:\/\//i, '');
  if (spec.includes('://')) throw new CheckFailed('This bootstrap helper supports S3-compatible buckets only.');
  const [bucket, ...prefix] = spec.split('/').filter(Boolean);
  if (!bucket) throw new CheckFailed('Missing bucket name.');
  const key = [...prefix, 'deploy', 'current.json'].map(encodeURIComponent).join('/');
  endpoint.pathname = endpoint.pathname.replace(/\/$/, '') + '/' + encodeURIComponent(bucket) + '/' + key;
  const options = [
    'silent', 'show-error', 'head', 'connect-timeout = 5', 'max-time = 15',
    'url = ' + JSON.stringify(endpoint.href),
    'aws-sigv4 = ' + JSON.stringify(`aws:amz:${values.AWS_REGION}:s3`),
    'user = ' + JSON.stringify(`${values.AWS_ACCESS_KEY_ID}:${values.AWS_SECRET_ACCESS_KEY}`),
    'output = "/dev/null"', 'write-out = "%{http_code}"',
  ];
  if (values.AWS_SESSION_TOKEN) options.push('header = ' + JSON.stringify(`x-amz-security-token: ${values.AWS_SESSION_TOKEN}`));
  const directory = mkdtempSync(join(tmpdir(), 'slidev-celld-preflight-'));
  const configFile = join(directory, 'request.curl');
  let result;
  try {
    writeFileSync(configFile, options.join('\n') + '\n', { mode: 0o600 });
    result = runCommand('curl', ['--disable', '--config', configFile], { timeout: 20000 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  if (result.status !== 0) {
    throw new CheckFailed('Cannot check the fleet bucket from this environment. Run this command from your homelab/VPN terminal.');
  }
  const status = Number(result.stdout);
  if (status === 200) throw new CheckFailed('A deployment already exists. Bootstrap refused to replace it; use --verify for this smoke deployment.');
  if (status !== 404) throw new CheckFailed(`Cannot establish that the fleet is empty (HTTP ${status}); refusing to publish.`);
  check(true, 'Fleet has no existing deployment (HTTP 404)');
}

function buildOrDeploy(values, token) {
  check(command('celld', ['--version']).status === 0, 'celld CLI available');
  check(command(process.env.CELLD_ESBUILD ?? 'esbuild', ['--version']).status === 0, 'esbuild available');
  if (mode === '--deploy') confirmEmptyFleet(values);
  temporaryDirectory = mkdtempSync(join(tmpdir(), 'slidev-celld-smoke-'));
  copyFileSync(join(root, 'apps', 'celld-smoke', 'index.js'), join(temporaryDirectory, 'index.js'));
  const config = {
    name: 'slidev-live-smoke', main: 'index.js', compatibility_date: '2026-01-01',
    vars: { SMOKE_TOKEN: token },
    durable_objects: { bindings: [{ name: 'SMOKE_COUNTER', class_name: 'SmokeCounter' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['SmokeCounter'] }],
  };
  writeFileSync(join(temporaryDirectory, 'wrangler.json'), JSON.stringify(config), { mode: 0o600 });
  const args = ['deploy', temporaryDirectory];
  if (mode === '--dry-run') args.push('--dry-run');
  // The child receives storage credentials through its environment, not shell text.
  const env = { ...process.env };
  for (const key of ['CELLD_BUCKET', 'S3_ENDPOINT', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']) {
    if (values[key]) env[key] = values[key];
    else delete env[key];
  }
  const result = command('celld', args, { env });
  if (result.status !== 0) {
    let output = `Exit: ${result.status}; signal: ${result.signal}; error: ${result.error?.code ?? 'none'}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    for (const secret of [token, ...Object.values(values)].filter(Boolean)) {
      output = output.split(secret).join('[redacted]');
    }
    writeFileSync(join(stateDirectory, 'last-error.log'), output, { mode: 0o600 });
    throw new CheckFailed('celld build/deploy failed; see .celld/smoke/last-error.log (configuration values redacted).');
  }
  check(true, mode === '--dry-run' ? 'Worker bundle builds; no deployment published' : 'Initial smoke Worker published to the fleet bucket');
}

export async function connect(base, token) {
  console.log('Checking celld; endpoint and credentials are hidden.');
  let ready;
  let lastFailure = 'No readiness response received';
  for (let attempt = 0; attempt < 45; attempt++) {
    try {
      const response = await fetch(new URL('/.well-known/celld/health', base), { signal: AbortSignal.timeout(5000) });
      if (response.status === 200) {
        try {
          if ((await response.json())?.ok === true) {
            ready = response;
            break;
          }
          lastFailure = 'HTTP 200 but readiness JSON did not contain ok=true';
        } catch {
          lastFailure = 'HTTP 200 but readiness response was not valid JSON';
        }
      } else {
        const descriptions = { 502: ' Bad Gateway', 503: ' Service Unavailable' };
        lastFailure = `HTTP ${response.status}${descriptions[response.status] ?? ''}`;
      }
      if (!response.bodyUsed) await response.body?.cancel();
    } catch (error) {
      const code = error.cause?.code ?? error.code;
      const safeCodes = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'EPERM', 'EACCES', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID'];
      if (safeCodes.includes(code)) {
        lastFailure = `Network error (${code})`;
      } else if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        lastFailure = 'Readiness request timed out';
      } else {
        lastFailure = 'Network request failed; private details omitted';
      }
    }
    if (mode !== '--deploy') break;
    if (attempt % 5 === 0) console.log(`INFO Waiting for celld readiness: ${lastFailure}`);
    await new Promise(function (resolve) { setTimeout(resolve, 2000); });
  }
  if (!ready) throw new CheckFailed(`Node readiness HTTP 200 with ok=true; last result: ${lastFailure}`);
  check(true, 'Node readiness HTTP 200 with ok=true');
  // Follow the readiness redirect once before sending the test token (HTTP -> HTTPS).
  base = new URL(ready.url).origin;

  async function request(path, method = 'GET', authenticated = true) {
    return fetch(new URL(path, base), {
      method, redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: authenticated ? { Authorization: `Bearer ${token}` } : {},
    });
  }

  const health = await request('/health', 'GET', false);
  check(health.ok && (await health.json()).service === 'slidev-live-smoke', 'Smoke Worker route');
  const denied = await request('/__smoke/counter', 'POST', false);
  check(denied.status === 401, 'Unauthenticated writes rejected');
  await denied.body?.cancel();

  async function counter(method = 'GET') {
    const response = await request('/__smoke/counter', method);
    check(response.ok, `Cell ${method} HTTP ${response.status}`);
    return (await response.json()).value;
  }

  return counter;
}

export async function verify(base, token) {
  const counter = await connect(base, token);
  try {
    check(await counter('DELETE') === 0, 'Reset the isolated test counter');
    const writes = await Promise.allSettled(Array.from({ length: 8 }, function () { return counter('POST'); }));
    const values = writes.filter(function (result) { return result.status === 'fulfilled'; }).map(function (result) { return result.value; });
    check(values.sort(function (a, b) { return a - b; }).join(',') === '1,2,3,4,5,6,7,8', 'Eight concurrent writes each incremented once');
    check(await counter() === 8, 'Read-after-write value is eight');
  } finally {
    check(await counter('DELETE') === 0, 'Test counter reset after checking');
  }
  console.log('PASS Readiness, Worker routing, authenticated cell storage, and concurrent writes');
  console.log('Not tested: crash recovery, host restart, WebSockets, or Slidev.');
}

async function main() {
  if (!['--verify', '--deploy', '--dry-run', '--prepare-restart', '--check-restart'].includes(mode) || process.argv.length > 4) {
    throw new CheckFailed('Usage: mise exec -- node scripts/bootstrap-celld.mjs [--dry-run|--deploy|--verify|--prepare-restart|--check-restart] [ENV_FILE]');
  }
  const values = parseEnv(readFileSync(resolve(process.argv[3] ?? join(root, '.env')), 'utf8'));
  for (const key of ['CELLD_URL', 'CELLD_BUCKET', 'S3_ENDPOINT', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) {
    if (!values[key]) throw new CheckFailed(`Missing ${key} in .env.`);
  }
  for (const key of ['CELLD_URL', 'S3_ENDPOINT']) {
    const url = new URL(values[key]);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || (key === 'CELLD_URL' && !['', '/'].includes(url.pathname))) {
      throw new CheckFailed(`${key} must be an HTTP(S) URL without credentials, query, or fragment; CELLD_URL must use the domain root.`);
    }
  }
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  chmodSync(stateDirectory, 0o700);
  const scope = createHash('sha256').update(values.S3_ENDPOINT + '\n' + values.CELLD_BUCKET.trim().replace(/^s3:\/\//i, '').replace(/\/$/, '')).digest('hex').slice(0, 16);
  const tokenFile = join(stateDirectory, scope + '.token');
  let token;
  try {
    token = readFileSync(tokenFile, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (mode !== '--deploy' && mode !== '--dry-run') throw new CheckFailed('No local smoke token exists. Bootstrap the empty fleet with --deploy first.');
    token = randomBytes(32).toString('hex');
    writeFileSync(tokenFile, token, { mode: 0o600, flag: 'wx' });
  }
  if (mode === '--deploy' || mode === '--dry-run') buildOrDeploy(values, token);
  if (mode === '--prepare-restart' || mode === '--check-restart') {
    const counter = await connect(new URL(values.CELLD_URL), token);
    const target = createHash('sha256').update(new URL(values.CELLD_URL).hostname).digest('hex');
    const stateFile = join(stateDirectory, scope + '.restart.json');
    try {
      if (mode === '--prepare-restart') {
        const result = await prepareRestart(counter, stateFile, target);
        console.log(`PASS Saved and read back acknowledged counter value ${result.expected}`);
        console.log('READY Restart only the celld service in Coolify, then run --check-restart.');
        console.log('Do not run --verify between these steps; it resets the counter.');
      } else {
        const result = await checkRestart(counter, stateFile, target);
        console.log(`PASS Counter survived the reported restart: expected ${result.expected}, read ${result.actual}`);
        console.log('PASS Test counter reset to zero; result saved under .celld/smoke/.');
        console.log('Scope: restart with existing storage. Abrupt crashes, fresh-volume recovery, and host loss are not tested.');
      }
    } catch (error) {
      // This module emits only controlled messages and numeric test values.
      if (error.name === 'RestartCheckFailed') throw new CheckFailed(error.message);
      throw error;
    }
  } else if (mode !== '--dry-run') {
    await verify(new URL(values.CELLD_URL), token);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error('FAIL ' + (error instanceof CheckFailed ? error.message : 'Configuration, network, or runtime failure; private values omitted.'));
    process.exitCode = 1;
  } finally {
    if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
