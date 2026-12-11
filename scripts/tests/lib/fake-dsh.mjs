// 模拟 DSH 网页服务（dsh web）里与远程操控有关的行为，供 e2e-remote.mjs 使用：
//   - GET /?token=… 返回 303 和只认 127.0.0.1:端口 的登录 Cookie
//   - /api 只接受 Host 是本机、Origin（有的话）也是本机、Cookie 正确、不是跨站的请求
//   - WebSocket /api/remote.mux 回显消息（包括超过 256KB、要切段转发的长消息）；/api/stream、/api/events 分几次慢慢返回，检查是否边收边显示
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { ROOT } from '../../lib/version.mjs'

const require = createRequire(join(ROOT, 'desktop', 'package.json'))
const { WebSocketServer } = require('ws')

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fake DSH</title><link rel="stylesheet" href="assets/app.css"></head>
<body><h1>Fake DSH workbench</h1>
<p id="api">api: …</p><p id="ws">ws: …</p><p id="stream">stream: …</p><p id="events">events: …</p><p id="upload">upload: …</p><p id="big">big: …</p>
<script>
const show = (id, text) => { document.getElementById(id).textContent = id + ': ' + text }
fetch('api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'hello' }) })
  .then((r) => r.json()).then((j) => show('api', j.reply)).catch((e) => show('api', 'failed ' + e))
const ws = new WebSocket(new URL('api/remote.mux', location.href.replace(/^http/, 'ws')), ['dsh.mux'])
// 和 DSH 打开长的旧会话时一样：一条约 750KB、带中文的 JSON，手机发出去、DSH 回显回来，都必须是完整的一条
const big = JSON.stringify({ type: 'item', streamId: 1, value: '鱼'.repeat(250000) })
let bigCount = 0
ws.onopen = () => { ws.send('ping-from-phone'); ws.send(big) }
ws.onmessage = (e) => {
  if (typeof e.data === 'string' && e.data.length > 1000) {
    bigCount += 1
    let ok = e.data === 'echo:' + big
    try { JSON.parse(e.data.slice(5)) } catch { ok = false }
    show('big', (ok ? 'ok ' : 'mismatch ') + e.data.length + ' x' + bigCount)
  } else {
    show('ws', e.data + ' [' + ws.protocol + ']')
  }
}
ws.onclose = (e) => show('ws', 'closed ' + e.code)
;(async () => {
  const start = performance.now()
  const response = await fetch('api/stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = '', first = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!first) first = performance.now() - start
    text += decoder.decode(value, { stream: true })
  }
  window.__stream = { text, first, total: performance.now() - start }
  show('stream', text)
})().catch((e) => show('stream', 'failed ' + e))
;(() => {
  const events = new EventSource('api/events')
  const got = []
  events.onmessage = (e) => { got.push(e.data); show('events', got.join(',')); if (got.length === 3) events.close() }
})()
;(async () => {
  const body = new Uint8Array(1024 * 1024 + 123)
  for (let i = 0; i < body.length; i++) body[i] = (i * 31) & 255
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', body)), (b) => b.toString(16).padStart(2, '0')).join('')
  const r = await fetch('api/upload', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body })
  const j = await r.json()
  show('upload', j.length === body.length && j.sha256 === digest ? 'ok ' + j.length : 'mismatch ' + JSON.stringify(j))
})().catch((e) => show('upload', 'failed ' + e))
</script></body></html>`

/** 启动模拟 DSH；返回 { url, port, log, close } */
export const startFakeDsh = async () => {
  const token = randomBytes(24).toString('base64url')
  const session = randomBytes(24).toString('base64url')
  const log = []
  let authority = ''
  const signedIn = (req) =>
    (req.headers.cookie ?? '').split(/;\s*/).includes(`dsh_session=${session}`)
  /** 与 dsh web 的检查一致：不满足就 403 */
  const fence = (req) => {
    if (req.headers.host !== authority) return `host ${req.headers.host}`
    const origin = req.headers.origin
    if (origin && origin !== `http://${authority}`) return `origin ${origin}`
    if (req.method === 'POST' && !origin) return 'post without origin'
    if (req.headers['sec-fetch-site'] === 'cross-site') return 'cross-site'
    if (!signedIn(req)) return 'no session'
    return null
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    log.push(`${req.method} ${url.pathname}`)
    if (url.pathname === '/' && url.searchParams.has('token')) {
      if (url.searchParams.get('token') !== token) {
        res.writeHead(401).end('bad token')
        return
      }
      res.writeHead(303, {
        Location: `http://${authority}/`,
        'Set-Cookie': `dsh_session=${session}; Path=/; HttpOnly; SameSite=Strict`,
      })
      res.end()
      return
    }
    if (url.pathname === '/') {
      if (!signedIn(req)) {
        res.writeHead(401, { 'Content-Type': 'text/plain' }).end('sign in with the token link')
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE)
      return
    }
    if (url.pathname === '/assets/app.css') {
      res.writeHead(200, { 'Content-Type': 'text/css', 'Cache-Control': 'public, max-age=3600' })
      res.end('body{font-family:sans-serif}')
      return
    }
    if (url.pathname.startsWith('/api')) {
      const refused = fence(req)
      if (refused) {
        log.push(`refused: ${refused}`)
        res.writeHead(403, { 'Content-Type': 'text/plain' }).end(`forbidden: ${refused}`)
        return
      }
      if (url.pathname === '/api' && req.method === 'POST') {
        let body = ''
        req.on('data', (chunk) => (body += chunk))
        req.on('end', () => {
          const op = JSON.parse(body).op
          res
            .writeHead(200, { 'Content-Type': 'application/json' })
            .end(JSON.stringify({ reply: `${op} ok` }))
        })
        return
      }
      if (url.pathname === '/api/upload' && req.method === 'POST') {
        const hash = createHash('sha256')
        let length = 0
        req.on('data', (chunk) => {
          hash.update(chunk)
          length += chunk.length
        })
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ length, sha256: hash.digest('hex') }))
        })
        return
      }
      if (url.pathname === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        let n = 0
        const timer = setInterval(() => {
          n += 1
          res.write(`part${n};`)
          if (n === 5) {
            clearInterval(timer)
            res.end()
          }
        }, 300)
        req.on('close', () => clearInterval(timer))
        return
      }
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
        let n = 0
        // 发完三条后只发心跳（和常见的 SSE 服务一样），直到手机断开
        const timer = setInterval(() => {
          n += 1
          res.write(n <= 3 ? `data: e${n}\n\n` : ': heartbeat\n\n')
        }, 250)
        req.on('close', () => {
          clearInterval(timer)
          log.push('events closed')
        })
        return
      }
    }
    res.writeHead(404).end('not found')
  })
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => [...protocols][0] ?? false,
  })
  const sockets = new Set()
  server.on('upgrade', (req, socket, head) => {
    const refused = fence(req)
    if (refused || new URL(req.url, 'http://x').pathname !== '/api/remote.mux') {
      log.push(`ws refused: ${refused ?? req.url}`)
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws)
      log.push('ws open')
      ws.on('message', (data, isBinary) => ws.send(isBinary ? data : `echo:${data}`))
      ws.on('close', (code) => {
        sockets.delete(ws)
        log.push(`ws close ${code}`)
      })
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  authority = `127.0.0.1:${port}`
  return {
    url: `http://${authority}/?token=${token}`,
    port,
    log,
    sockets,
    close: () =>
      new Promise((resolve) => {
        for (const ws of sockets) ws.terminate()
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}
