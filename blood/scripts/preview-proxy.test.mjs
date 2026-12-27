import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { config, previewOrigin, target } from './preview-proxy.mjs'

const host = '127.0.0.1'
const origin = 'https://preview.example'
const editor = 'https://editor.example'
const local = { PREVIEW_PROXY_LISTEN: host + ':3041', PREVIEW_ORIGIN: origin }
test('proxy templates require a canonical preview origin and exact port and slide path', () => {
  const suffix = '/{port}/{slide}'
  for (const valid of [origin, 'http://127.0.0.1:3041', 'https://[::1]:8443'])
    assert.equal(previewOrigin(valid + suffix, editor), valid)
  for (const invalid of [editor, 'ftp://example', 'https://Preview.example', 'https://preview.example:443',
    'https://user@preview.example', 'http://x:0', 'http://x..y', 'http://{port}.example', origin + '/extra',
    origin + '?q=', origin + '#', origin + '/..'])
    assert.throws(() => previewOrigin(invalid + suffix, editor), /PREVIEW_URL_TEMPLATE/)
  for (const template of [undefined, '', origin, origin + '/{slide}', origin + suffix + '/', origin + suffix + '?x'])
    assert.throws(() => previewOrigin(template, editor), /PREVIEW_URL_TEMPLATE/)
})
test('only canonical, bounded routes and safe identity headers', () => {
  const cfg = config(local)
  assert.equal(target('/3100', cfg), 3100)
  assert.equal(target('/3119/?token=x', cfg), 3119)
  for (const path of ['/', '/3099', '/3120/', '/3100a', '//3100/', '/03100/', '/+3100/', '/3100/..',
    '/3100/./x', '/3100/.%2E/file', '/3100/%252e%252e/', '/3100/%2f..', '/3100/%5c', '/3100/\\x', '/3100/%'])
    assert.equal(target(path, cfg), undefined, path)
  for (const header of ['a b', 'Host', 'origin', 'Cookie', 'Authorization', 'Referer', 'User-Agent', 'Accept',
    'content-type', 'Content-Length', 'Connection', 'Transfer-Encoding', 'accept-language', 'accept-encoding',
    'Upgrade', 'Sec-WebSocket-Key', 'Sec-Fetch-Site', 'Forwarded', 'X-Forwarded-For'])
    assert.throws(() => config({ ...local, TRUST_PROXY_HEADER: header }))
  for (const addr of ['0.0.0.0:3041', '127.0.0.1:3100', '127.0.0.1:65536', 'localhost:', '127.0.0.1:01'])
    assert.throws(() => config({ ...local, PREVIEW_PROXY_LISTEN: addr }))
})

test('public preview needs one explicit mode, never both', () => {
  const exposed = { ...local, PREVIEW_PROXY_LISTEN: '0.0.0.0:3041' }
  for (const ADHOC_USERS of [undefined, '0', 'true'])
    assert.throws(() => config({ ...exposed, ADHOC_USERS }), /TRUST_PROXY_HEADER/)
  assert.equal(config({ ...exposed, ADHOC_USERS: '1' }).identity, '')
  for (const base of [local, exposed])
    assert.throws(() => config({ ...base, ADHOC_USERS: '1', TRUST_PROXY_HEADER: 'X-User' }), /mutually exclusive/)
})

async function listen(server) {
  server.listen(0, host)
  await once(server, 'listening')
  return server.address().port
}

for (const mode of ['proxy', 'adhoc'])
  test(mode + ' HTTP and WebSocket routing, upstream loss and shutdown', { timeout: 15000 }, t => exercise(t, mode))

async function exercise(t, mode) {
  const adhoc = mode === 'adhoc'
  const upstream = createServer((req, res) => {
    res.writeHead(200, {
      connection: 'keep-alive, X-Private, X-Other', 'keep-alive': 'timeout=777', 'x-private': 'secret',
      'x-other': 'secret', 'proxy-authenticate': 'Basic', 'proxy-connection': 'close', upgrade: 'test',
      'content-type': 'application/json', etag: '"ok"',
    })
    res.end(JSON.stringify({ url: req.url, headers: req.headers }))
  })
  const port = await listen(upstream)
  const route = '/' + port + '/?x=1'
  const reservation = createServer(), proxy = await listen(reservation)
  await new Promise(resolve => reservation.close(resolve))
  const child = spawn(process.execPath, ['preview-proxy.mjs'], { cwd: import.meta.dirname, env: {
    PREVIEW_PROXY_LISTEN: (adhoc ? '0.0.0.0' : host) + ':' + proxy, PREVIEW_PORT_START: String(port), PREVIEW_PORT_END: String(port),
    ...(adhoc ? { ADHOC_USERS: '1' } : { TRUST_PROXY_HEADER: 'X-User' }), PREVIEW_ORIGIN: origin,
  }, stdio: 'inherit' })
  const exit = once(child, 'exit')
  t.after(async () => {
    child.kill()
    await exit
    upstream.closeAllConnections()
    upstream.close()
  })
  const auth = adhoc ? {} : { 'X-User': 'tester' }
  function get(path, headers = auth, method = 'GET') {
    return new Promise((resolve, reject) => {
      request({ host, port: proxy, method, path, headers, agent: false }, res => {
        let body = ''
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }))
      }).on('error', reject).end()
    })
  }
  for (let i = 0; i < 100; i++) {
    if (await get(route, {}).catch(() => null)) break
    await sleep(20)
  }
  if (!adhoc) for (const headers of [{}, { 'X-User': ' ' }, { 'X-User': ['one', 'two'] }, { 'X-User': 'alice, bob' },
    { 'X-User': 'alice\tbob' }])
    assert.equal((await get(route, headers)).status, 401)
  assert.equal((await get(route, auth, 'POST')).status, 405)
  assert.equal((await get('/' + (port + 1))).status, 404)
  assert.equal((await get('/' + port + '/%2e./file')).status, 404)
  const hop = await get(route, { ...auth, connection: 'close, Range', range: 'bytes=0-9' })
  assert.equal(JSON.parse(hop.body).headers.range, undefined)
  const head = await get(route, auth, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.body, '')
  const http = { accept: 'text/html', 'accept-encoding': 'gzip', 'if-none-match': '"abc"',
    'if-modified-since': 'Thu, 01 Jan 1970 00:00:00 GMT', range: 'bytes=0-9', 'sec-fetch-dest': 'iframe' }
  const privateHeaders = { cookie: 'a=b', authorization: 'Bearer secret', forwarded: 'for=client',
    'x-forwarded-for': 'client', 'x-arbitrary': 'secret' }
  const reply = await get(route, { ...auth, ...http, ...privateHeaders, host: 'preview.example' })
  assert.equal(reply.headers.etag, '"ok"')
  assert.equal(reply.headers['content-type'], 'application/json')
  for (const name of ['x-private', 'x-other', 'proxy-authenticate', 'proxy-connection', 'upgrade', 'keep-alive'])
    assert.equal(reply.headers[name], undefined, name)
  assert.equal(reply.headers.connection, 'close')
  const result = JSON.parse(reply.body)
  assert.equal(result.url, route)
  assert.equal(result.headers.host, host + ':' + port)
  for (const [name, value] of Object.entries(http)) assert.equal(result.headers[name], value, name)
  for (const name of ['x-user', ...Object.keys(privateHeaders)]) assert.equal(result.headers[name], undefined, name)

  const ws = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    'sec-websocket-version': '13', 'sec-websocket-protocol': 'vite-hmr', 'sec-websocket-extensions': 'permessage-deflate' }
  async function upgrade(path, identity = adhoc ? '' : 'X-User: tester\r\n', origins = [origin]) {
    const socket = connect(proxy, host)
    t.after(() => socket.destroy())
    const fields = Object.entries({ ...ws, ...privateHeaders }).map(([k, v]) => k + ': ' + v)
    for (const value of origins) fields.push('Origin: ' + value)
    socket.write(`GET ${path} HTTP/1.1\r\nHost: preview.example\r\n${fields.join('\r\n')}\r\n${identity}\r\n`)
    let data = ''
    while (!data.includes('\r\n\r\n')) data += (await once(socket, 'data'))[0]
    return { socket, status: Number(data.split(' ')[1]), data }
  }
  if (!adhoc) {
    assert.equal((await upgrade(route, '')).status, 401)
    assert.equal((await upgrade(route, 'X-User:  \r\n')).status, 401)
    assert.equal((await upgrade(route, 'X-User: alice, bob\r\n')).status, 401)
    assert.equal((await upgrade(route, 'X-User: alice\u0085bob\r\n')).status, 401)
  }
  for (const origins of [[], ['https://wrong.example'], [origin, origin], [origin, editor], [editor]])
    assert.equal((await upgrade(route, undefined, origins)).status, 403, JSON.stringify(origins))
  assert.equal((await upgrade('/' + (port + 1))).status, 404)
  let received
  upstream.on('upgrade', (req, socket) => {
    received = req
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
      'Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\nSec-WebSocket-Protocol: vite-hmr\r\nX-Private: secret\r\n\r\n')
    socket.pipe(socket)
  })
  const { status, socket, data } = await upgrade(route)
  assert.equal(status, 101)
  assert.match(data, /sec-websocket-accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/i)
  assert.match(data, /sec-websocket-protocol: vite-hmr/i)
  assert.doesNotMatch(data, /x-private/i)
  assert.equal(received.url, route)
  assert.equal(received.headers.host, host + ':' + port)
  for (const [name, value] of Object.entries({ ...ws, origin })) assert.equal(received.headers[name], value, name)
  for (const name of ['x-user', ...Object.keys(privateHeaders)]) assert.equal(received.headers[name], undefined, name)
  socket.write('echo')
  assert.equal((await once(socket, 'data'))[0].toString(), 'echo')
  upstream.close()
  assert.equal((await get(route)).status, 502)
  assert.equal((await upgrade(route)).status, 502)
  const closed = once(socket, 'close')
  child.kill('SIGTERM')
  assert.deepEqual(await exit, [0, null])
  await closed
}
