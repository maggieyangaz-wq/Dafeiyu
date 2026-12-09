// 远程操控端到端测试：在本机跑起中转 Worker（wrangler dev）、电脑端连接器（RemoteLink）和 DSH，
// 再用 iPhone 尺寸的浏览器把 DSH 工作台嵌在 App 页面里打开，覆盖：
//   注册口令、扫码配对（电脑允许）、输入配对码（电脑拒绝）、错误配对码、手机查看状态、
//   从手机停止 / 启动 DSH、进入票据只能用一次、工作台的接口 / WebSocket / 流式输出 / SSE / 上传大文件、
//   「正在远程操控」提示、移除手机后立刻断开、电脑离线、在中转上删除这台电脑。
//   node scripts/tests/e2e-remote.mjs                     用模拟 DSH（CI）
//   DSH_URL='http://127.0.0.1:N/?token=…' node scripts/tests/e2e-remote.mjs   用真实的 dsh web
// 需要先构建连接器：node desktop/scripts/build.mjs --test-dist
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT } from '../lib/version.mjs'
import { startFakeDsh } from './lib/fake-dsh.mjs'

const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright')
const { RemoteLink } = require(join(ROOT, 'desktop', 'test-dist', 'remote-link.cjs'))

const REGISTER_KEY = 'test-register-key-0123456789'
const RELAY_PORT = Number(process.env.RELAY_PORT ?? 8791)
const RELAY = `http://127.0.0.1:${RELAY_PORT}`
const REAL_DSH = process.env.DSH_URL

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

// ---------- App 页面（模拟 iPhone 网页版 / 安卓 App 的来源） ----------
const app = createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const src = url.searchParams.get('src') ?? ''
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<body style="margin:0"><iframe id="dsh" src="${src.replace(/"/g, '&quot;')}" style="border:0;width:100vw;height:100vh"></iframe></body>`)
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
let browser = null
const cleanup = async () => {
  link?.stop()
  await browser?.close().catch(() => {})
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
  const dshInfo = () => ({
    state: dshRunning ? 'running' : 'installed',
    dshVersion: 'test',
    canStart: true,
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
      link.answerPair(request.pairId, answer)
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
    `${APP_ORIGIN}/?src=${encodeURIComponent(`${RELAY}/_dfy/enter?t=${ticket.ticket}`)}`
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
        ['api', 'ws', 'stream', 'events', 'upload'].every(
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
    await waitFor('手机关掉 SSE 后电脑也停下', () => dsh.log.includes('events closed'), 10_000)
    assert.ok(!dsh.log.some((line) => line.startsWith('refused')), dsh.log.join('\n'))
    step('工作台：接口、WebSocket、流式输出、SSE、1MB 上传都正常，DSH 没有拒绝任何请求')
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
