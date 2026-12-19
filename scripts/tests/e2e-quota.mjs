// 其他平台额度界面测试（各平台的接口用 Playwright 拦截，返回实测的响应格式）：
//  1. 网页版（iOS 网页应用）：设置 → 数据管理 → 其他平台额度 → 添加：Key 不对不保存、提示原因；
//     Key 对了保存、侧边栏显示余额；同一把 Key 不重复添加；编程套餐显示剩余百分比；刷新页面后还在；删除。
//     网页里查不了的 Kimi Code 不能添加，旧数据里有也不发请求、侧边栏不显示。
//  2. 电脑版（模拟 window.dafeiyuDesktop）：侧边栏自动显示 DSH 里已加的模型的额度，查不了套餐的不显示；
//     设置里标明来自 DSH、不能删除；手动添加的交给主进程查（包括 Kimi Code），页面自己不发请求。
// DSH 设置的读取和主进程的查询由 desktop/scripts/test-dsh-quota.mjs 覆盖。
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

const KIMI_KEY = 'sk-kimi-right'
const GLM_KEY = 'glm-plan.key'
const now = Date.now()
const glmPlan = {
  code: 200,
  msg: '操作成功',
  success: true,
  data: {
    limits: [
      {
        type: 'TOKENS_LIMIT',
        unit: 3,
        number: 5,
        percentage: 38,
        nextResetTime: now + 2 * 3600_000,
      },
      {
        type: 'TOKENS_LIMIT',
        unit: 6,
        number: 1,
        percentage: 20,
        nextResetTime: now + 3 * 86400_000,
      },
    ],
    level: 'pro',
  },
}

/** 拦截各平台的额度接口，记下页面发出的请求 */
const routeProviders = async (context) => {
  const requests = []
  const cors = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }
  const reply = (route, status, body) =>
    route.fulfill({ status, headers: cors, body: JSON.stringify(body) })
  await context.route('https://api.deepseek.com/**', (route) =>
    reply(route, 200, {
      is_available: true,
      balance_infos: [
        {
          currency: 'CNY',
          total_balance: '9.16',
          granted_balance: '0.00',
          topped_up_balance: '9.16',
        },
      ],
    })
  )
  await context.route('https://api.moonshot.cn/**', (route) => {
    const request = route.request()
    requests.push(['moonshot', request.url(), request.headers().authorization])
    return request.headers().authorization === `Bearer ${KIMI_KEY}`
      ? reply(route, 200, {
          code: 0,
          data: { available_balance: 49.58894, voucher_balance: 46.58893, cash_balance: 3.00001 },
          status: true,
        })
      : reply(route, 401, {
          error: { message: 'Invalid Authentication', type: 'invalid_authentication_error' },
        })
  })
  await context.route('https://open.bigmodel.cn/**', (route) => {
    const request = route.request()
    requests.push(['zhipu', request.url(), request.headers().authorization])
    return reply(
      route,
      200,
      request.headers().authorization === GLM_KEY
        ? glmPlan
        : { code: 401, msg: 'token expired or incorrect', success: false }
    )
  })
  // 网页里不应该请求 Kimi Code（它不允许网页直连）；电脑版由主进程请求，也不经过页面
  await context.route('https://api.kimi.com/**', (route) => {
    requests.push(['kimi-code', route.request().url()])
    return route.abort()
  })
  return requests
}

/** 页面里运行：模拟 preload 暴露的桌面端接口；额度查询记在 window.__quotaCalls */
const installFakeDesktop = () => {
  const calls = []
  window.__quotaCalls = calls
  const never = () => new Promise(() => {})
  const plan = (windows) => ({ ok: true, result: { type: 'plan', windows } })
  const quota = {
    dshSources: () => {
      calls.push(['dshSources'])
      return Promise.resolve([
        { route: 'glm', displayName: '智谱 GLM', provider: 'zhipu', region: 'cn' },
        { route: 'minimax-cn', provider: 'minimax', region: 'cn' },
      ])
    },
    query: (request) => {
      calls.push(['query', request])
      if (request.route === 'glm') {
        return Promise.resolve(plan([{ unit: 'hour', count: 5, remainingPercent: 55 }]))
      }
      if (request.route === 'minimax-cn') {
        // 按量付费的 Key 查不了套餐额度
        return Promise.resolve({ ok: false, reason: 'no-plan' })
      }
      if (request.target?.provider === 'kimi-code' && request.key === 'sk-kimi-code') {
        return new Promise((resolve) =>
          setTimeout(
            () =>
              resolve(
                plan([
                  { unit: 'hour', count: 5, remainingPercent: 31 },
                  { unit: 'cycle', count: 1, remainingPercent: 90 },
                ])
              ),
            200
          )
        )
      }
      return Promise.resolve({ ok: false, reason: 'invalid-key' })
    },
  }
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
          version: '1.11.0',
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
const openPage = async ({ desktop = false, manual } = {}) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 820 },
    locale: 'zh-CN',
  })
  await context.addInitScript((saved) => {
    // 只在第一次打开时写入初始状态，刷新页面时保留页面自己存的
    if (sessionStorage.getItem('e2e-ready')) {
      return
    }
    sessionStorage.setItem('e2e-ready', '1')
    localStorage.setItem('dafeiyu:api-key', 'sk-test')
    localStorage.setItem('dafeiyu:locale', 'zh-CN')
    localStorage.setItem('dafeiyu:app-mode', 'chat')
    if (saved) {
      localStorage.setItem('dafeiyu:quota-keys', JSON.stringify(saved))
    } else {
      localStorage.removeItem('dafeiyu:quota-keys')
    }
  }, manual ?? null)
  if (desktop) {
    await context.addInitScript(installFakeDesktop)
  }
  const requests = await routeProviders(context)
  const page = await context.newPage()
  page.on('pageerror', (error) => failures.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.getByTestId('sider-balance').waitFor()
  return { page, requests }
}
const openQuotaSettings = async (page) => {
  await page.getByText('设置', { exact: true }).click()
  await page.getByRole('tab', { name: '数据管理' }).click()
  const cell = page.getByTestId('quota-settings')
  await cell.scrollIntoViewIfNeeded()
  return cell
}
const savedKeys = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('dafeiyu:quota-keys') ?? '[]'))
const siderRows = (page) => page.getByTestId('sider-quota').allTextContents()

try {
  // 1. 网页版：手动添加、Key 不对不保存、重复、编程套餐、刷新后还在、删除
  {
    const { page, requests } = await openPage()
    assert.equal(await page.getByTestId('sider-quotas').count(), 0, '没有添加时侧边栏不显示')
    const cell = await openQuotaSettings(page)
    await cell.getByText(/添加其他平台的 API Key 后/).waitFor()
    await cell.getByText(/支持 Kimi 开放平台、硅基流动/).waitFor()
    assert.equal(await cell.getByTestId('quota-entry').count(), 0)

    await cell.getByTestId('quota-add').click()
    const dialog = page.getByRole('dialog', { name: '添加其他平台额度' })
    await dialog.getByRole('button', { name: '平台' }).click()
    const options = await page
      .getByRole('listbox', { name: '平台' })
      .getByRole('option')
      .allTextContents()
    assert.ok(options.includes('Kimi 开放平台（国内站）'), options.join('、'))
    assert.ok(options.includes('智谱 GLM Coding Plan（国内站）'), options.join('、'))
    assert.ok(!options.some((option) => option.startsWith('Kimi Code')), '网页版不能添加 Kimi Code')
    await page.getByRole('option', { name: 'Kimi 开放平台（国内站）' }).click()
    assert.equal(
      await dialog.getByText(/编程套餐要填套餐专用的 Key/).count(),
      0,
      '余额类平台不提示套餐 Key'
    )

    // Key 不对：提示原因，不保存
    const save = dialog.getByTestId('quota-save')
    assert.equal(await save.isDisabled(), true, '没填 Key 不能保存')
    await dialog.getByTestId('quota-key').fill('sk-wrong')
    await save.click()
    await dialog.getByTestId('quota-add-error').getByText('Key 无效或已过期').waitFor()
    assert.deepEqual(await savedKeys(page), [])
    assert.deepEqual(requests.at(-1), [
      'moonshot',
      'https://api.moonshot.cn/v1/users/me/balance',
      'Bearer sk-wrong',
    ])

    // Key 对了：保存，侧边栏显示余额
    await dialog.getByTestId('quota-key').fill(`  ${KIMI_KEY} `)
    await save.click()
    await dialog.waitFor({ state: 'detached' })
    const kimi = cell.getByTestId('quota-entry').filter({ hasText: 'Kimi 开放平台（国内站）' })
    await kimi.getByText('¥49.59（现金 ¥3.00，代金券 ¥46.59）').waitFor()
    await kimi.getByText('手动添加').waitFor()
    assert.deepEqual(
      (await savedKeys(page)).map(({ provider, region, key }) => [provider, region, key]),
      [['moonshot', 'cn', KIMI_KEY]]
    )

    // 同一把 Key 不重复添加
    await cell.getByTestId('quota-add').click()
    await dialog.getByTestId('quota-key').fill(KIMI_KEY)
    const before = requests.length
    await dialog.getByTestId('quota-save').click()
    await dialog.getByTestId('quota-add-error').getByText('这把 Key 已经添加过了').waitFor()
    assert.equal(requests.length, before, '重复的 Key 不再查询')

    // 编程套餐：提示要填套餐 Key，显示剩余百分比
    await dialog.getByRole('button', { name: '平台' }).click()
    await page.getByRole('option', { name: '智谱 GLM Coding Plan（国内站）' }).click()
    await dialog.getByText(/编程套餐要填套餐专用的 Key/).waitFor()
    await dialog.getByTestId('quota-key').fill(GLM_KEY)
    await dialog.getByTestId('quota-save').click()
    await dialog.waitFor({ state: 'detached' })
    await cell
      .getByTestId('quota-entry')
      .filter({ hasText: '智谱 GLM Coding Plan（国内站）' })
      .getByText(/^套餐 pro，5 小时剩 62%（\d\d:\d\d 重置）；本周剩 80%/)
      .waitFor()
    // 智谱的 Key 不带 Bearer
    assert.deepEqual(requests.at(-1), [
      'zhipu',
      'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
      GLM_KEY,
    ])
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'quota-settings-web.png') })
    }

    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await page.getByTestId('sider-quotas').waitFor()
    assert.deepEqual(await siderRows(page), ['Kimi¥49.59', '智谱 GLM5 小时 62% · 本周 80%'])
    if (SHOTS) {
      await page
        .getByTestId('sider-quotas')
        .screenshot({ path: join(SHOTS, 'quota-sider-web.png') })
    }

    // 点一下全部刷新
    const beforeRefresh = requests.length
    await page.getByTestId('sider-quota').first().click()
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="sider-quota"]').length === 2
    )
    await assertEventually(
      () => requests.length === beforeRefresh + 2,
      '点一下侧边栏的额度，两个平台都重新查询'
    )

    // 刷新页面后还在，并且重新查询
    const beforeReload = requests.length
    await page.reload()
    await page.getByTestId('sider-quota').filter({ hasText: '¥49.59' }).waitFor()
    await page.getByTestId('sider-quota').filter({ hasText: '5 小时 62%' }).waitFor()
    assert.ok(requests.length >= beforeReload + 2)

    // 删除
    const settings = await openQuotaSettings(page)
    await settings
      .getByTestId('quota-entry')
      .filter({ hasText: 'Kimi 开放平台（国内站）' })
      .getByTestId('quota-remove')
      .click()
    await assertEventually(
      async () => (await settings.getByTestId('quota-entry').count()) === 1,
      '删除后只剩智谱'
    )
    assert.deepEqual(
      (await savedKeys(page)).map(({ provider }) => provider),
      ['zhipu']
    )
    await page.keyboard.press('Escape')
    assert.deepEqual(await siderRows(page), ['智谱 GLM5 小时 62% · 本周 80%'])
    await page.context().close()
  }

  // 2. 网页版里旧数据有 Kimi Code：不发请求，侧边栏不显示，设置里说明原因
  {
    const { page, requests } = await openPage({
      manual: [{ id: 'k1', provider: 'kimi-code', region: 'cn', key: 'sk-kimi-code' }],
    })
    const cell = await openQuotaSettings(page)
    await cell
      .getByTestId('quota-entry')
      .getByText(/网页版查不了这个平台/)
      .waitFor()
    assert.equal(await page.getByTestId('sider-quotas').count(), 0)
    assert.deepEqual(
      requests.filter(([name]) => name === 'kimi-code'),
      []
    )
    await page.context().close()
  }

  // 3. 电脑版：DSH 里已加的模型自动显示；手动添加交给主进程
  {
    const { page, requests } = await openPage({ desktop: true })
    await page.getByTestId('sider-quotas').waitFor()
    // MiniMax 这把 Key 查不了套餐额度：侧边栏不显示
    assert.deepEqual(await siderRows(page), ['智谱 GLM5 小时 55%'])
    const calls = () => page.evaluate(() => window.__quotaCalls)
    assert.deepEqual((await calls()).slice(0, 3), [
      ['dshSources'],
      ['query', { route: 'glm' }],
      ['query', { route: 'minimax-cn' }],
    ])

    const cell = await openQuotaSettings(page)
    await cell.getByText(/侧边栏会自动显示 DSH 里已添加的第三方模型/).waitFor()
    const glm = cell
      .getByTestId('quota-entry')
      .filter({ hasText: '智谱 GLM Coding Plan（国内站）' })
    await glm.getByText('来自 DSH 里的「智谱 GLM」').waitFor()
    await glm.getByText('DSH', { exact: true }).waitFor()
    assert.equal(await glm.getByTestId('quota-remove').count(), 0, 'DSH 里的不能在这里删除')
    const minimax = cell
      .getByTestId('quota-entry')
      .filter({ hasText: 'MiniMax Token Plan（国内站）' })
    await minimax.getByText(/按量付费的 Key 查不了套餐额度/).waitFor()
    await minimax.getByText('来自 DSH 里的「minimax-cn」').waitFor()

    // 电脑版能添加 Kimi Code，查询交给主进程
    await cell.getByTestId('quota-add').click()
    const dialog = page.getByRole('dialog', { name: '添加其他平台额度' })
    await dialog.getByRole('button', { name: '平台' }).click()
    await page.getByRole('option', { name: 'Kimi Code 会员' }).click()
    await dialog.getByTestId('quota-key').fill('sk-kimi-code')
    await dialog.getByTestId('quota-save').click()
    await dialog.getByRole('button', { name: '正在验证…' }).waitFor()
    await dialog.waitFor({ state: 'detached' })
    await cell
      .getByTestId('quota-entry')
      .filter({ hasText: 'Kimi Code 会员' })
      .getByText('5 小时剩 31%；总额度剩 90%')
      .waitFor()
    assert.deepEqual((await calls()).at(-1), [
      'query',
      { target: { provider: 'kimi-code', region: 'cn' }, key: 'sk-kimi-code' },
    ])
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'quota-settings-desktop.png') })
    }
    await page.keyboard.press('Escape')
    assert.deepEqual(await siderRows(page), [
      '智谱 GLM5 小时 55%',
      'Kimi Code5 小时 31% · 总额度 90%',
    ])

    // 点一下刷新：重新读 DSH 的设置，再查询
    const before = (await calls()).length
    await page.getByTestId('sider-quota').first().click()
    await assertEventually(
      async () => (await calls()).length >= before + 4,
      '刷新时重新读 DSH 的设置并查询三项'
    )
    assert.deepEqual((await calls())[before], ['dshSources'])
    // 页面自己没有请求任何平台
    assert.deepEqual(requests, [])
    await page.context().close()
  }

  assert.deepEqual(failures, [])
  console.log(
    '✓ 其他平台额度界面测试通过（网页版添加、Key 不对、重复、编程套餐、刷新、删除、查不了的平台；电脑版 DSH 里的模型、主进程查询）'
  )
} finally {
  await browser.close()
  server.close()
}

async function assertEventually(check, message, timeout = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await check()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.fail(message)
}
