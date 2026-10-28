#!/usr/bin/env node
// Requires Node 20.12+. Reads CELLD_URL only; sends no storage credentials.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

class CheckFailed extends Error {}

function connectionFailure(error) {
  const code = error.cause?.code ?? error.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'DNS lookup failed. Run this from your homelab/VPN and check its DNS configuration.';
  }
  if (code === 'ECONNREFUSED') {
    return 'Connection refused. Check the celld listener and Coolify proxy target.';
  }
  if (error.name === 'TimeoutError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return 'Connection timed out. Check the homelab/VPN route and proxy.';
  }
  if (['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID'].includes(code)) {
    return 'TLS certificate verification failed. Check the certificate or configure your trusted private CA.';
  }
  if (code === 'EPERM' || code === 'EACCES') {
    return 'This execution environment blocks the connection. Run from your normal homelab/VPN terminal.';
  }
  return 'Network request failed. Check VPN access, DNS, TLS, and the Coolify proxy.';
}

async function main() {
  const values = parseEnv(readFileSync(resolve(process.argv[2] ?? '.env'), 'utf8'));
  if (!values.CELLD_URL) throw new CheckFailed('Missing CELLD_URL in the environment file.');
  const url = new URL(values.CELLD_URL);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new CheckFailed('CELLD_URL must be an HTTP(S) application URL without embedded credentials or query parameters.');
  }
  url.pathname = url.pathname.replace(/\/$/, '') + '/.well-known/celld/health';

  console.log('Checking celld public readiness; URL and credentials are hidden.');
  const start = performance.now();
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  } catch (error) {
    throw new CheckFailed(connectionFailure(error));
  }
  if (response.redirected) console.log('INFO The endpoint redirected; the final response is checked.');
  if (response.status !== 200) {
    if (response.status === 503) {
      const body = await response.text();
      if (body.trim().toLowerCase() === 'no available server') {
        throw new CheckFailed('Proxy HTTP 503: no available server. Check container health, the health-check command/path, and the proxy target port.');
      }
      throw new CheckFailed('Readiness HTTP 503: node or proxy is not ready. Check container health and celld startup logs.');
    }
    await response.body?.cancel();
    throw new CheckFailed(`Readiness HTTP ${response.status}: check the application listener and Coolify proxy route.`);
  }
  console.log('PASS Readiness HTTP 200');

  let health;
  try {
    health = await response.json();
  } catch {
    throw new CheckFailed('Readiness response is not JSON. Check for a proxy login page or incorrect target.');
  }
  if (health?.ok !== true) throw new CheckFailed('Readiness JSON did not contain ok=true.');
  console.log('PASS Readiness JSON contains ok=true');
  console.log(`INFO Health request completed in ${Math.round(performance.now() - start)} ms`);
  console.log('PASS celld public endpoint smoke test');
  console.log('Not tested: Worker routes, cell writes/recovery, or WebSocket upgrades.');
}

try {
  await main();
} catch (error) {
  // Native URL/filesystem errors may contain private configuration values.
  const message = error instanceof CheckFailed ? error.message : 'Invalid or unreadable environment configuration; values omitted.';
  console.error('FAIL ' + message);
  process.exitCode = 1;
}
