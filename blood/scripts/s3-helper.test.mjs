import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { text } from 'node:stream/consumers'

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
    const body = await text(req)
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
    const child = spawn(process.execPath, ['scripts/s3-helper.mjs'], { env })
    child.stdin.end(JSON.stringify({ op, body, expected, key }))
    return JSON.parse(await text(child.stdout))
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
  for (const req of requests) {
    assert.match(req.url, /^\/bucket\/private\/presentations\/demo\/(latest|gen\/1-123)$/)
    assert.match(req.headers.authorization, /^AWS4-HMAC-SHA256 Credential=test\/.+\/test\/s3\/aws4_request, SignedHeaders=.*Signature=[0-9a-f]{64}$/)
  }
})
