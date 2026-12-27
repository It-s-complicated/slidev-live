// One path-style S3 request. Keep the exact UTF-8 snapshot bytes (including u64s).
import { createHash, createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

const hash = data => createHash('sha256').update(data).digest('hex')
const mac = (key, data) => createHmac('sha256', key).update(data).digest()
const escapePart = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
const validTag = tag => /^"[^"\s]+"$/.test(tag)

// One call per process. Never include request data, exception messages or stacks.
const context = { op: 'unknown', stage: 'config' }
const diagnostic = fields => console.error('s3-helper ' + JSON.stringify({ op: context.op, ...fields }))

async function s3Error(res) {
  const prefix = Buffer.alloc(4096)
  let size = 0
  try {
    for await (const chunk of res.body ?? []) {
      const part = chunk.subarray(0, prefix.length - size)
      prefix.set(part, size)
      size += part.length
      if (size === prefix.length) break
    }
  } catch { return {} } // A failed read is not an empty 404.
  const code = prefix.toString('utf8', 0, size).match(/<Code>\s*([A-Za-z0-9._-]{1,64})\s*<\/Code>/)?.[1]
  return { code, empty: size === 0 }
}

async function request({ op, key, body, expected }) {
  const latest = op === 'get_latest' || op === 'put_latest'
  const artifact = op === 'get_artifact' || op === 'put_artifact'
  if (!latest && !artifact && op !== 'get_snapshot' && op !== 'put_snapshot') throw Error()
  context.op = op
  const { S3_ENDPOINT, CELLD_BUCKET, AWS_REGION: region, AWS_ACCESS_KEY_ID: access,
    AWS_SECRET_ACCESS_KEY: secret, AWS_SESSION_TOKEN: token } = process.env
  const url = new URL(S3_ENDPOINT), bucket = new URL(CELLD_BUCKET)
  if (!region || !access || !secret || !['https:', 'http:'].includes(url.protocol)
      || bucket.protocol !== 's3:' || !bucket.hostname || bucket.port
      || [url, bucket].some(u => u.username || u.password || u.search || u.hash)) throw Error()
  const ready = artifact && key.endsWith('/ready.json') && key.split('/').length === 3
  if (!/^presentations\/[a-z0-9][a-z0-9-]{0,62}\//.test(key)) throw Error()
  const suffix = key.split('/').slice(2).join('/')
  if (artifact) {
    const file = /^builds\/pub-[1-9]\d*-r[1-9]\d*-g[A-Za-z0-9][\w-]{0,79}(?:~(?:0|[1-9]\d{0,19}))?\/([\w-][\w.-]*(?:\/[\w-][\w.-]*)*)$/.exec(suffix)
    if (!ready && (!file || file[1].length > 240 || suffix.includes('..'))) throw Error()
    const bytes = Buffer.from(body, 'base64')
    if (bytes.length > (ready ? 4096 : 8388608) || bytes.toString('base64') !== body) throw Error()
    body = bytes
  } else if (latest ? suffix !== 'latest' : !/^[A-Za-z0-9][\w-]{0,79}\/\d+-\d+$/.test(suffix)) throw Error()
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
    else if ((latest || ready) && validTag(expected)) headers['if-match'] = expected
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
  context.stage = 'fetch'
  const res = await fetch(url, { method, headers, body: method === 'PUT' ? Buffer.from(body) : undefined,
    redirect: 'manual', signal: AbortSignal.timeout(10000) })
  if (res.status === 412) return { status: 'PreconditionFailed' }
  if (![200, 201, 204].includes(res.status)) {
    const { code, empty } = await s3Error(res)
    // NotFound lets the editor create a new deck. A missing bucket or an
    // unexpected gateway error gives no information about the object itself.
    if (res.status === 404 && method === 'GET' && (empty || code === 'NoSuchKey' || code === 'NotFound'))
      return { status: 'NotFound' }
    // Even a syntactically valid code could echo a credential or host name.
    const reflected = [access, secret, token, url.hostname, bucket.hostname].some(value => value && code?.includes(value))
    diagnostic({ status: res.status, code: reflected ? undefined : code })
    return { status: res.status === 404 && code === 'NoSuchBucket' ? 'MissingBucket' : 'Unavailable' }
  }
  const etag = res.headers.get('etag') ?? ''
  if ((latest || ready) && !validTag(etag)) {
    diagnostic({ status: res.status, code: 'InvalidEtag' })
    return { status: 'Corrupt' }
  }
  if (method === 'PUT') return { status: 'Ok', etag }
  const chunks = []
  let size = 0
  for await (const chunk of res.body ?? []) {
    if ((size += chunk.length) > (latest || ready ? 4096 : artifact ? 8388608 : 16777216)) return { status: 'Corrupt' }
    chunks.push(chunk)
  }
  if (artifact) return { status: 'Ok', body: Buffer.concat(chunks).toString('base64'), etag }
  try {
    const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
    JSON.parse(body) // The Blood adapter checks pointer fields and snapshot integrity.
    return { status: 'Ok', body, etag }
  } catch { return { status: 'Corrupt' } }
}

try { console.log(JSON.stringify(await request(JSON.parse(readFileSync(0, 'utf8'))))) }
catch (err) {
  const error = [err?.cause?.code, err?.code, err?.name].find(value =>
    typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value))
  diagnostic({ stage: context.stage, error: error ?? 'Error' })
  console.log('{"status":"Unavailable"}')
}
