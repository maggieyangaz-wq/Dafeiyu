// Windows 版「设置 → 远程操控」界面测试：在浏览器里模拟桌面端接口（window.dafeiyuDesktop），验证
//   没填中转时显示填写表单和部署指南（安装包里不带任何中转地址）、注册口令 / 地址不对时的提示、
//   连接成功后的状态、添加手机（二维码 + 中转地址 + 配对码）、手机配对成功后自动关闭、
//   手机列表（正在远程操控、移除、全部移除）、改电脑名称、开关、删除远程记录后回到填写表单、
//   托盘菜单「远程操控设置…」打开这一页，以及「通用设置」里的后台常驻开关。
// 真实的连接、配对和中转由 e2e-remote.mjs 覆盖。
//   node scripts/tests/e2e-remote-settings.mjs [--screenshots <dir>]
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
  '.md': 'text/markdown; charset=utf-8',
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
const BASE = `http://127.0.0.1:${server.address().port}`
const RELAY = 'https://dafeiyu-remote.example.workers.dev'

/** 页面里运行：模拟 preload 暴露的桌面端接口；window.__remote 让测试从外面推送事件 */
const installFakeDesktop = () => {
  const calls = []
  window.__calls = calls
  const noop = () => Promise.resolve()
  const remoteListeners = new Set()
  const navigateListeners = new Set()
  const state = {
    registered: false,
    enabled: false,
    status: 'stopped',
    pcName: 'MY-PC',
    devices: [],
    active: [],
    keepAwake: true,
    onBattery: false,
    notify: true,
    canStartDsh: false,
  }
  const background = { closeToTray: true, openAtLogin: false }
  const snapshot = () => JSON.parse(JSON.stringify(state))
  const emit = (event) => remoteListeners.forEach((listener) => listener(event))
  const changed = () => emit({ type: 'info', info: snapshot() })
  window.__remote = {
    state,
    changed,
    paired: (name) => emit({ type: 'paired', name }),
    navigate: () => navigateListeners.forEach((listener) => listener('remote-settings')),
  }
  const record = (name, ...args) => calls.push([name, ...args])
  window.dafeiyuDesktop = {
    getInfo: () =>
      Promise.resolve({
        version: '1.3.0',
        platform: 'win32',
        arch: 'x64',
        electron: '45',
        chrome: '140',
        userData: 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu',
      }),
    openExternal: (url) => {
      record('openExternal', url)
      return Promise.resolve()
    },
    onNavigate: (listener) => {
      navigateListeners.add(listener)
      return () => navigateListeners.delete(listener)
    },
    update: {
      pick: () => Promise.resolve(null),
      inspect: () => new Promise(() => {}),
      apply: noop,
      pathForFile: () => '',
      check: () => new Promise(() => {}),
      download: () => new Promise(() => {}),
      cancelDownload: noop,
      onProgress: () => () => {},
    },
    dataDir: {
      info: () =>
        Promise.resolve({
          current: 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu',
          defaultDir: 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu',
          isDefault: true,
        }),
      pick: () => Promise.resolve(null),
      planDefault: () => new Promise(() => {}),
      apply: () => new Promise(() => {}),
      open: noop,
    },
    dsh: {
      status: () => Promise.resolve({ state: 'installed', dshVersion: '0.2.2' }),
      install: noop,
      uninstall: noop,
      start: noop,
      stop: noop,
      openWindow: noop,
      openInBrowser: noop,
      onEvent: () => () => {},
      engine: () =>
        Promise.resolve({ use: 'downloaded', downloadDir: 'C:\\x', downloadDirIsDefault: true }),
      detect: () => Promise.resolve([]),
      pickExisting: () => Promise.resolve(null),
      useExisting: noop,
      useDownloaded: noop,
      pickFolder: () => Promise.resolve(null),
      planDefaultFolder: () => new Promise(() => {}),
      setFolder: noop,
    },
    remote: {
      info: () => Promise.resolve(snapshot()),
      register: (relay, key) => {
        record('register', relay, key)
        // Electron 转发主进程的错误时会加上前缀
        const fail = (code) =>
          Promise.reject(
            new Error(`Error invoking remote method 'dfy:remote:register': Error: ${code}`)
          )
        if (!/^https:\/\/[^/]+\.[^/]+\/?$/.test(relay)) {
          return fail('bad-relay')
        }
        if (key !== 'right-key') {
          return fail('bad-key')
        }
        Object.assign(state, {
          relay: relay.replace(/\/$/, ''),
          registered: true,
          enabled: true,
          status: 'online',
        })
        return new Promise((resolve) => setTimeout(() => resolve(snapshot()), 200))
      },
      setEnabled: (enabled) => {
        record('setEnabled', enabled)
        Object.assign(state, { enabled, status: enabled ? 'online' : 'stopped' })
        return Promise.resolve(snapshot())
      },
      pairOffer: () => {
        record('pairOffer')
        return Promise.resolve({
          url: `${state.relay}/_dfy/pair#p=0123456789abcdef0123456789abcdef&s=secret`,
          code: 'K7M2Q9XW',
          expiresAt: Date.now() + 5 * 60_000,
        })
      },
      revoke: (id) => {
        record('revoke', id)
        state.devices = state.devices.filter((device) => device.id !== id)
        state.active = state.active.filter((device) => device.id !== id)
        changed()
        return Promise.resolve()
      },
      revokeAll: () => {
        record('revokeAll')
        state.devices = []
        state.active = []
        changed()
        return Promise.resolve()
      },
      rename: (name) => {
        record('rename', name)
        state.pcName = name
        return Promise.resolve(snapshot())
      },
      forget: () => {
        record('forget')
        Object.assign(state, {
          registered: false,
          enabled: false,
          status: 'stopped',
          devices: [],
          active: [],
        })
        return Promise.resolve(snapshot())
      },
      setOptions: (options) => {
        record('setOptions', options)
        Object.assign(state, options)
        return Promise.resolve(snapshot())
      },
      onEvent: (listener) => {
        remoteListeners.add(listener)
        return () => remoteListeners.delete(listener)
      },
    },
    background: {
      info: () => Promise.resolve({ ...background }),
      set: (change) => {
        record('background', change)
        Object.assign(background, change)
        return Promise.resolve({ ...background })
      },
    },
    workspace: {
      pick: () => Promise.resolve(null),
      list: () => Promise.resolve([]),
      read: () => Promise.resolve(''),
      write: noop,
      remove: noop,
      run: () => Promise.resolve({ exitCode: 0, stdout: '', stderr: '', timedOut: false }),
    },
  }
}

const browser = await chromium.launch()
const failures = []
const shot = async (page, name) => {
  if (SHOTS) {
    await page.screenshot({ path: join(SHOTS, `${name}.png`) })
  }
}
const calls = (page) => page.evaluate(() => window.__calls)

try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    locale: 'zh-CN',
  })
  await context.addInitScript(() => {
    localStorage.setItem('dafeiyu:api-key', 'sk-test')
    localStorage.setItem('dafeiyu:locale', 'zh-CN')
  })
  await context.addInitScript(installFakeDesktop)
  await context.route('https://api.deepseek.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ is_available: true, balance_infos: [] }),
    })
  )
  const page = await context.newPage()
  page.on('pageerror', (error) => failures.push(error.message))
  await page.goto(`${BASE}/`)

  // 1. 托盘菜单「远程操控设置…」直接打开这一页；没填中转时显示表单和指南
  await page.waitForFunction(() => window.__remote)
  await page.getByText('设置', { exact: true }).waitFor()
  await page.evaluate(() => window.__remote.navigate())
  const setup = page.getByTestId('remote-pc-setup')
  await setup.waitFor({ timeout: 10_000 })
  assert.equal(await page.getByTestId('remote-relay').inputValue(), '', '没有内置的中转地址')
  const submit = page.getByTestId('remote-register').getByRole('button')
  assert.equal(await submit.isDisabled(), true, '没填完不能提交')
  const download = page.getByTestId('remote-guide-download')
  assert.equal(await download.getAttribute('href'), 'guides/remote-relay-guide.zh.md')
  assert.match(await download.getAttribute('download'), /部署指南\.md$/)
  const guide = await (await fetch(`${BASE}/guides/remote-relay-guide.zh.md`)).text()
  assert.match(guide, /REGISTER_KEY/)
  assert.match(guide, /deploy\.workers\.cloudflare\.com/)
  await shot(page, 'pc-setup')
  console.log('• 托盘菜单能打开远程操控设置；没有内置中转地址，提供部署指南下载')

  // 2. 地址不对、注册口令不对
  await page.getByTestId('remote-relay').fill('not a url')
  await page.getByTestId('remote-key').fill('wrong')
  await submit.click()
  await page.getByTestId('remote-register-error').getByText('不是大肥鱼的中转').waitFor()
  await page.getByTestId('remote-relay').fill(`${RELAY}/`)
  await submit.click()
  await page.getByTestId('remote-register-error').getByText('注册口令不对').waitFor()
  await shot(page, 'pc-setup-bad-key')
  console.log('• 中转地址、注册口令不对时分别提示')

  // 3. 连接成功
  await page.getByTestId('remote-key').fill('right-key')
  await submit.click()
  await page.getByTestId('remote-pc').waitFor()
  await page.getByTestId('remote-pc-status').getByText('已连接中转').waitFor()
  await page.getByTestId('remote-pc').getByText(RELAY, { exact: true }).waitFor()
  assert.equal(await page.getByTestId('remote-pc-switch').getAttribute('aria-checked'), 'true')
  assert.deepEqual((await calls(page)).filter((c) => c[0] === 'register').at(-1), [
    'register',
    `${RELAY}/`,
    'right-key',
  ])
  console.log('• 填对中转地址和注册口令后连上中转')

  // 4. 添加手机：二维码、中转地址、配对码；手机配对成功后自动关闭
  await page.getByTestId('remote-add-phone').click()
  const offer = page.getByTestId('remote-offer')
  await offer.waitFor()
  assert.equal(await page.getByTestId('remote-offer-code').textContent(), 'K7M2-Q9XW')
  await offer.getByText(RELAY, { exact: true }).waitFor()
  assert.equal(await offer.locator('svg').count(), 1, '二维码')
  await offer.getByText(/\d+ 秒/).waitFor()
  await shot(page, 'pc-add-phone')
  await page.evaluate(() => {
    const { state } = window.__remote
    const now = Date.now()
    state.devices = [
      { id: 'd1', name: 'iPhone', platform: 'ios', createdAt: now, lastSeen: now },
      { id: 'd2', name: 'Pixel 8', platform: 'android', createdAt: now, lastSeen: now - 3600_000 },
    ]
    state.active = [{ id: 'd1', name: 'iPhone', platform: 'ios' }]
    window.__remote.changed()
    window.__remote.paired('iPhone')
  })
  await offer.waitFor({ state: 'detached' })
  await page.getByText('已添加「iPhone」').waitFor()
  console.log('• 添加手机显示二维码、中转地址和配对码，配对成功后自动关闭')

  // 5. 手机列表：正在远程操控、移除一台、全部移除
  const list = page.getByTestId('remote-devices')
  await list.getByText('iPhone', { exact: true }).waitFor()
  await list.getByText('Pixel 8 · Android').waitFor()
  await list.getByText('正在远程操控').waitFor()
  await list.scrollIntoViewIfNeeded()
  await shot(page, 'pc-devices')
  await list.getByRole('button', { name: '移除', exact: true }).nth(1).click()
  await list.getByText('Pixel 8 · Android').waitFor({ state: 'detached' })
  assert.deepEqual(
    (await calls(page)).filter((c) => c[0] === 'revoke'),
    [['revoke', 'd2']]
  )
  assert.equal(await list.getByRole('button', { name: '全部移除' }).count(), 0)
  await page.evaluate(() => {
    const now = Date.now()
    window.__remote.state.devices.push({
      id: 'd3',
      name: 'iPad',
      platform: 'ios',
      createdAt: now,
      lastSeen: now,
    })
    window.__remote.changed()
  })
  await list.getByRole('button', { name: '全部移除' }).click()
  await list.waitFor({ state: 'detached' })
  console.log('• 手机列表：显示正在远程操控，能移除一台或全部移除')

  // 6. 改电脑名称、关掉通知、关掉远程操控
  const pc = page.getByTestId('remote-pc')
  await pc.getByRole('button', { name: '改名' }).click()
  await pc.getByRole('textbox', { name: '电脑名称' }).fill('书房电脑')
  await pc.getByRole('button', { name: '保存' }).click()
  await pc.getByText('书房电脑', { exact: true }).waitFor()
  await pc.getByRole('switch', { name: '有手机开始远程操控时通知我' }).click()
  await page.getByTestId('remote-pc-switch').click()
  await page.getByTestId('remote-pc-status').getByText('已关闭').waitFor()
  assert.equal(await page.getByTestId('remote-add-phone').isDisabled(), true)
  const recorded = await calls(page)
  assert.deepEqual(
    recorded.filter((c) => ['rename', 'setOptions', 'setEnabled'].includes(c[0])),
    [
      ['rename', '书房电脑'],
      ['setOptions', { notify: false }],
      ['setEnabled', false],
    ]
  )
  console.log('• 能改电脑名称、关闭通知和远程操控')

  // 7. 删除远程记录：确认后回到填写表单，中转地址保留
  await page.evaluate(() => {
    window.__remote.state.relay = 'https://dafeiyu-remote.example.workers.dev'
  })
  await pc.getByRole('button', { name: '删除', exact: true }).click()
  // 确认框在设置弹窗上面，是最后一个「删除」
  await page.getByRole('button', { name: '删除', exact: true }).last().click()
  await setup.waitFor()
  assert.equal(await page.getByTestId('remote-relay').inputValue(), RELAY)
  assert.equal(await page.getByTestId('remote-key').inputValue(), '')
  console.log('• 删除远程记录后回到填写表单，保留中转地址')

  // 8. 通用设置：后台常驻
  await page.getByRole('tab', { name: '通用设置' }).click()
  const tray = page.getByTestId('background-close-to-tray')
  const login = page.getByTestId('background-open-at-login')
  await tray.scrollIntoViewIfNeeded()
  assert.equal(await tray.getAttribute('aria-checked'), 'true', '默认关窗口留在后台')
  assert.equal(await login.getAttribute('aria-checked'), 'false', '默认不开机启动')
  await login.click()
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="background-open-at-login"]')
        ?.getAttribute('aria-checked') === 'true'
  )
  await tray.click()
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="background-close-to-tray"]')
        ?.getAttribute('aria-checked') === 'false'
  )
  assert.deepEqual(
    (await calls(page)).filter((c) => c[0] === 'background'),
    [
      ['background', { openAtLogin: true }],
      ['background', { closeToTray: false }],
    ]
  )
  await page.waitForTimeout(400)
  await shot(page, 'pc-background')
  console.log('• 通用设置里能开关「关闭窗口时留在后台」和「开机后台启动」')

  assert.deepEqual(failures, [])
  console.log('✓ remote settings UI test passed')
} catch (error) {
  console.error(error)
  console.error(failures.join('\n'))
  process.exitCode = 1
} finally {
  await browser.close()
  server.close()
}
