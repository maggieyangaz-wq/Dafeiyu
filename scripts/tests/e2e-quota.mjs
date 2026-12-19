// 其他平台额度界面测试：只显示 DSH 里已添加的第三方模型。
//  1. 电脑版（模拟 window.dafeiyuDesktop）：侧边栏显示主进程查好的额度，查不了套餐额度的不显示；
//     主进程定时查完通知页面时跟着变；设置 → 数据管理 → 其他平台额度 只读列出全部、写明来源和更新时间，
//     刷新按钮、点侧边栏、从 DSH 页面切回来都让主进程重新查；1.11.0 手动添加的 Key 启动时删掉。
//  2. 手机 / 网页版（拦截中转的接口）：显示配对电脑同步来的额度和更新时间，刷新时重新向中转要；
//     电脑是旧版（没有额度）时提示；没配对时提示去配对，侧边栏不显示，不请求中转。
// 主进程的查询由 desktop/scripts/test-dsh-quota.mjs、test-dsh-embed.mjs 覆盖，经中转转发由 e2e-remote.mjs 覆盖。
//   node scripts/tests/e2e-quota.mjs [--screenshots <dir>]
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, normalize } from 'node:path'
import { ROOT } from '../lib/version.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const DIST = join(ROOT, 'dist')
const shotsArg = process.argv.indexOf('--screenshots')
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null
if (SHOTS) {
  mkdirSync(SHOTS, { recursive: true })
}
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
}
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  let file = normalize(join(DIST, decodeURIComponent(url.pathname)))
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(DIST, 'index.html')
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' })
  res.end(readFileSync(file))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

const RELAY = 'https://relay.example.com'
const now = Date.now()
const plan = (windows) => ({ ok: true, result: { type: 'plan', windows } })
/** 主进程（或电脑同步来的）额度：智谱有套餐额度，MiniMax 这把 Key 是按量付费的、查不了套餐额度 */
const snapshotOf = (glmPercent, updatedAt = now) => ({
  updatedAt,
  items: [
    {
      route: 'glm',
      displayName: '智谱 GLM',
      provider: 'zhipu',
      region: 'cn',
      outcome: plan([
        { unit: 'hour', count: 5, remainingPercent: glmPercent, resetAt: now + 2 * 3600_000 },
        { unit: 'week', count: 1, remainingPercent: 80 },
      ]),
    },
    {
      route: 'minimax-cn',
      provider: 'minimax',
      region: 'cn',
      outcome: { ok: false, reason: 'no-plan' },
    },
    {
      route: 'kimi',
      displayName: 'Kimi',
      provider: 'moonshot',
      region: 'cn',
      outcome: { ok: true, result: { type: 'balance', currency: 'CNY', available: 49.59 } },
    },
  ],
})

/** 页面里运行：模拟 preload 暴露的桌面端接口；额度接口的调用记在 window.__quotaCalls */
const installFakeDesktop = (initial) => {
  const calls = []
  window.__quotaCalls = calls
  const listeners = new Set()
  let current = initial
  let percent = 62
  // 测试里模拟主进程定时查完
  window.__emitQuota = (snapshot) => {
    current = snapshot
    for (const listener of listeners) {
      listener(snapshot)
    }
  }
  const quota = {
    snapshot: () => {
      calls.push('snapshot')
      return Promise.resolve(current)
    },
    refresh: () => {
      calls.push('refresh')
      percent -= 10
      const next = JSON.parse(JSON.stringify(initial))
      next.items[0].outcome.result.windows[0].remainingPercent = percent
      next.updatedAt = Date.now()
      return new Promise((resolve) =>
        setTimeout(() => {
          window.__emitQuota(next)
          resolve(next)
        }, 150)
      )
    },
    onChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const never = () => new Promise(() => {})
  // 其余接口这个测试用不到：订阅类返回取消函数，其他的一直不返回
  const stub = (path) =>
    new Proxy(() => {}, {
      get: (_target, name) => (typeof name === 'string' ? stub(`${path}.${name}`) : undefined),
      apply: () => (/\.on[A-Z]\w*$/.test(path) ? () => {} : never()),
    })
  const base = stub('desktop')
  window.dafeiyuDesktop = new Proxy(
    {
      platform: 'win32',
      getInfo: () =>
        Promise.resolve({
          version: '1.12.0',
          platform: 'win32',
          arch: 'x64',
          electron: '45',
          chrome: '140',
          userData: 'C:\\Dafeiyu',
        }),
      quota,
    },
    { get: (target, name) => (name in target ? target[name] : base[name]) }
  )
}

const browser = await chromium.launch()
const failures = []
/** 打开页面：paired 时写好一台配对的电脑，relayStatus 是中转 /status 的回答 */
const openPage = async ({ desktop, paired = false, relayStatus } = {}) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 820 },
    locale: 'zh-CN',
  })
  await context.addInitScript(
    ({ paired, relay }) => {
      if (sessionStorage.getItem('e2e-ready')) {
        return
      }
      sessionStorage.setItem('e2e-ready', '1')
      localStorage.setItem('dafeiyu:api-key', 'sk-test')
      localStorage.setItem('dafeiyu:locale', 'zh-CN')
      localStorage.setItem('dafeiyu:app-mode', 'chat')
      // 1.11.0 手动添加的 Key
      localStorage.setItem(
        'dafeiyu:quota-keys',
        JSON.stringify([{ id: 'a', provider: 'moonshot', region: 'cn', key: 'sk-old' }])
      )
      if (paired) {
        const token = 'dev.0123456789abcdef0123456789abcdef.fedcba9876543210fedcba9876543210.secret'
        localStorage.setItem(
          'dafeiyu:remote-pairings',
          JSON.stringify([{ relay, pcName: '书房电脑', deviceId: 'd1', token, pairedAt: 1 }])
        )
        localStorage.setItem('dafeiyu:remote-current', `${relay}#0123456789abcdef0123456789abcdef`)
      }
    },
    { paired, relay: RELAY }
  )
  if (desktop) {
    await context.addInitScript(installFakeDesktop, desktop)
  }
  await context.route('https://api.deepseek.com/**', (route) =>
    route.fulfill({
      status: 200,
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        is_available: true,
        balance_infos: [
          {
            currency: 'CNY',
            total_balance: '9.16',
            granted_balance: '0.00',
            topped_up_balance: '9.16',
          },
        ],
      }),
    })
  )
  const relayCalls = []
  await context.route(`${RELAY}/**`, (route) => {
    const url = new URL(route.request().url())
    relayCalls.push(url.pathname)
    const headers = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: { ...headers, 'Access-Control-Allow-Headers': '*' },
      })
    }
    if (url.pathname === '/_dfy/api/status') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify(relayStatus()) })
    }
    return route.fulfill({ status: 404, headers, body: '{}' })
  })
  // 页面自己不应该请求任何平台
  const providerCalls = []
  for (const host of [
    'open.bigmodel.cn',
    'api.moonshot.cn',
    'api.minimaxi.com',
    'api.minimax.io',
  ]) {
    await context.route(`https://${host}/**`, (route) => {
      providerCalls.push(route.request().url())
      return route.abort()
    })
  }
  const page = await context.newPage()
  page.on('pageerror', (error) => failures.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.getByTestId('sider-balance').waitFor()
  return { page, relayCalls, providerCalls }
}
const openQuotaSettings = async (page) => {
  await page.getByText('设置', { exact: true }).click()
  await page.getByRole('tab', { name: '数据管理' }).click()
  const cell = page.getByTestId('quota-settings')
  await cell.scrollIntoViewIfNeeded()
  return cell
}
const closeSettings = async (page) => {
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'detached' })
}
const siderRows = (page) => page.getByTestId('sider-quota').allTextContents()
const clock = (at) =>
  new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(at)

try {
  // 1. 电脑版
  {
    const { page, providerCalls } = await openPage({ desktop: snapshotOf(62) })
    await page.getByTestId('sider-quotas').waitFor()
    // MiniMax 这把 Key 查不了套餐额度：侧边栏不显示
    assert.deepEqual(await siderRows(page), ['智谱 GLM5 小时 62% · 本周 80%', 'Kimi¥49.59'])
    assert.equal(
      await page.evaluate(() => localStorage.getItem('dafeiyu:quota-keys')),
      null,
      '1.11.0 手动添加的 Key 启动时删掉'
    )
    const calls = () => page.evaluate(() => window.__quotaCalls)
    assert.deepEqual(await calls(), ['snapshot'], '启动时只拿主进程已有的结果，不另外查')

    // 主进程定时查完：页面跟着变
    await page.evaluate((snapshot) => window.__emitQuota(snapshot), snapshotOf(40))
    await page.getByTestId('sider-quota').filter({ hasText: '5 小时 40%' }).waitFor()

    // 设置里只读列出全部，写明来源和更新时间；没有添加 / 删除
    const cell = await openQuotaSettings(page)
    await cell.getByText(/自动显示 DSH 里已添加的第三方模型的余额或编程套餐额度/).waitFor()
    // 设置弹窗的样式排在弹窗默认样式后面（曾经因为引用顺序被盖成 380px 宽）
    assert.equal(
      await page.getByRole('dialog').evaluate((dialog) => dialog.getBoundingClientRect().width),
      760
    )
    const glm = cell
      .getByTestId('quota-entry')
      .filter({ hasText: '智谱 GLM Coding Plan（国内站）' })
    await glm.getByText('来自 DSH 里的「智谱 GLM」').waitFor()
    const minimax = cell
      .getByTestId('quota-entry')
      .filter({ hasText: 'MiniMax Token Plan（国内站）' })
    await minimax.getByText('来自 DSH 里的「minimax-cn」').waitFor()
    await minimax.getByText(/按量付费的 Key 查不了套餐额度/).waitFor()
    await cell
      .getByTestId('quota-entry')
      .filter({ hasText: 'Kimi 开放平台（国内站）' })
      .getByText('¥49.59')
      .waitFor()
    assert.equal(await cell.getByTestId('quota-entry').count(), 3)
    assert.equal(await cell.getByRole('button', { name: /添加|删除/ }).count(), 0, '没有添加和删除')
    await cell
      .getByTestId('quota-updated')
      .getByText(`${clock(now)} 更新`)
      .waitFor()
    // 打开设置时让主进程重新查
    await page.getByTestId('sider-quota').filter({ hasText: '5 小时 52%' }).waitFor()
    assert.deepEqual(await calls(), ['snapshot', 'refresh'])
    await cell.getByTestId('quota-refresh').click()
    await glm.getByText(/^套餐.*5 小时剩 42%|^5 小时剩 42%/).waitFor()
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'quota-settings-desktop.png') })
    }
    await closeSettings(page)
    assert.deepEqual(await siderRows(page), ['智谱 GLM5 小时 42% · 本周 80%', 'Kimi¥49.59'])

    // 点侧边栏：重新查
    await page.getByTestId('sider-quota').first().click()
    await page.getByTestId('sider-quota').filter({ hasText: '5 小时 32%' }).waitFor()
    assert.equal((await calls()).filter((call) => call === 'refresh').length, 3)
    if (SHOTS) {
      await page
        .getByTestId('sider-quotas')
        .screenshot({ path: join(SHOTS, 'quota-sider-desktop.png') })
    }
    assert.deepEqual(providerCalls, [], '电脑版由主进程查，页面不请求平台')
    await page.context().close()
  }

  // 2. 手机 / 网页版：配对的电脑同步来的额度
  {
    let status = {
      pcName: '书房电脑',
      online: true,
      dsh: { state: 'running', quotas: snapshotOf(62) },
    }
    const { page, relayCalls, providerCalls } = await openPage({
      paired: true,
      relayStatus: () => status,
    })
    await page.getByTestId('sider-quotas').waitFor()
    assert.deepEqual(await siderRows(page), ['智谱 GLM5 小时 62% · 本周 80%', 'Kimi¥49.59'])
    assert.ok(relayCalls.includes('/_dfy/api/status'), '启动时向中转要电脑的状态')

    const cell = await openQuotaSettings(page)
    await cell.getByText(/显示电脑「书房电脑」上 DSH 里第三方模型的额度/).waitFor()
    await cell
      .getByTestId('quota-updated')
      .getByText(`电脑「书房电脑」${clock(now)} 更新`)
      .waitFor()
    assert.equal(await cell.getByTestId('quota-entry').count(), 3)
    // 刷新：重新向中转要（电脑那边更新过了）
    status = { ...status, dsh: { ...status.dsh, quotas: snapshotOf(30) } }
    const before = relayCalls.length
    await cell.getByTestId('quota-refresh').click()
    await page.getByTestId('sider-quota').filter({ hasText: '5 小时 30%' }).waitFor()
    assert.ok(relayCalls.length > before)
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'quota-settings-phone.png') })
    }
    await closeSettings(page)

    // 电脑是旧版，没有额度：侧边栏不显示，设置里提示
    status = { pcName: '书房电脑', online: true, dsh: { state: 'running' } }
    await page.getByTestId('sider-quota').first().click()
    await page.getByTestId('sider-quotas').waitFor({ state: 'detached' })
    const old = await openQuotaSettings(page)
    await old.getByText(/电脑上还没有同步过额度/).waitFor()
    assert.equal(await old.getByTestId('quota-entry').count(), 0)
    assert.deepEqual(providerCalls, [])
    await page.context().close()
  }

  // 3. 网页版没配对：提示去配对，不请求中转
  {
    const { page, relayCalls } = await openPage({ relayStatus: () => ({}) })
    const cell = await openQuotaSettings(page)
    await cell.getByText(/在「远程操控」里和电脑配对后/).waitFor()
    assert.equal(await cell.getByTestId('quota-refresh').count(), 0)
    assert.equal(await page.getByTestId('sider-quotas').count(), 0)
    assert.deepEqual(relayCalls, [])
    assert.equal(await page.evaluate(() => localStorage.getItem('dafeiyu:quota-keys')), null)
    await page.context().close()
  }

  assert.deepEqual(failures, [])
  console.log(
    '✓ 其他平台额度界面测试通过（电脑版主进程的额度、定时通知、刷新、只读列表、删掉旧 Key；手机同步配对电脑的额度、旧版电脑、没配对）'
  )
} finally {
  await browser.close()
  server.close()
}
