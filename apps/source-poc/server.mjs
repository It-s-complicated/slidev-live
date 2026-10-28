import { fork, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { createSession } from './session.mjs';
import { readJsonBody } from './protocol.mjs';

const app = import.meta.dirname;
const state = resolve(app, '../../.celld/source-poc');
const origin = 'http://127.0.0.1:3030';
const previewUrl = 'http://127.0.0.1:3031';
const cellUrl = 'http://127.0.0.1:9876';
const children = [];
let session;
let preview;
let previewState = 'starting';
let stopping = false;

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

export function createEditorServer(getSession, onMaterialized = function () {}, getPreviewState = function () { return 'starting'; }) {
  return createServer(async function (request, response) {
    const allowedHosts = ['127.0.0.1:3030', 'localhost:3030'];
    if (!allowedHosts.includes(request.headers.host)) return json(response, 403, { error: 'Unexpected host' });
    try {
      const path = new URL(request.url, origin).pathname;
      if (path === '/api/preview' && request.method === 'GET') return json(response, 200, { state: getPreviewState() });
      if (path === '/api/source' && ['GET', 'PUT'].includes(request.method)) {
        if (!getSession()) return json(response, 503, { error: 'The source cell is starting. Reload shortly.' });
        let result;
        if (request.method === 'PUT') {
          if (request.headers.origin !== `http://${request.headers.host}`) {
            return json(response, 403, { error: 'Cross-origin saves are forbidden' });
          }
          if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
            return json(response, 415, { error: 'Expected application/json' });
          }
          const body = await readJsonBody(new Request(origin + path, {
            method: 'PUT', body: Readable.toWeb(request), duplex: 'half',
          }));
          result = await getSession().save(body);
        } else {
          result = await getSession().load();
        }
        if (result.body.materialized) onMaterialized();
        return json(response, result.status, result.body);
      }
      const files = { '/': ['index.html', 'text/html'], '/editor.js': ['editor.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
      if (request.method !== 'GET' || !files[path]) return json(response, 404, { error: 'Not found' });
      const [file, type] = files[path];
      const content = await readFile(join(app, file));
      response.writeHead(200, {
        'Content-Type': type, 'Cache-Control': 'no-store',
        'Content-Security-Policy': `default-src 'self'; frame-src ${previewUrl}; frame-ancestors 'none'; object-src 'none'; base-uri 'none'`,
      });
      response.end(content);
    } catch (error) {
      if (error instanceof Response) return json(response, error.status, { error: await error.text() });
      json(response, 502, { error: 'The source cell is unavailable. Your unsaved text is still in the editor; reload before retrying an uncertain save.' });
    }
  });
}

async function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(function (done) {
    const timer = setTimeout(function () { child.kill('SIGKILL'); }, 10000);
    child.once('exit', function () { clearTimeout(timer); done(); });
    child.kill('SIGTERM');
  });
}

async function main() {
  const editor = createEditorServer(function () { return session; }, function () {
    if (preview?.connected) preview.send('materialized');
  }, function () { return previewState; });
  async function stop() {
    if (stopping) return;
    stopping = true;
    editor.closeAllConnections();
    await Promise.all([new Promise(function (done) { editor.close(done); }), ...children.map(terminate)]);
  }
  process.on('SIGTERM', function () { stop().then(function () { process.exit(0); }); });
  process.on('SIGINT', function () { stop().then(function () { process.exit(0); }); });

  try {
    await new Promise(function (done, reject) {
      editor.once('error', reject);
      editor.listen(3030, '127.0.0.1', done);
    });
    const portCheck = createServer();
    await new Promise(function (done, reject) {
      portCheck.once('error', reject);
      portCheck.listen(9876, '127.0.0.1', done);
    });
    await new Promise(function (done) { portCheck.close(done); });
    const authority = join(state, 'authority');
    // Keep the disposable project under this package for local dependency resolution.
    const workspace = join(app, '.celld', 'workspace');
    await mkdir(authority, { recursive: true, mode: 0o700 });
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    const varsFile = join(authority, '.dev.vars');
    let token;
    try {
      token = parseEnv(await readFile(varsFile, 'utf8')).SOURCE_TOKEN;
      if (!/^[a-f0-9]{64}$/.test(token ?? '')) throw new Error('Invalid local token');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      token = randomBytes(32).toString('hex');
      await writeFile(varsFile, `SOURCE_TOKEN=${token}\n`, { mode: 0o600, flag: 'wx' });
    }
    await Promise.all(['worker.js', 'protocol.mjs', 'wrangler.json'].map(function (file) {
      return copyFile(join(app, file), join(authority, file));
    }));
    await writeFile(join(workspace, 'package.json'), '{"private":true,"type":"module"}\n');
    // Neither child receives the homelab .env or storage credentials.
    const env = { PATH: process.env.PATH, HOME: process.env.HOME };
    const log = openSync(join(state, 'celld.log'), 'a', 0o600);
    const cell = spawn('celld', ['dev', authority, '--host', '127.0.0.1', '--port', '9876', '--no-watch'], {
      cwd: app, env, stdio: ['ignore', log, log],
    });
    closeSync(log);
    children.push(cell);
    let spawnError;
    cell.on('error', function (error) { spawnError = error; });
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (spawnError || cell.exitCode !== null || cell.signalCode !== null) throw new Error('celld dev exited; inspect .celld/source-poc/celld.log');
      try {
        const health = await fetch(cellUrl + '/health', { signal: AbortSignal.timeout(1000) });
        ready = health.ok && (await health.json()).service === 'slidev-live-source-poc';
      } catch {}
      if (ready) break;
      await delay(200);
    }
    if (!ready) throw new Error('Local cell did not become ready; inspect .celld/source-poc/celld.log');
    session = createSession(cellUrl, token, join(workspace, 'slides.md'));
    const restored = await session.load();
    if (restored.status !== 200 || !restored.body.materialized) throw new Error('Could not restore accepted source into the workspace');
    preview = fork(join(app, 'preview.mjs'), [join(workspace, 'slides.md'), '3031'], {
      cwd: workspace, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    children.push(preview);
    preview.on('message', function (message) {
      previewState = message.type;
      if (message.type === 'ready') console.log('Preview ready: ' + previewUrl);
      if (message.type === 'error') console.error('Preview unavailable; correct the source and save again.');
    });
    preview.on('error', function () { previewState = 'error'; console.error('Preview process failed to start. Restart the PoC.'); });
    preview.once('exit', function () { previewState = 'error'; });
    cell.once('exit', function () {
      if (!stopping) {
        console.error('Local celld stopped; shutting down the PoC.');
        stop().then(function () { process.exit(1); });
      }
    });
    console.log('Editor ready: ' + origin);
    console.log('Local cell only. No homelab service or bucket is used. Ctrl+C stops all three servers.');
  } catch (error) {
    console.error('PoC startup failed: ' + error.message);
    await stop();
    process.exitCode = 1;
  }
}

if (process.argv[1] === import.meta.filename) await main();
