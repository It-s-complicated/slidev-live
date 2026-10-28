#!/usr/bin/env node
// Requires Node 20.12+ and curl with --aws-sigv4. Never prints credentials.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { parseEnv } from 'node:util';

function quote(value) {
  return JSON.stringify(String(value));
}

function loadConfiguration() {
  const values = parseEnv(readFileSync(resolve(process.argv[2] ?? '.env'), 'utf8'));
  for (const name of ['S3_ENDPOINT', 'CELLD_BUCKET', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) {
    if (!values[name]) throw new Error(`Missing ${name}`);
  }
  const endpoint = new URL(values.S3_ENDPOINT);
  const bucket = new URL(values.CELLD_BUCKET);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('S3_ENDPOINT must be an HTTP(S) endpoint without embedded credentials or query parameters');
  }
  if (bucket.protocol !== 's3:' || !bucket.hostname || bucket.username || bucket.password || bucket.search || bucket.hash) {
    throw new Error('CELLD_BUCKET must use s3://bucket or s3://bucket/prefix');
  }
  return {
    values,
    endpoint: endpoint.href.replace(/\/$/, ''),
    bucketPath: '/' + encodeURIComponent(bucket.hostname),
    prefix: decodeURIComponent(bucket.pathname).split('/').filter(Boolean).join('/'),
  };
}

function check(condition, message) {
  if (!condition) throw new Error(message);
  console.log(`PASS ${message}`);
}

function main() {
  const config = loadConfiguration();
  const directory = mkdtempSync(join(tmpdir(), 'slidev-storage-'));
  const probePrefix = [config.prefix, 'probe'].filter(Boolean).join('/') + '/';
  const keyPath = config.bucketPath + '/' + (probePrefix + `connection-${randomUUID()}.txt`).split('/').map(encodeURIComponent).join('/');
  const initial = 'Slidev Live storage connection probe\n';
  const updated = 'Slidev Live conditional update probe\n';
  let attemptedUpload = false;
  let removed = false;

  function request(method, path, { body, headers = [], signed = true } = {}) {
    const options = [
      'silent', 'show-error', 'connect-timeout = 8', 'max-time = 20',
      'url = ' + quote(config.endpoint + path),
      'request = ' + quote(method),
      'output = ' + quote(join(directory, 'body')),
      'dump-header = ' + quote(join(directory, 'headers')),
      'write-out = "%{http_code}"',
    ];
    if (method === 'HEAD') options.push('head');
    if (signed) {
      options.push('aws-sigv4 = ' + quote(`aws:amz:${config.values.AWS_REGION}:s3`));
      options.push('user = ' + quote(`${config.values.AWS_ACCESS_KEY_ID}:${config.values.AWS_SECRET_ACCESS_KEY}`));
      if (config.values.AWS_SESSION_TOKEN) headers.push(`x-amz-security-token: ${config.values.AWS_SESSION_TOKEN}`);
    }
    for (const header of headers) options.push('header = ' + quote(header));
    if (body !== undefined) {
      writeFileSync(join(directory, 'upload'), body, { mode: 0o600 });
      options.push('data-binary = ' + quote('@' + join(directory, 'upload')));
    }
    // Authentication stays on stdin, outside command-line arguments and logs.
    const result = spawnSync('curl', ['--disable', '--config', '-'], {
      input: options.join('\n'), encoding: 'utf8', timeout: 25000, maxBuffer: 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
      const reasons = { 5: 'proxy DNS failure', 6: 'DNS failure', 7: 'connection failed', 28: 'timeout', 35: 'TLS handshake failed', 60: 'TLS certificate verification failed' };
      throw new Error(`curl ${result.error?.code ?? result.status ?? 'could not run'}: ${reasons[result.status] ?? 'transport failure'}; endpoint and credentials omitted`);
    }
    const responseBody = readFileSync(join(directory, 'body'));
    const responseHeaders = readFileSync(join(directory, 'headers'), 'utf8');
    return {
      status: Number(result.stdout), body: responseBody,
      etag: responseHeaders.match(/^etag:\s*(.+)$/im)?.[1].trim(),
      code: responseBody.toString().match(/<Code>([A-Za-z0-9]+)<\/Code>/)?.[1],
    };
  }

  function expect(response, statuses, label) {
    check(statuses.includes(response.status), `${label} (HTTP ${response.status}${response.code ? `, ${response.code}` : ''})`);
  }

  try {
    console.log('Checking RustFS using .env; credentials and endpoint are hidden.');
    const health = request('GET', '/health', { signed: false });
    console.log(`INFO health endpoint HTTP ${health.status}`);
    expect(request('HEAD', config.bucketPath), [200], 'Authenticated bucket access');
    expect(request('GET', `${config.bucketPath}?list-type=2&max-keys=1&prefix=${encodeURIComponent(probePrefix)}`), [200], 'List objects');

    attemptedUpload = true;
    expect(request('PUT', keyPath, { body: initial, headers: ['If-None-Match: *'] }), [200, 201], 'Conditional create');
    const firstRead = request('GET', keyPath);
    expect(firstRead, [200], 'Read object');
    check(firstRead.body.equals(Buffer.from(initial)), 'Read-after-write contents match');
    if (!firstRead.etag) throw new Error('GET response omitted ETag; cannot verify conditional update');
    const range = request('GET', keyPath, { headers: ['Range: bytes=0-5'] });
    expect(range, [206], 'Ranged read');
    check(range.body.equals(Buffer.from(initial).subarray(0, 6)), 'Ranged bytes match');
    expect(request('PUT', keyPath, { body: 'must not overwrite', headers: ['If-None-Match: *'] }), [412], 'Duplicate create rejected');
    expect(request('PUT', keyPath, { body: updated, headers: [`If-Match: ${firstRead.etag}`] }), [200, 201], 'Matching ETag update');
    expect(request('PUT', keyPath, { body: 'must not overwrite', headers: [`If-Match: ${firstRead.etag}`] }), [412], 'Stale ETag update rejected');
    const finalRead = request('GET', keyPath);
    expect(finalRead, [200], 'Read updated object');
    check(finalRead.body.equals(Buffer.from(updated)), 'Rejected writes preserved current contents');
    expect(request('DELETE', keyPath), [200, 204], 'Delete temporary object');
    removed = true;
    expect(request('HEAD', keyPath), [404], 'Deletion visible immediately');
    console.log('PASS Connection and basic celld storage primitives verified.');
    console.log('Not tested: concurrent-writer atomicity, multipart uploads, or crash recovery.');
  } finally {
    if (attemptedUpload && !removed) {
      try {
        expect(request('DELETE', keyPath), [200, 204], 'Clean up temporary object after failure');
      } catch {
        console.error(`Cleanup failed: remove only the connection-${keyPath.split('connection-').pop()} object under the configured fleet prefix's probe/ directory.`);
      }
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  // URL parsing and filesystem errors may embed configuration values.
  const message = error instanceof Error ? error.message : '';
  const safe = /^(Missing |S3_ENDPOINT must|CELLD_BUCKET must|curl |GET response omitted|Authenticated bucket|List objects|Conditional create|Read object|Read-after-write|Ranged |Duplicate create|Matching ETag|Stale ETag|Read updated|Rejected writes|Delete temporary|Deletion visible)/.test(message);
  console.error('FAIL ' + (safe ? message : 'Invalid environment file or local runtime configuration; values omitted'));
  process.exitCode = 1;
}
