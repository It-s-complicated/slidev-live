// One path-style S3 request. Keep the exact UTF-8 snapshot bytes (including u64s).
import { createHash, createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

const hash = data => createHash('sha256').update(data).digest('hex')
const mac = (key, data) => createHmac('sha256', key).update(data).digest()
const escapePart = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
const validTag = tag => /^"[^"\s]+"$/.test(tag)

async function request({ op, key, body, expected }) {
  const { S3_ENDPOINT, CELLD_BUCKET, AWS_REGION: region, AWS_ACCESS_KEY_ID: access,
    AWS_SECRET_ACCESS_KEY: secret, AWS_SESSION_TOKEN: token } = process.env
  const url = new URL(S3_ENDPOINT), bucket = new URL(CELLD_BUCKET)
  if (!region || !access || !secret || !['https:', 'http:'].includes(url.protocol)
      || bucket.protocol !== 's3:' || !bucket.hostname || bucket.port
      || [url, bucket].some(u => u.username || u.password || u.search || u.hash)) throw Error()
  const latest = op === 'get_latest' || op === 'put_latest'
  if (!latest && op !== 'get_snapshot' && op !== 'put_snapshot') throw Error()
  if (!/^presentations\/[a-z0-9][a-z0-9-]{0,62}\/(latest|[A-Za-z0-9][\w-]{0,79}\/\d+-\d+)$/.test(key)
      || latest !== key.endsWith('/latest')) throw Error()
  const path = [decodeURIComponent(url.pathname), bucket.hostname, decodeURIComponent(bucket.pathname), key]
    .flatMap(p => p.split('/')).filter(Boolean)
  if (path.some(p => p === '.' || p === '..')) throw Error()
  url.pathname = '/' + path.map(escapePart).join('/')
  const method = op.startsWith('put') ? 'PUT' : 'GET'
  const time = new Date().toISOString().replace(/[-:]|\.\d{3}/g, ''), day = time.slice(0, 8)
  const headers = { host: url.host, 'x-amz-date': time, 'x-amz-content-sha256': hash(body) }
  if (token) headers['x-amz-security-token'] = token
  if (method === 'PUT') {
    if (expected == null) headers['if-none-match'] = '*'
    else if (latest && validTag(expected)) headers['if-match'] = expected
    else throw Error()
  }
  const names = Object.keys(headers).sort()
  const canonical = names.map(k => k + ':' + headers[k] + '\n').join('')
  const digest = hash([method, url.pathname, '', canonical, names.join(';'), hash(body)].join('\n'))
  const scope = [day, region, 's3', 'aws4_request']
  const signingKey = scope.reduce(mac, 'AWS4' + secret)
  const signature = mac(signingKey, ['AWS4-HMAC-SHA256', time, scope.join('/'), digest].join('\n')).toString('hex')
  headers.authorization = 'AWS4-HMAC-SHA256 Credential=' + access + '/' + scope.join('/') +
    ', SignedHeaders=' + names.join(';') + ', Signature=' + signature
  const res = await fetch(url, { method, headers, body: method === 'PUT' ? Buffer.from(body) : undefined,
    redirect: 'error', signal: AbortSignal.timeout(10000) })
  if (res.status === 412) return { status: 'PreconditionFailed' }
  if (res.status === 404 && method === 'GET') return { status: 'NotFound' }
  if (![200, 201, 204].includes(res.status)) return { status: 'Unavailable' }
  const etag = res.headers.get('etag') ?? ''
  if (latest && !validTag(etag)) return { status: 'Corrupt' }
  if (method === 'PUT') return { status: 'Ok', etag }
  const chunks = []
  let size = 0
  for await (const chunk of res.body ?? []) {
    if ((size += chunk.length) > (latest ? 4096 : 4194304)) return { status: 'Corrupt' }
    chunks.push(chunk)
  }
  try {
    const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
    JSON.parse(body) // The Blood adapter checks pointer fields and snapshot integrity.
    return { status: 'Ok', body, etag }
  } catch { return { status: 'Corrupt' } }
}

try { console.log(JSON.stringify(await request(JSON.parse(readFileSync(0, 'utf8'))))) }
catch { console.log('{"status":"Unavailable"}') }
