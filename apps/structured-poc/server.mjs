import { fork, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { build } from 'esbuild';
import { createGateway } from './gateway.mjs';
import { materialize } from './projection.mjs';
import { createDraftSession } from './session.mjs';

const app = import.meta.dirname, state = resolve(app, '../../.celld/structured-poc');
const workspace = join(app, '.celld/workspace'), children = [];
let session, preview, stopping = false, poll;
const gateway = createGateway(() => session);
async function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(done => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    child.once('exit', () => { clearTimeout(timer); done(); }); child.kill('SIGTERM');
  });
}
async function stop() {
  if (stopping) return; stopping = true; clearInterval(poll);
  gateway.server.closeAllConnections();
  await Promise.all([new Promise(done => gateway.server.close(done)), ...children.map(terminate)]);
}
function supervise(child, label) {
  children.push(child);
  child.once('error', error => { console.error(`${label}: ${error.message}`); stop().then(() => { process.exitCode = 1; }); });
  child.once('exit', () => {
    if (!stopping) { console.error(`${label} exited; stopping structured PoC.`); stop().then(() => { process.exitCode = 1; }); }
  });
  return child;
}
export async function main() {
  process.on('SIGTERM', () => stop().then(() => process.exit(0)));
  process.on('SIGINT', () => stop().then(() => process.exit(0)));
  try {
    for (const port of [3040, 3041, 3042, 9877]) {
      const probe = createServer();
      await new Promise((done, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', done); });
      await new Promise(done => probe.close(done));
    }
    const authority = join(state, 'authority');
    await mkdir(authority, { recursive: true, mode: 0o700 });
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    const vars = join(authority, '.dev.vars'); let token;
    try {
      token = parseEnv(await readFile(vars, 'utf8')).STRUCTURED_TOKEN;
      if (!/^[a-f0-9]{64}$/.test(token ?? '')) throw new Error('Invalid local token');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      token = randomBytes(32).toString('hex');
      await writeFile(vars, `STRUCTURED_TOKEN=${token}\n`, { mode: 0o600, flag: 'wx' });
    }
    await build({ entryPoints: [join(app, 'worker.js')], outfile: join(authority, 'worker.js'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'warning' });
    await copyFile(join(app, 'wrangler.json'), join(authority, 'wrangler.json'));
    // No root .env or homelab credentials are forwarded to any child.
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'development' };
    const log = openSync(join(state, 'celld.log'), 'a', 0o600);
    const cell = supervise(spawn('celld', ['dev', authority, '--host', '127.0.0.1', '--port', '9877', '--no-watch'], { cwd: app, env, stdio: ['ignore', log, log] }), 'celld');
    closeSync(log);
    let ready = false;
    for (let i = 0; i < 100 && !stopping; i++) {
      if (cell.exitCode !== null || cell.signalCode !== null) break;
      try { const res = await fetch('http://127.0.0.1:9877/health', { signal: AbortSignal.timeout(1000) }); ready = res.ok && (await res.json()).service === 'slidev-live-structured-poc'; } catch {}
      if (ready) break; await delay(200);
    }
    if (!ready) throw new Error('Cell did not start; inspect .celld/structured-poc/celld.log');
    session = createDraftSession('http://127.0.0.1:9877', token, async document => {
      await materialize(document, workspace);
      if (preview?.connected) preview.send('materialized');
    }, gateway.publish);
    const restored = await session.load();
    if (restored.status !== 200) throw new Error(`Cannot restore draft: ${JSON.stringify(restored.body)}`);
    preview = fork(join(app, 'preview.mjs'), [join(workspace, 'slides.md')], { cwd: workspace, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    children.push(preview);
    preview.on('message', message => session.preview(message.type));
    preview.on('error', error => { session.preview('error'); console.error('Preview process failed:', error.message); });
    preview.once('exit', () => { if (!stopping) session.preview('error'); });
    await new Promise((done, reject) => { gateway.server.once('error', reject); gateway.server.listen(3042, '127.0.0.1', done); });
    supervise(spawn(process.execPath, [join(app, 'node_modules/nuxt/bin/nuxt.mjs'), 'dev', '--host', '127.0.0.1', '--port', '3040'], { cwd: app, env, stdio: 'inherit' }), 'Nuxt');
    let polling = false, unavailable = false;
    poll = setInterval(async () => {
      if (polling) return; polling = true;
      try {
        const result = await session.load();
        if (result.status !== 200) throw new Error(result.body.error || 'Authority rejected sync');
        if (unavailable) gateway.publish(session.current());
        unavailable = false;
      } catch (error) { unavailable = true; gateway.publish({ unavailable: true, error: error.message }); }
      finally { polling = false; }
    }, 750);
    console.log('Structured editor: http://127.0.0.1:3040 · shared preview :3041 · local cell :9877');
    console.log('PoC 1 and the live fleet are untouched. Ctrl+C stops all structured PoC processes.');
  } catch (error) { console.error('Structured startup failed:', error.message); await stop(); process.exitCode = 1; }
}
if (process.argv[1] === import.meta.filename) await main();
