import { createServer, request, STATUS_CODES, validateHeaderName } from 'node:http'
import { isIPv4 } from 'node:net'
import { fileURLToPath } from 'node:url'

function port(value) {
  if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535) throw Error('Invalid preview port')
  return Number(value)
}

function canonicalOrigin(value) {
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== value || url.port === '0') return false
  return url.hostname.startsWith('[') || (url.hostname.length <= 253 && url.hostname.split('.').every(
    label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
}

export function previewOrigin(template, editorOrigin) {
  const suffix = '/{port}/{slide}'
  const origin = template?.slice(0, -suffix.length)
  if (!template?.endsWith(suffix) || !canonicalOrigin(origin) || origin === editorOrigin)
    throw Error('PREVIEW_URL_TEMPLATE requires a distinct canonical HTTP(S) origin followed by /{port}/{slide}')
  return origin
}

// Keep in sync with web.valid_proxy. Proxy mode requires one identity on both paths.
const unsafe = new Set(['host', 'origin', 'cookie', 'authorization', 'referer', 'user-agent', 'accept',
  'content-type', 'content-length', 'connection', 'transfer-encoding', 'accept-language', 'accept-encoding',
  'upgrade', 'sec-websocket-key', 'sec-fetch-site', 'forwarded', 'x-forwarded-for'])
export function config(env) {
  const [host, rawPort, extra] = (env.PREVIEW_PROXY_LISTEN ?? '').split(':')
  const listen = port(rawPort), first = port(env.PREVIEW_PORT_START ?? '3100'), last = port(env.PREVIEW_PORT_END ?? '3119')
  if (extra !== undefined || !isIPv4(host) || first > last || (listen >= first && listen <= last))
    throw Error('Invalid preview listener or port range')
  const identity = (env.TRUST_PROXY_HEADER ?? '').toLowerCase()
  const adhoc = env.ADHOC_USERS === '1'
  if (identity && adhoc) throw Error('ADHOC_USERS=1 and TRUST_PROXY_HEADER are mutually exclusive')
  if (identity) {
    validateHeaderName(env.TRUST_PROXY_HEADER)
    if (unsafe.has(identity)) throw Error('Unsafe identity header')
  } else if (host !== '127.0.0.1' && !adhoc) throw Error('Public preview listener requires TRUST_PROXY_HEADER or ADHOC_USERS=1')
  const origin = env.PREVIEW_ORIGIN
  if (!canonicalOrigin(origin)) throw Error('Invalid PREVIEW_ORIGIN')
  return { host, listen, first, last, identity, origin }
}

export function target(url, { first, last }) {
  const path = url.split('?', 1)[0]
  const match = /^\/([1-9]\d{0,4})(?:\/|$)/.exec(path)
  if (!match || Number(match[1]) < first || Number(match[1]) > last) return
  // Check before URL normalization. Encoded separators or nested escapes must
  // never turn one path segment into a different route in Vite.
  if (/%(?:25|2f|5c)/i.test(path)) return
  let decoded
  try { decoded = decodeURIComponent(path) } catch { return }
  if (/[\\\x00-\x1f\x7f#]/.test(decoded) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(decoded)) return
  return Number(match[1])
}

function reject(socket, status) {
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

const hopByHop = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'])

function connectionOmit(connection) {
  if (!connection) return hopByHop
  const omit = new Set(hopByHop)
  for (const name of connection.split(',')) omit.add(name.trim().toLowerCase())
  return omit
}

function endToEndHeaders(headers) {
  const omit = connectionOmit(headers.connection)
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !omit.has(name)))
}

// Node exposes the original HTTP bytes as Latin-1. Match Blood's UTF-8 parsing.
const utf8 = new TextDecoder('utf-8', { fatal: true })
function validIdentity(values) {
  if (!Array.isArray(values) || values.length !== 1) return false
  let value
  try { value = utf8.decode(Buffer.from(values[0], 'latin1')) } catch { return false }
  return value.trim() !== '' && !/[,\p{Cc}]/u.test(value)
}

function forward(cfg, req, res, head) {
  const ws = head !== undefined
  const fail = status => {
    if (ws) reject(res, status)
    else if (!res.headersSent) res.writeHead(status, { connection: 'close' }).end()
    else res.destroy()
  }
  if (cfg.identity && !validIdentity(req.headersDistinct[cfg.identity])) return fail(401)
  if (ws) {
    const origins = req.headersDistinct.origin
    if (origins?.length !== 1 || origins[0] !== cfg.origin) return fail(403)
  }
  if (req.method !== 'GET' && (ws || req.method !== 'HEAD')) return fail(405)
  if (req.headers['transfer-encoding'] || (req.headers['content-length'] ?? '0') !== '0' ||
      (ws && req.headers.upgrade?.toLowerCase() !== 'websocket')) return fail(400)
  const port = target(req.url, cfg)
  if (!port) return fail(404)

  // Do not pass client credentials, forwarding headers or arbitrary hop-by-hop fields.
  const headers = { host: '127.0.0.1:' + port }
  const names = ws ? ['origin', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions']
    : ['accept', 'accept-encoding', 'if-none-match', 'if-modified-since', 'range', 'sec-fetch-dest']
  const omit = connectionOmit(req.headers.connection)
  for (const name of names) {
    const value = req.headers[name]
    if (value && name !== cfg.identity && !omit.has(name)) headers[name] = value
  }
  if (ws) Object.assign(headers, { connection: 'Upgrade', upgrade: 'websocket' })
  const upstream = request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers, agent: false })
  upstream.setTimeout(30000, () => upstream.destroy())
  upstream.on('error', () => fail(502))
  res.once('close', () => upstream.destroy())
  upstream.once('response', reply => {
    if (ws) {
      reply.destroy()
      return fail(502)
    }
    reply.on('error', () => res.destroy())
    res.writeHead(reply.statusCode, endToEndHeaders(reply.headers))
    reply.pipe(res)
  })
  upstream.once('upgrade', (reply, peer, pending) => {
    if (!ws || reply.headers.upgrade?.toLowerCase() !== 'websocket' || res.destroyed) {
      peer.destroy()
      return fail(502)
    }
    peer.on('error', () => res.destroy())
    peer.once('close', () => res.destroy())
    res.once('close', () => peer.destroy())
    peer.setTimeout(0)
    res.setTimeout(300000, () => res.destroy())
    res.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n')
    const headers = endToEndHeaders(reply.headers)
    for (const name of ['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions'])
      if (headers[name]) res.write(name + ': ' + headers[name] + '\r\n')
    res.write('\r\n')
    if (pending.length) res.write(pending)
    if (head.length) peer.write(head)
    peer.pipe(res).pipe(peer)
  })
  upstream.end()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = config(process.env)
  const sockets = new Set()
  const server = createServer({ headersTimeout: 10000, requestTimeout: 30000, connectionsCheckingInterval: 1000 },
    (req, res) => forward(cfg, req, res))
  // Keep the byte limit, but never silently truncate duplicate identity/origin headers.
  server.maxHeadersCount = 0
  server.setTimeout(60000)
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (req, socket, head) => forward(cfg, req, socket, head))
  server.on('connect', (_, socket) => reject(socket, 405))
  function stop() {
    server.close()
    for (const socket of sockets) socket.destroy()
  }
  process.on('SIGTERM', stop).on('SIGINT', stop)
  server.listen(cfg.listen, cfg.host)
}
