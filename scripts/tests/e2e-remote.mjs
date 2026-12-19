// 远程操控端到端测试：在本机跑起中转 Worker（wrangler dev）、电脑端连接器（RemoteLink）和 DSH，
// 再用 iPhone 尺寸的浏览器把 DSH 工作台嵌在 App 页面里打开，覆盖：
//   注册口令、扫码配对（电脑允许）、输入配对码（电脑拒绝）、错误配对码、手机查看状态（含电脑同步的第三方模型额度）、
//   从手机停止 / 启动 DSH、进入票据只能用一次、工作台的接口 / WebSocket（含超过 256KB 的长消息）/ 流式输出 / SSE / 上传大文件、
//   「正在远程操控」提示、移除手机后立刻断开、电脑离线、在中转上删除这台电脑；
//   以及大肥鱼手机界面（构建好的 dist/）：拍二维码配对、输入中转地址和配对码、等电脑允许、
//   自动打开工作台、从手机启动 DSH、被电脑移除后的提示。
//   node scripts/tests/e2e-remote.mjs [--screenshots <dir>]   用模拟 DSH（CI）
//   DSH_URL='http://127.0.0.1:N/?token=…' node scripts/tests/e2e-remote.mjs   用真实的 dsh web
// 需要先构建连接器：node desktop/scripts/build.mjs --test-dist；手机界面部分需要先 pnpm build
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { ROOT } from '../lib/version.mjs'
import { startFakeDsh } from './lib/fake-dsh.mjs'

const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright')
const { RemoteLink } = require(join(ROOT, 'desktop', 'test-dist', 'remote-link.cjs'))
const qrcode = require('qrcode-generator')

const REGISTER_KEY = 'test-register-key-0123456789'
const RELAY_PORT = Number(process.env.RELAY_PORT ?? 8791)
const RELAY = `http://127.0.0.1:${RELAY_PORT}`
const REAL_DSH = process.env.DSH_URL
const DIST = join(ROOT, 'dist')
const HAS_DIST = existsSync(join(DIST, 'index.html'))
if (!HAS_DIST && process.env.CI) {
  throw new Error('dist/ is missing: run pnpm build first')
}
const shotsArg = process.argv.indexOf('--screenshots')
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null
if (SHOTS) {
  mkdirSync(SHOTS, { recursive: true })
}
const shot = async (page, name) => {
  if (SHOTS) {
    await page.screenshot({ path: join(SHOTS, `${name}.png`) })
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const waitFor = async (what, check, timeout = 20_000) => {
  const end = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) {
      return value
    }
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`)
    }
    await sleep(100)
  }
}
const step = (text) => console.log(`• ${text}`)

/**
 * 给 Chromium 模拟摄像头用的 Y4M 视频：依次显示每个二维码 seconds 秒（10 帧/秒），播完从头循环。
 * 只有亮度，没有颜色（U、V 都是 128）。
 */
const qrVideo = (texts, seconds = 3) => {
  const SIZE = 480
  const FPS = 10
  const chroma = Buffer.alloc((SIZE / 2) * (SIZE / 2) * 2, 128)
  const frames = texts.map((text) => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    const count = qr.getModuleCount()
    const cell = Math.floor((SIZE * 0.8) / count)
    const offset = Math.floor((SIZE - cell * count) / 2)
    const luma = Buffer.alloc(SIZE * SIZE, 235)
    for (let y = 0; y < cell * count; y++) {
      for (let x = 0; x < cell * count; x++) {
        if (qr.isDark(Math.floor(y / cell), Math.floor(x / cell))) {
          luma[(offset + y) * SIZE + offset + x] = 16
        }
      }
    }
    return Buffer.concat([Buffer.from('FRAME\n'), luma, chroma])
  })
  return Buffer.concat([
    Buffer.from(`YUV4MPEG2 W${SIZE} H${SIZE} F${FPS}:1 Ip A1:1 C420jpeg\n`),
    ...frames.flatMap((frame) => Array.from({ length: seconds * FPS }, () => frame)),
  ])
}

// ---------- App 页面（模拟 iPhone 网页版 / 安卓 App 的来源） ----------
// /host?src=… 只有一个 iframe 的页面；其它路径是构建好的大肥鱼网页版（dist/）
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.md': 'text/markdown; charset=utf-8',
}
const app = createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/host') {
    const src = url.searchParams.get('src') ?? ''
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<body style="margin:0"><iframe id="dsh" src="${src.replace(/"/g, '&quot;')}" style="border:0;width:100vw;height:100vh"></iframe></body>`)
    return
  }
  let file = normalize(join(DIST, decodeURIComponent(url.pathname)))
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(DIST, 'index.html')
  }
  if (!existsSync(file)) {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' })
  res.end(readFileSync(file))
})
await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
const APP_ORIGIN = `http://127.0.0.1:${app.address().port}`

// ---------- 中转 Worker ----------
const persist = mkdtempSync(join(tmpdir(), 'dfy-relay-'))
const wrangler = spawn(
  process.execPath,
  [
    join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
    'dev',
    '-c',
    join(ROOT, 'remote', 'wrangler.jsonc'),
    '--ip',
    '127.0.0.1',
    '--port',
    String(RELAY_PORT),
    '--persist-to',
    persist,
    '--var',
    `REGISTER_KEY:${REGISTER_KEY}`,
    '--var',
    `APP_ORIGINS:${APP_ORIGIN},https://localhost`,
    '--show-interactive-dev-session=false',
  ],
  {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
  }
)
let wranglerLog = ''
wrangler.stdout.on('data', (chunk) => (wranglerLog += chunk))
wrangler.stderr.on('data', (chunk) => (wranglerLog += chunk))

let dsh = null
let link = null
let secondLink = null
let browser = null
let cameraBrowser = null
const cleanup = async () => {
  link?.stop()
  secondLink?.stop()
  await browser?.close().catch(() => {})
  await cameraBrowser?.close().catch(() => {})
  await dsh?.close?.()
  app.close()
  wrangler.kill('SIGTERM')
  await sleep(300)
  rmSync(persist, { recursive: true, force: true })
}

const api = async (path, { method = 'GET', token, body } = {}) => {
  const response = await fetch(`${RELAY}/_dfy/api/${path}`, {
    method,
    headers: {
      Origin: APP_ORIGIN,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await response.json()
  return {
    ...json,
    http: response.status,
    cors: response.headers.get('access-control-allow-origin'),
  }
}

try {
  await waitFor(
    'wrangler dev',
    async () => {
      if (wrangler.exitCode !== null) {
        throw new Error(`wrangler exited:\n${wranglerLog}`)
      }
      return fetch(`${RELAY}/_dfy/health`)
        .then((r) => r.ok)
        .catch(() => false)
    },
    90_000
  )
  step('中转已启动')

  // ---------- DSH ----------
  let dshRunning = true
  if (REAL_DSH) {
    dsh = { url: REAL_DSH }
  } else {
    dsh = await startFakeDsh()
  }
  // 电脑上 DSH 里第三方模型的额度（电脑端主进程查好，随 DSH 状态发出）
  let quotas = null
  const dshInfo = () => ({
    state: dshRunning ? 'running' : 'installed',
    dshVersion: 'test',
    canStart: true,
    ...(quotas ? { quotas } : {}),
  })

  // ---------- 注册电脑 ----------
  const noKey = await api('register', { method: 'POST', body: { key: 'wrong', name: 'Test PC' } })
  assert.equal(noKey.http, 403, '注册口令错误要拒绝')
  const registered = await api('register', {
    method: 'POST',
    body: { key: REGISTER_KEY, name: '测试电脑' },
  })
  assert.equal(registered.http, 200)
  assert.match(registered.pcSecret, /^pc\.[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/)
  step('注册口令正确才能登记电脑')

  const pairRequests = []
  const activeEvents = []
  let answer = true
  let lastState = null
  link = new RemoteLink({
    relay: RELAY,
    credential: registered.pcSecret,
    name: '测试电脑',
    appVersion: '0.0.0-test',
    pingIntervalMs: 2000,
    dsh: {
      url: () => (dshRunning ? dsh.url : undefined),
      info: async () => dshInfo(),
      start: async () => {
        dshRunning = true
        link.dshChanged(dshInfo())
        return dshInfo()
      },
      stop: async () => {
        dshRunning = false
        link.dshChanged(dshInfo())
        return dshInfo()
      },
    },
    onState: (state) => (lastState = state),
    onPairRequest: (request) => {
      pairRequests.push(request)
      if (answer !== 'hold') {
        link.answerPair(request.pairId, answer)
      }
    },
    onActive: (device) => activeEvents.push(device),
    log: (line) => console.log(`  [link] ${line}`),
  })
  if (process.env.DEBUG_FRAMES) {
    const original = link.sendFrame.bind(link)
    const t0 = Date.now()
    link.sendFrame = (kind, id, payload) => {
      console.log(
        `  [frame] +${Date.now() - t0}ms kind=${kind} id=${id} bytes=${payload.byteLength}`
      )
      return original(kind, id, payload)
    }
  }
  link.start()
  await waitFor('电脑连上中转', () => lastState?.status === 'online')
  assert.equal(lastState.pcName, '测试电脑')
  step('电脑端连上中转')

  // ---------- 扫码配对（电脑允许） ----------
  const offer = await link.pairOffer()
  assert.match(offer.code, /^[0-9A-HJKMNP-TV-Z]{8}$/)
  const fragment = new URLSearchParams(new URL(offer.url).hash.slice(1))
  assert.ok(offer.url.startsWith(`${RELAY}/_dfy/pair#`), offer.url)
  const started = await api('pair', {
    method: 'POST',
    body: {
      pcId: fragment.get('p'),
      secret: fragment.get('s'),
      name: 'iPhone 测试',
      platform: 'ios',
    },
  })
  assert.equal(started.http, 200, JSON.stringify(started))
  assert.equal(started.cors, APP_ORIGIN, '允许 App 页面跨域调用')
  assert.equal(started.pcName, '测试电脑')
  const approved = await waitFor('电脑允许配对', async () => {
    const poll = await api(`pair?h=${encodeURIComponent(started.handle)}`)
    return poll.token ? poll : null
  })
  assert.equal(pairRequests.length, 1)
  assert.equal(pairRequests[0].name, 'iPhone 测试')
  const token = approved.token
  assert.match(token, /^dev\./)
  const again = await api(`pair?h=${encodeURIComponent(started.handle)}`)
  assert.equal(again.http, 404, '配对结果只能取一次')
  const reuse = await api('pair', {
    method: 'POST',
    body: { pcId: fragment.get('p'), secret: fragment.get('s'), name: 'x', platform: 'ios' },
  })
  assert.equal(reuse.http, 410, '二维码用过一次就失效')
  await waitFor('电脑上的手机列表', () => lastState.devices.length === 1)
  step('扫码配对：电脑允许后手机拿到令牌，二维码只能用一次')

  // ---------- 输入配对码（电脑拒绝）、错误配对码 ----------
  const offer2 = await link.pairOffer()
  const wrong = await api('pair', {
    method: 'POST',
    body: { code: 'ZZZZ-ZZZZ', name: 'x', platform: 'android' },
  })
  assert.equal(wrong.http, 403)
  answer = false
  const typed = offer2.code
    .toLowerCase()
    .replace(/^(....)/, '$1-')
    .replace(/0/g, 'o')
  const byCode = await api('pair', {
    method: 'POST',
    body: { code: typed, name: '安卓测试', platform: 'android' },
  })
  assert.equal(byCode.http, 200, JSON.stringify(byCode))
  const denied = await waitFor('电脑拒绝配对', async () => {
    const poll = await api(`pair?h=${encodeURIComponent(byCode.handle)}`)
    return poll.status === 'denied' || poll.status === 'approved' ? poll : null
  })
  assert.equal(denied.status, 'denied')
  assert.equal(lastState.devices.length, 1)
  answer = true
  step('输入配对码（大小写、O/0 都能认）；电脑拒绝时不添加手机；错误配对码被拒绝')

  // ---------- 状态、从手机停止 / 启动 DSH ----------
  const status = await api('status', { token })
  assert.equal(status.http, 200)
  assert.equal(status.online, true)
  assert.equal(status.dsh.state, 'running')
  assert.equal((await api('status', { token: `${token}x` })).http, 401)
  const stopped = await api('dsh/stop', { method: 'POST', token })
  assert.equal(stopped.dsh.state, 'installed')
  await waitFor(
    '手机看到 DSH 已停止',
    async () => (await api('status', { token })).dsh.state === 'installed'
  )
  const startedDsh = await api('dsh/start', { method: 'POST', token })
  assert.equal(startedDsh.dsh.state, 'running')
  step('手机查看电脑状态，能从手机停止和启动 DSH')

  // ---------- DSH 里第三方模型的额度：电脑随 DSH 状态发给中转，手机原样拿到（中转保存最近一次的） ----------
  quotas = {
    updatedAt: 1766200000000,
    items: [
      {
        route: 'glm',
        displayName: '智谱 GLM',
        provider: 'zhipu',
        region: 'cn',
        outcome: {
          ok: true,
          result: { type: 'plan', windows: [{ unit: 'hour', count: 5, remainingPercent: 62 }] },
        },
      },
    ],
  }
  link.dshChanged(dshInfo())
  await waitFor(
    '手机拿到电脑上 DSH 里第三方模型的额度',
    async () => JSON.stringify((await api('status', { token })).dsh.quotas) === JSON.stringify(quotas)
  )
  step('电脑上 DSH 里第三方模型的额度随 DSH 状态交给手机（中转原样转发）')

  // ---------- 不经过浏览器：流式输出逐段到达 ----------
  if (!REAL_DSH) {
    const direct = await api('ticket', { method: 'POST', token })
    const entered = await fetch(`${RELAY}/_dfy/enter?t=${direct.ticket}`, { redirect: 'manual' })
    assert.equal(entered.status, 302)
    assert.equal(entered.headers.get('set-cookie'), null, '不用 Cookie')
    const base = entered.headers.get('location')
    assert.match(base, /^\/_dfy\/s\/ss\.[0-9a-f]{32}\.[0-9a-f]{32}\.[A-Za-z0-9_-]{43}\/$/)
    const noSlash = await fetch(`${RELAY}${base.slice(0, -1)}?x=1`, { redirect: 'manual' })
    assert.equal(noSlash.status, 301)
    assert.equal(new URL(noSlash.headers.get('location')).pathname + '?x=1', `${base}?x=1`)
    const forged = await fetch(`${RELAY}${base.replace(/.{4}\/$/, 'AAAA/')}`, {
      redirect: 'manual',
    })
    assert.equal(forged.status, 401, '会话不对不能访问')
    // 本地的 wrangler dev 不认 no-transform，照样会压缩，所以这里不要压缩；线上 Cloudflare 认这个标记
    const begin = Date.now()
    const streamed = await fetch(`${RELAY}${base}api/stream`, {
      headers: { 'Accept-Encoding': 'identity' },
    })
    assert.equal(streamed.headers.get('referrer-policy'), 'no-referrer')
    assert.match(
      streamed.headers.get('cache-control'),
      /no-transform/,
      '流式输出不让 Cloudflare 压缩'
    )
    const arrivals = []
    for await (const chunk of streamed.body) {
      arrivals.push([Date.now() - begin, Buffer.from(chunk).toString()])
    }
    console.log(`  逐段到达：${JSON.stringify(arrivals)}`)
    assert.ok(
      arrivals.length >= 3 && arrivals[0][0] < arrivals.at(-1)[0] - 600,
      '中转不能攒着整段再发'
    )
    step('中转边收边转发流式输出')
  }

  // ---------- 进入工作台（iPhone 尺寸，嵌在 App 页面里） ----------
  const ticket = await api('ticket', { method: 'POST', token })
  assert.match(ticket.ticket, /^tk\./)
  browser = await chromium.launch()
  const context = await browser.newContext({ ...devices['iPhone 15'] })
  const page = await context.newPage()
  const sockets = []
  const responses = []
  page.on('websocket', (ws) => sockets.push(ws))
  page.on('response', (response) => responses.push(response))
  await page.goto(
    `${APP_ORIGIN}/host?src=${encodeURIComponent(`${RELAY}/_dfy/enter?t=${ticket.ticket}`)}`
  )
  const frame = await waitFor('工作台页面', () =>
    page.frames().find((f) => f.url().startsWith(`${RELAY}/_dfy/s/`))
  )
  if (REAL_DSH) {
    await waitFor(
      'DSH 的 WebSocket',
      () => sockets.some((ws) => ws.url().includes('/api/remote.mux') && !ws.isClosed()),
      30_000
    )
    await frame.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {})
    const title = await frame.title()
    console.log(`  DSH 页面标题：${title}`)
    if (process.env.SHOT) {
      await page.screenshot({ path: process.env.SHOT })
    }
    step('真实 DSH 工作台在 iPhone 尺寸里加载，WebSocket 已连上')
  } else {
    await frame.waitForFunction(
      () =>
        ['api', 'ws', 'stream', 'events', 'upload', 'big'].every(
          (id) => !document.getElementById(id).textContent.endsWith('…')
        ),
      null,
      { timeout: 20_000 }
    )
    const read = (id) => frame.locator(`#${id}`).textContent()
    assert.equal(await read('api'), 'api: hello ok')
    assert.equal(await read('ws'), 'ws: echo:ping-from-phone [dsh.mux]')
    await frame.waitForFunction(() => window.__stream, null, { timeout: 10_000 })
    const stream = await frame.evaluate(() => window.__stream)
    assert.equal(stream.text, 'part1;part2;part3;part4;part5;')
    await frame.waitForFunction(
      () => document.getElementById('events').textContent === 'events: e1,e2,e3'
    )
    assert.match(await read('upload'), /^upload: ok 1048699$/)
    // 长消息电脑会切段发给中转，中转要拼成一条再给手机；等一会儿确认没有多出来的半截消息
    await sleep(1000)
    assert.equal(await read('big'), `big: ok ${5 + 250_000 + 39} x1`)
    await waitFor('手机关掉 SSE 后电脑也停下', () => dsh.log.includes('events closed'), 10_000)
    assert.ok(!dsh.log.some((line) => line.startsWith('refused')), dsh.log.join('\n'))
    step(
      '工作台：接口、WebSocket（含 750KB 长消息）、流式输出、SSE、1MB 上传都正常，DSH 没有拒绝任何请求'
    )
  }
  const reused = await fetch(`${RELAY}/_dfy/enter?t=${ticket.ticket}`, { redirect: 'manual' })
  assert.equal(reused.status, 401, '进入票据只能用一次')
  const noSession = await fetch(`${RELAY}/`, { redirect: 'manual' })
  assert.equal(noSession.status, 401, '没有会话不能访问工作台')
  const workbench = responses.find((r) => /\/_dfy\/s\/[^/]+\/$/.test(r.url()))
  const outside = responses
    .map((r) => r.url())
    .filter((url) => url.startsWith(RELAY) && !url.includes('/_dfy/'))
  assert.deepEqual(outside, [], '工作台的请求都在会话路径下面')
  assert.ok(workbench, '工作台首页')
  assert.equal(
    (await workbench.allHeaders())['content-security-policy'],
    `frame-ancestors ${APP_ORIGIN} https://localhost`,
    '工作台只允许嵌在大肥鱼里'
  )
  step('进入票据只能用一次，没登录的访问被拒绝')

  await waitFor('「正在远程操控」', () => lastState.active.length === 1)
  assert.equal(activeEvents.length, 1)
  assert.equal(activeEvents[0].name, 'iPhone 测试')
  step('电脑端显示有手机正在远程操控')

  // ---------- 大肥鱼手机界面（iPhone 网页版） ----------
  if (HAS_DIST) {
    const pageErrors = []
    const known = new Set(lastState.devices.map((device) => device.id))
    const newDevice = async (what) => {
      const device = await waitFor(what, () =>
        lastState.devices.find((item) => !known.has(item.id))
      )
      known.add(device.id)
      return device
    }
    const openPhone = async (target = browser, permissions = []) => {
      const phoneContext = await target.newContext({ ...devices['iPhone 15'], locale: 'zh-CN' })
      await phoneContext.grantPermissions(permissions, { origin: APP_ORIGIN })
      await phoneContext.addInitScript(() => {
        localStorage.setItem('dafeiyu:api-key', 'sk-test')
        localStorage.setItem('dafeiyu:locale', 'zh-CN')
        localStorage.setItem('dafeiyu:app-mode', 'dsh')
        // 记下打开过的摄像头，测试结束时检查都关掉了
        const getUserMedia = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices)
        if (getUserMedia) {
          window.__cameras = []
          navigator.mediaDevices.getUserMedia = async (constraints) => {
            const stream = await getUserMedia(constraints)
            window.__cameras.push(stream)
            return stream
          }
        }
      })
      await phoneContext.route('https://api.deepseek.com/**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ is_available: true, balance_infos: [] }),
        })
      )
      const phonePage = await phoneContext.newPage()
      phonePage.on('pageerror', (error) => pageErrors.push(error.message))
      await phonePage.goto(`${APP_ORIGIN}/`)
      await phonePage.getByTestId('remote-dsh').waitFor({ timeout: 20_000 })
      return phonePage
    }
    /** 回到前台：手机马上查一次电脑状态 */
    const foreground = (phonePage) =>
      phonePage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    const workbenchLoaded = async (phonePage) => {
      await phonePage.getByTestId('remote-workbench').waitFor({ timeout: 20_000 })
      const frame = await waitFor('手机界面里的工作台', () =>
        phonePage.frames().find((f) => f.url().startsWith(`${RELAY}/_dfy/s/`))
      )
      if (REAL_DSH) {
        await frame.waitForLoadState('load', { timeout: 30_000 })
      } else {
        await frame.waitForFunction(
          () => document.getElementById('api')?.textContent === 'api: hello ok',
          null,
          { timeout: 20_000 }
        )
      }
      return frame
    }

    const camerasOff = (phonePage) =>
      phonePage.evaluate(() =>
        window.__cameras.every((stream) =>
          stream.getTracks().every((track) => track.readyState === 'ended')
        )
      )

    // 内置扫码：点「扫码配对」直接在大肥鱼里打开摄像头取景。
    // 模拟摄像头先对着一个别的二维码（提示不是大肥鱼的、继续扫），再对着电脑上的配对二维码
    const scanOffer = await link.pairOffer()
    const cameraVideo = join(persist, 'camera.y4m')
    writeFileSync(cameraVideo, qrVideo(['https://example.com/not-dafeiyu', scanOffer.url]))
    // 无界面精简版 Chromium 不支持用文件当摄像头，要用完整版（channel: 'chromium'）
    cameraBrowser = await chromium.launch({
      channel: 'chromium',
      args: [
        '--use-fake-device-for-media-stream',
        `--use-file-for-fake-video-capture=${cameraVideo}`,
      ],
    })
    const scanPhone = await openPhone(cameraBrowser, ['camera'])
    await shot(scanPhone, 'phone-not-paired')
    await scanPhone.getByTestId('remote-pair-open').click()
    await scanPhone.getByTestId('remote-scanner').waitFor({ timeout: 10_000 })
    await scanPhone
      .getByTestId('remote-pair-error')
      .filter({ hasText: '这不是大肥鱼的配对二维码' })
      .waitFor({ timeout: 15_000 })
    assert.ok(
      await scanPhone.evaluate(() => document.querySelector('video').videoWidth > 0),
      '取景画面在播放'
    )
    await shot(scanPhone, 'phone-scanner')
    step('手机界面：点「扫码配对」在应用里打开摄像头取景，扫到别的二维码时提示并继续扫')
    await workbenchLoaded(scanPhone)
    const scanDevice = await newDevice('内置扫码配对的手机')
    assert.equal(scanDevice.platform, 'ios')
    assert.equal(await scanPhone.evaluate(() => window.__cameras.length), 1)
    assert.ok(await camerasOff(scanPhone), '扫完后摄像头已关闭')
    step('手机界面：扫到电脑上的二维码后关掉摄像头，电脑允许后打开工作台')
    await link.revoke(scanDevice.id)
    await scanPhone.context().close()

    // 没给相机权限：提示去系统设置里允许；允许后再点「扫码配对」就能取景
    const deniedPhone = await openPhone(cameraBrowser)
    await deniedPhone.getByTestId('remote-pair-open').click()
    await deniedPhone
      .getByTestId('remote-pair-error')
      .filter({ hasText: '没有相机权限' })
      .waitFor({ timeout: 10_000 })
    await deniedPhone.getByTestId('remote-pair-photo').waitFor({ state: 'attached' })
    await deniedPhone.getByTestId('remote-pair-code-toggle').waitFor()
    await shot(deniedPhone, 'phone-camera-denied')
    await deniedPhone.context().grantPermissions(['camera'], { origin: APP_ORIGIN })
    await deniedPhone.getByTestId('remote-pair-scan').click()
    await deniedPhone.waitForFunction(() => document.querySelector('video')?.videoWidth > 0, null, {
      timeout: 10_000,
    })
    // 「没有相机权限」的提示已经清掉（模拟摄像头一开始对着别的二维码，可能马上出现「不是大肥鱼的」提示）
    assert.equal(
      await deniedPhone
        .getByTestId('remote-pair-error')
        .filter({ hasText: '没有相机权限' })
        .count(),
      0
    )
    await deniedPhone.getByRole('button', { name: '关闭' }).click()
    assert.ok(await camerasOff(deniedPhone), '关掉对话框后摄像头已关闭')
    await deniedPhone.context().close()
    await cameraBrowser.close()
    cameraBrowser = null
    step(
      '手机界面：没给相机权限时提示去设置里允许，允许后再点「扫码配对」能取景，关掉对话框就关相机'
    )

    // 打不开相机（这个浏览器没有摄像头）：可以从相册选二维码（这里用截图），电脑上点了允许就直接打开工作台
    const qrPhone = await openPhone()
    await qrPhone.getByTestId('remote-pair-open').click()
    await qrPhone
      .getByTestId('remote-pair-error')
      .filter({ hasText: '打不开相机' })
      .waitFor({ timeout: 10_000 })
    await qrPhone.getByTestId('remote-pair-scan').waitFor()
    const qrOffer = await link.pairOffer()
    const qr = qrcode(0, 'M')
    qr.addData(qrOffer.url)
    qr.make()
    const gif = Buffer.from(qr.createDataURL(8, 32).split(',')[1], 'base64')
    await qrPhone
      .getByTestId('remote-pair-photo')
      .setInputFiles({ name: 'qr.gif', mimeType: 'image/gif', buffer: gif })
    await workbenchLoaded(qrPhone)
    const qrDevice = await newDevice('从相册选二维码配对的手机')
    assert.equal(qrDevice.name, 'iPhone')
    assert.equal(qrDevice.platform, 'ios')
    assert.equal(
      await qrPhone.evaluate(() => localStorage.getItem('dafeiyu:remote-relay')),
      RELAY,
      '记住中转地址'
    )
    await shot(qrPhone, 'phone-workbench')
    step('手机界面：从相册选二维码配对，电脑允许后自动打开工作台')

    // DSH 停了：回到状态页，在手机上点「启动 DSH」
    await api('dsh/stop', { method: 'POST', token })
    await foreground(qrPhone)
    await qrPhone.getByTestId('remote-dsh-start').waitFor({ timeout: 10_000 })
    await qrPhone.getByText('电脑在线').waitFor()
    await shot(qrPhone, 'phone-dsh-stopped')
    await qrPhone.getByTestId('remote-dsh-start').click()
    await workbenchLoaded(qrPhone)
    assert.equal(dshRunning, true)
    step('手机界面：DSH 没在运行时能从手机启动，启动后回到工作台')

    // 输入中转地址和配对码：先显示「请在电脑上点允许」
    const codePhone = await openPhone()
    await codePhone.getByTestId('remote-pair-open').click()
    await codePhone.getByTestId('remote-pair-code-toggle').click()
    const codeOffer = await link.pairOffer()
    await codePhone.getByTestId('remote-pair-relay').fill(`${RELAY}/`)
    await codePhone
      .getByTestId('remote-pair-code')
      .fill(codeOffer.code.toLowerCase().replace(/^(....)/, '$1-'))
    answer = 'hold'
    const asked = pairRequests.length
    await codePhone.getByTestId('remote-pair-code').press('Enter')
    await codePhone.getByTestId('remote-pair-waiting').waitFor({ timeout: 10_000 })
    assert.match(await codePhone.getByTestId('remote-pair-waiting').textContent(), /测试电脑/)
    await shot(codePhone, 'phone-pair-waiting')
    const request = await waitFor('电脑收到配对请求', () => pairRequests[asked])
    answer = true
    link.answerPair(request.pairId, true)
    await workbenchLoaded(codePhone)
    const codeDevice = await newDevice('输入配对码的手机')
    step('手机界面：输入中转地址和配对码，等电脑允许后打开工作台')

    // 第二台电脑：同一台手机再配对一台，两台之间切换
    const secondRegistered = await api('register', {
      method: 'POST',
      body: { key: REGISTER_KEY, name: '第二台电脑' },
    })
    assert.equal(secondRegistered.http, 200)
    const secondInfo = () => ({ state: 'installed', dshVersion: 'test', canStart: true })
    let secondState = null
    secondLink = new RemoteLink({
      relay: RELAY,
      credential: secondRegistered.pcSecret,
      name: '第二台电脑',
      appVersion: '0.0.0-test',
      pingIntervalMs: 2000,
      dsh: {
        url: () => undefined,
        info: async () => secondInfo(),
        start: async () => secondInfo(),
        stop: async () => secondInfo(),
      },
      onState: (state) => (secondState = state),
      onPairRequest: (request) => secondLink.answerPair(request.pairId, true),
      onActive: () => {},
      log: (line) => console.log(`  [link2] ${line}`),
    })
    secondLink.start()
    await waitFor('第二台电脑连上中转', () => secondState?.status === 'online')
    // 在第一台的工作台顶栏里点「添加电脑」，输入第二台的配对码
    await codePhone.getByRole('button', { name: '切换电脑' }).click()
    await codePhone.getByRole('option', { name: '＋ 添加电脑' }).click()
    await codePhone.getByTestId('remote-pair-code-toggle').click()
    const secondOffer = await secondLink.pairOffer()
    await codePhone.getByTestId('remote-pair-relay').fill(RELAY)
    await codePhone.getByTestId('remote-pair-code').fill(secondOffer.code)
    await codePhone.getByTestId('remote-pair-code').press('Enter')
    // 配好后切到第二台：它的 DSH 没在运行，显示状态页
    await codePhone.getByText('第二台电脑 · 电脑在线').waitFor({ timeout: 20_000 })
    await codePhone.getByTestId('remote-dsh-start').waitFor()
    await waitFor('第二台电脑收到手机', () => secondState.devices.length === 1)
    const stored = await codePhone.evaluate(() => ({
      list: JSON.parse(localStorage.getItem('dafeiyu:remote-pairings') ?? '[]'),
      legacy: localStorage.getItem('dafeiyu:remote-pairing'),
    }))
    assert.deepEqual(
      stored.list.map((item) => item.pcName),
      ['测试电脑', '第二台电脑']
    )
    assert.equal(stored.legacy, null)
    await shot(codePhone, 'phone-second-pc')
    // 切回第一台：它的 DSH 在运行，自动打开工作台
    await codePhone.getByRole('button', { name: '切换电脑' }).click()
    await codePhone.getByRole('option', { name: '测试电脑' }).click()
    await workbenchLoaded(codePhone)
    step('手机界面：一台手机配对两台电脑，在工作台顶栏和状态页切换')

    // 1.8.0 及以前只存一台电脑：打开新版时搬进电脑列表
    const legacyContext = await browser.newContext({ ...devices['iPhone 15'], locale: 'zh-CN' })
    await legacyContext.addInitScript((relay) => {
      if (!sessionStorage.getItem('seeded')) {
        sessionStorage.setItem('seeded', '1')
        localStorage.setItem('dafeiyu:api-key', 'sk-test')
        localStorage.setItem('dafeiyu:locale', 'zh-CN')
        localStorage.setItem('dafeiyu:app-mode', 'dsh')
        localStorage.setItem(
          'dafeiyu:remote-pairing',
          JSON.stringify({
            relay,
            pcName: '旧电脑',
            deviceId: 'old',
            token: 'dev.oldpc.old.secret',
            pairedAt: 1,
          })
        )
      }
    }, RELAY)
    // 中转连不上：旧记录留着，不会因为令牌无效被删掉
    await legacyContext.route(`${RELAY}/**`, (route) => route.abort())
    await legacyContext.route('https://api.deepseek.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ is_available: true, balance_infos: [] }),
      })
    )
    const legacyPhone = await legacyContext.newPage()
    legacyPhone.on('pageerror', (error) => pageErrors.push(error.message))
    await legacyPhone.goto(`${APP_ORIGIN}/`)
    await legacyPhone.getByTestId('remote-add-pc').waitFor({ timeout: 20_000 })
    const migrated = await legacyPhone.evaluate(() => ({
      list: JSON.parse(localStorage.getItem('dafeiyu:remote-pairings') ?? '[]'),
      current: localStorage.getItem('dafeiyu:remote-current'),
      legacy: localStorage.getItem('dafeiyu:remote-pairing'),
    }))
    assert.deepEqual(
      migrated.list.map((item) => item.pcName),
      ['旧电脑']
    )
    assert.equal(migrated.current, `${RELAY}#oldpc`)
    assert.equal(migrated.legacy, null)
    await legacyContext.close()
    step('手机界面：旧版存的一台电脑搬进电脑列表')

    // 错误的中转地址、错误的配对码
    const wrongPhone = await openPhone()
    await wrongPhone.getByTestId('remote-pair-open').click()
    await wrongPhone.getByTestId('remote-pair-code-toggle').click()
    await wrongPhone.getByTestId('remote-pair-relay').fill('http://example')
    await wrongPhone.getByTestId('remote-pair-code').fill('ZZZZ-ZZZZ')
    await wrongPhone.getByTestId('remote-pair-code').press('Enter')
    await wrongPhone.getByTestId('remote-pair-error').waitFor({ timeout: 10_000 })
    const badRelayText = await wrongPhone.getByTestId('remote-pair-error').textContent()
    await wrongPhone.getByTestId('remote-pair-relay').fill(RELAY)
    await wrongPhone.getByTestId('remote-pair-code').press('Enter')
    await wrongPhone.waitForFunction(
      (before) =>
        document.querySelector('[data-testid="remote-pair-error"]')?.textContent !== before,
      badRelayText,
      { timeout: 10_000 }
    )
    const badCodeText = await wrongPhone.getByTestId('remote-pair-error').textContent()
    console.log(`  地址不对：${badRelayText}\n  配对码不对：${badCodeText}`)
    assert.notEqual(badRelayText, badCodeText)
    await shot(wrongPhone, 'phone-pair-wrong-code')
    await wrongPhone.context().close()
    step('手机界面：中转地址、配对码不对时分别提示')

    // 电脑上移除手机：手机回到前台时提示「已被电脑移除」，切到剩下的第二台
    await link.revoke(codeDevice.id)
    await foreground(codePhone)
    await codePhone.getByText('这台手机已被电脑移除').waitFor({ timeout: 10_000 })
    await codePhone.getByText('第二台电脑 · 电脑在线').waitFor({ timeout: 10_000 })
    assert.deepEqual(
      await codePhone.evaluate(() =>
        JSON.parse(localStorage.getItem('dafeiyu:remote-pairings') ?? '[]').map(
          (item) => item.pcName
        )
      ),
      ['第二台电脑']
    )
    await shot(codePhone, 'phone-removed')
    await link.revoke(qrDevice.id)
    await foreground(qrPhone)
    await qrPhone.getByText('这台手机已被电脑移除').waitFor({ timeout: 10_000 })
    await codePhone.context().close()
    await qrPhone.context().close()
    assert.deepEqual(pageErrors, [])
    step('手机界面：被电脑移除后提示重新配对')
  } else {
    console.log('  （没有 dist/，跳过大肥鱼手机界面部分；先运行 pnpm build）')
  }

  // ---------- 移除手机：马上断开 ----------
  await link.revoke(approved.deviceId)
  if (!REAL_DSH) {
    await frame.waitForFunction(
      () => document.getElementById('ws').textContent.startsWith('ws: closed'),
      null,
      {
        timeout: 10_000,
      }
    )
  } else {
    await waitFor('DSH 的 WebSocket 断开', () => sockets.every((ws) => ws.isClosed()), 10_000)
  }
  assert.equal((await api('status', { token })).http, 401)
  await waitFor(
    '手机列表清空',
    () => lastState.devices.length === 0 && lastState.active.length === 0
  )
  step('移除手机后，正在用的连接马上断开，令牌失效')

  // ---------- 电脑离线 ----------
  const offer3 = await link.pairOffer()
  const third = await api('pair', {
    method: 'POST',
    body: { code: offer3.code, name: '第三台', platform: 'ios' },
  })
  const token3 = (
    await waitFor('第三台配对', async () => {
      const poll = await api(`pair?h=${encodeURIComponent(third.handle)}`)
      return poll.token ? poll : null
    })
  ).token
  link.stop()
  await waitFor(
    '中转发现电脑离线',
    async () => (await api('status', { token: token3 })).online === false
  )
  const offlineTicket = await api('ticket', { method: 'POST', token: token3 })
  const offlinePage = await context.newPage()
  await offlinePage.goto(`${RELAY}/_dfy/enter?t=${offlineTicket.ticket}`)
  assert.match(await offlinePage.content(), /电脑不在线/)
  assert.equal((await api('dsh/start', { method: 'POST', token: token3 })).http, 409)
  step('电脑离线时手机能看到「电脑不在线」')

  // ---------- 在中转上删除这台电脑 ----------
  link.start()
  await waitFor('重新连上', () => lastState?.status === 'online')
  await link.forget()
  await waitFor('电脑记录已删除', () => lastState.status === 'unauthorized')
  assert.equal((await api('status', { token: token3 })).http, 401)
  step('删除这台电脑后，中转不再接受它和它配对过的手机')

  console.log('✓ remote control end-to-end test passed')
} catch (error) {
  console.error(error)
  console.error('--- wrangler ---')
  console.error(wranglerLog.split('\n').slice(-60).join('\n'))
  if (dsh?.log) {
    console.error('--- fake dsh ---')
    console.error(dsh.log.slice(-40).join('\n'))
  }
  process.exitCode = 1
} finally {
  await cleanup()
}
