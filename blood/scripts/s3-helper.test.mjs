import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { buffer, text } from 'node:stream/consumers'

async function runHelper(env, call) {
  const child = spawn(process.execPath, ['s3-helper.mjs'], { env, cwd: import.meta.dirname })
  child.stdin.end(JSON.stringify(call))
  const [stdout, stderr, [exit]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')])
  assert.equal(exit, 0)
  return { reply: JSON.parse(stdout), stderr }
}

test('only signed object requests, immutable snapshots and ETag compare-and-swap', async t => {
  const objects = new Map(), requests = []
  const server = createServer(async (req, res) => {
    requests.push(req)
    if (requests.length === 12) return res.writeHead(503).end()
    const old = objects.get(req.url)
    if (req.method === 'GET') {
      if (!old) return res.writeHead(404).end()
      return res.writeHead(200, { etag: old.etag }).end(old.body)
    }
    const body = await buffer(req)
    if (old ? req.headers['if-match'] !== old.etag : req.headers['if-none-match'] !== '*')
      return res.writeHead(412).end()
    const etag = '"' + requests.length + '"'
    objects.set(req.url, { body, etag })
    res.writeHead(200, { etag }).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const env = { S3_ENDPOINT: 'http://127.0.0.1:' + server.address().port, CELLD_BUCKET: 's3://bucket/private',
    AWS_REGION: 'test', AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test' }
  const call = async (op, body = '', expected = null, key = 'presentations/demo/' +
    (op.endsWith('latest') ? 'latest' : 'gen/1-123')) => {
    const { reply, stderr } = await runHelper(env, { op, body, expected, key })
    if (reply.status !== 'Unavailable') assert.equal(stderr, '')
    return reply
  }
  assert.equal((await call('get_latest')).status, 'NotFound')
  const data = '{"large":18446744073709551615}'
  assert.equal((await call('put_snapshot', data)).status, 'Ok')
  assert.equal((await call('put_snapshot', '{}')).status, 'PreconditionFailed')
  assert.equal((await call('get_snapshot')).body, data)
  const first = await call('put_latest', '{"rev":1}')
  assert.equal((await call('get_latest')).etag, first.etag)
  assert.equal((await call('put_latest', '{}')).status, 'PreconditionFailed')
  assert.equal((await call('put_latest', '{"rev":2}', first.etag)).status, 'Ok')
  assert.equal((await call('put_latest', '{}', first.etag)).status, 'PreconditionFailed')
  assert.equal((await call('get_latest')).body, '{"rev":2}')
  objects.get('/bucket/private/presentations/demo/latest').body = '{'
  assert.equal((await call('get_latest')).status, 'Corrupt')
  assert.equal((await call('get_latest', '', null, '../latest')).status, 'Unavailable')
  assert.equal((await call('get_latest')).status, 'Unavailable')
  assert.equal(requests.length, 12)
  const asset = 'presentations/demo/builds/pub-1-r1-ggen/assets/modules/font.woff2'
  const ready = 'presentations/demo/ready.json'
  const bytes = Buffer.from([255, 0, 123, 80]).toString('base64')
  const pointer = Buffer.from('{"pub_id":"pub-1-r1-ggen"}').toString('base64')
  assert.equal((await call('get_artifact', '', null, ready)).status, 'NotFound')
  assert.equal((await call('put_artifact', bytes, null, asset)).status, 'Ok')
  assert.equal((await call('put_artifact', bytes, null, asset)).status, 'PreconditionFailed')
  assert.equal((await call('get_artifact', '', null, asset)).body, bytes)
  assert.equal((await call('put_artifact', bytes, '"14"', asset)).status, 'Unavailable')
  assert.equal((await call('get_artifact', '', null, asset + '/../bad')).status, 'Unavailable')
  const tag = (await call('put_artifact', pointer, null, ready)).etag
  assert.equal((await call('put_artifact', pointer, null, ready)).status, 'PreconditionFailed')
  assert.equal((await call('put_artifact', pointer, tag, ready)).status, 'Ok')
  assert.equal((await call('put_artifact', pointer, tag, ready)).status, 'PreconditionFailed')
  assert.equal((await call('get_artifact', '', null, ready)).body, pointer)
  const branched = asset.replace('ggen/', 'ggen~18446744073709551615/')
  assert.equal((await call('put_artifact', bytes, null, branched)).status, 'Ok')
  assert.equal((await call('get_artifact', '', null, branched)).body, bytes)
  assert.equal((await call('get_artifact', '', null, asset.replace('ggen/', 'ggen~01/'))).status, 'Unavailable')
  assert.equal(requests.length, 23)
  for (const req of requests) {
    assert.equal(req.headers.host, new URL(env.S3_ENDPOINT).host)
    assert.match(req.url, /^\/bucket\/private\/presentations\/demo\/(latest|gen\/1-123|ready\.json|builds\/pub-1-r1-ggen(?:~18446744073709551615)?\/assets\/modules\/font\.woff2)$/)
    assert.match(req.headers.authorization, /^AWS4-HMAC-SHA256 Credential=test\/.+\/test\/s3\/aws4_request, SignedHeaders=.*Signature=[0-9a-f]{64}$/)
  }
})

const config = { CELLD_BUCKET: 's3://private-bucket/blood-live/', AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'private-access', AWS_SECRET_ACCESS_KEY: 'private-secret', AWS_SESSION_TOKEN: 'private-token' }
const latest = { op: 'get_latest', key: 'presentations/private-deck/latest', body: '' }

test('only an absent object looks like a missing deck or publication', async t => {
  let code = 'NoSuchBucket'
  const server = createServer((req, res) => {
    req.resume()
    res.writeHead(404, { 'Content-Type': 'application/xml' })
    res.write('<?xml version="1.0"?><Error><Co')
    res.end('de>' + code + '</Code><Message>private storage details</Message></Error>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const env = { ...config, S3_ENDPOINT: 'http://127.0.0.1:' + server.address().port }
  for (const op of ['get_latest', 'get_artifact', 'put_snapshot']) {
    const suffix = { get_latest: 'latest', get_artifact: 'ready.json', put_snapshot: 'gen/1-123' }[op]
    const { reply, stderr } = await runHelper(env, { op, body: '', key: 'presentations/demo/' + suffix })
    assert.deepEqual(reply, { status: 'MissingBucket' })
    assert.equal(stderr, 's3-helper ' + JSON.stringify({ op, status: 404, code }) + '\n')
  }
  code = 'NoSuchKey'
  assert.deepEqual(await runHelper(env, latest), { reply: { status: 'NotFound' }, stderr: '' })
  code = 'Unexpected'
  assert.deepEqual((await runHelper(env, latest)).reply, { status: 'Unavailable' })
})

test('HTTP diagnostics expose only status and a safe S3 code from the first 4 KiB', async t => {
  let status, body
  const server = createServer((req, res) => {
    assert.equal(req.url, '/storage/private-bucket/blood-live/' + latest.key)
    if (status === 307) res.setHeader('location', '/private-redirect')
    if (status === 200) res.setHeader('etag', 'private-invalid-tag')
    res.writeHead(status).end(body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const env = { ...config, S3_ENDPOINT: 'http://127.0.0.1:' + server.address().port + '/storage/' }
  const message = '<Message>' + JSON.stringify({ env, latest }) + '</Message>'
  for (const [http, xml, code, op = 'get_latest'] of [
    [403, '<Code>SignatureDoesNotMatch</Code>', 'SignatureDoesNotMatch'],
    [503, '<Code>SlowDownRead</Code>', 'SlowDownRead', 'put_latest'],
    [404, '<Code>NoSuchBucket</Code>', 'NoSuchBucket', 'put_latest'],
    [400, '<Code>unsafe\nprivate-secret</Code>'],
    [403, '<Code>private-secret</Code>'],
    [403, '<Code>private-bucket</Code>'],
    [500, 'x'.repeat(4096) + '<Code>TooLate</Code>'],
    [307, '<Code>TemporaryRedirect</Code>', 'TemporaryRedirect'],
    [200, '', 'InvalidEtag'],
  ]) {
    status = http
    body = '<Error>' + xml + message + '</Error>'
    const { reply, stderr } = await runHelper(env, { ...latest, op })
    assert.deepEqual(reply, { status: http === 200 ? 'Corrupt' : code === 'NoSuchBucket' ? 'MissingBucket' : 'Unavailable' })
    assert.equal(stderr, 's3-helper ' + JSON.stringify({ op, status: http, code }) + '\n')
  }
})

test('config and network diagnostics omit input, credentials and exception details', async () => {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port
  await new Promise(resolve => server.close(resolve))
  for (const [S3_ENDPOINT, call, op, stage, error] of [
    ['private-invalid-url', latest, 'get_latest', 'config', 'ERR_INVALID_URL'],
    [endpoint, { ...latest, op: 'private-secret' }, 'unknown', 'config', 'Error'],
    [endpoint, latest, 'get_latest', 'fetch', 'ECONNREFUSED'],
  ]) {
    const { reply, stderr } = await runHelper({ ...config, S3_ENDPOINT }, call)
    assert.deepEqual(reply, { status: 'Unavailable' })
    assert.equal(stderr, 's3-helper ' + JSON.stringify({ op, stage, error }) + '\n')
  }
})
