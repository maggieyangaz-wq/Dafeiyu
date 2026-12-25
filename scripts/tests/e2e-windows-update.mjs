// Windows 版“关于与更新”界面测试：在浏览器里模拟桌面端接口（window.dafeiyuDesktop），
// 验证“检查更新 → 下载并安装（进度、取消、重试）→ 立即升级并重启”和“上传更新包”两种方式同时可用。
// 真实的下载、校验与安装由 desktop/scripts/test-online-update.mjs 和 Windows 升级测试覆盖。
//   node scripts/tests/e2e-windows-update.mjs [--screenshots <dir>]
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

/** 页面里运行：模拟 preload 暴露的桌面端接口，调用记录在 window.__desktopCalls */
const installFakeDesktop = () => {
  const calls = []
  const listeners = new Set()
  const release = {
    version: '9.9.9',
    notes: '- 新功能：检查更新\n- 测试用发布说明',
    publishedAt: '2026-12-08T00:00:00Z',
    pageUrl: 'https://github.com/maggieyangaz-wq/Dafeiyu/releases/tag/v9.9.9',
    assetName: 'Dafeiyu-9.9.9-Windows-x64-Update.zip',
    size: 100 * 1024 * 1024,
  }
  let pendingDownload = null
  const emit = (received) => {
    for (const listener of listeners) {
      listener({ version: '9.9.9', received, total: release.size })
    }
  }
  const okInspection = {
    ok: true,
    path: 'C:\\Temp\\dafeiyu-online-update\\Dafeiyu-9.9.9-Windows-x64-Update.zip',
    currentVersion: '1.1.0',
    manifest: {
      app: 'dafeiyu',
      kind: 'windows-installer',
      platform: 'win32',
      arch: 'x64',
      version: '9.9.9',
    },
  }
  const noop = () => Promise.resolve()
  window.__desktopCalls = calls
  window.__finishDownload = () => {
    emit(release.size)
    pendingDownload?.(okInspection)
  }
  window.dafeiyuDesktop = {
    getInfo: () =>
      Promise.resolve({
        version: '1.1.0',
        platform: 'win32',
        arch: 'x64',
        electron: '45',
        chrome: '140',
        userData: 'C:\\',
      }),
    openExternal: (url) => {
      calls.push(['openExternal', url])
      return Promise.resolve()
    },
    update: {
      pick: () => {
        calls.push(['pick'])
        return Promise.resolve({
          ...okInspection,
          path: 'C:\\Users\\me\\Downloads\\Dafeiyu-9.9.9-Windows-x64-Update.zip',
        })
      },
      inspect: (path) => Promise.resolve({ ...okInspection, path }),
      apply: (path) => {
        calls.push(['apply', path])
        return new Promise(() => {})
      },
      pathForFile: () => '',
      check: () => {
        calls.push(['check'])
        return new Promise((resolve) =>
          setTimeout(() => resolve({ status: 'available', currentVersion: '1.1.0', release }), 200)
        )
      },
      download: () => {
        calls.push(['download'])
        return new Promise((resolve) => {
          setTimeout(() => emit(45 * 1024 * 1024), 50)
          pendingDownload = resolve
        })
      },
      cancelDownload: () => {
        calls.push(['cancelDownload'])
        // 第一次下载被取消；之后的下载由测试调用 __finishDownload 完成
        pendingDownload?.({ ok: false, path: '', currentVersion: '1.1.0', reason: 'cancelled' })
        pendingDownload = null
        return Promise.resolve()
      },
      onProgress: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    dsh: {
      status: () => Promise.resolve({ state: 'not-installed', installDir: 'C:\\dsh' }),
      install: noop,
      uninstall: noop,
      start: noop,
      stop: noop,
      openInBrowser: noop,
      onEvent: () => () => {},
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
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 820 },
    locale: 'zh-CN',
  })
  await context.addInitScript(() => {
    localStorage.setItem('dafeiyu:api-key', 'sk-test')
    localStorage.setItem('dafeiyu:locale', 'zh-CN')
  })
  await context.addInitScript(installFakeDesktop)
  const page = await context.newPage()
  const failures = []
  page.on('pageerror', (error) => failures.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.getByText('设置', { exact: true }).click()
  await page.getByRole('tab', { name: '关于与更新' }).click()

  const status = page.getByTestId('online-update-status')
  await status.getByText('从 GitHub 发布页获取新版本').waitFor()
  // 两种方式同时存在
  await page.getByText('上传更新包', { exact: true }).first().waitFor()
  await page.getByText('把更新包拖到这里').waitFor()

  // 检查更新 → 发现新版本
  await page.getByTestId('check-update').click()
  await status.getByText('发现新版本 9.9.9 · 100 MB').waitFor()
  await page.getByText('v9.9.9 更新内容').click()
  await page.getByText('测试用发布说明').waitFor()
  if (SHOTS) {
    await page.screenshot({ path: join(SHOTS, 'windows-update-available.png') })
  }

  // 下载 → 显示进度 → 取消 → 重试
  await page.getByTestId('download-update').click()
  await status.getByText('正在下载 9.9.9：45%（45 MB / 100 MB）').waitFor()
  assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '45')
  if (SHOTS) {
    await page.screenshot({ path: join(SHOTS, 'windows-update-downloading.png') })
  }
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await status.getByText('下载更新失败：已取消').waitFor()
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await status.getByText('正在下载 9.9.9：45%').waitFor()
  await page.evaluate(() => window.__finishDownload())

  // 下载完成并校验 → 立即升级并重启
  await status.getByText('新版本 9.9.9 已下载并通过校验').waitFor()
  if (SHOTS) {
    await page.screenshot({ path: join(SHOTS, 'windows-update-ready.png') })
  }
  await page.getByTestId('apply-online-update').click()
  await status.getByText('正在启动安装程序，应用即将关闭').waitFor()

  // 上传更新包仍然可用
  await page.getByRole('button', { name: '上传更新包', exact: true }).click()
  await page.getByText('更新包有效：1.1.0 → 9.9.9').waitFor()
  await page.getByTestId('apply-update').waitFor()

  const calls = await page.evaluate(() => window.__desktopCalls)
  assert.deepEqual(
    calls.map((call) => call[0]),
    ['check', 'download', 'cancelDownload', 'download', 'apply', 'pick']
  )
  assert.equal(calls[4][1], 'C:\\Temp\\dafeiyu-online-update\\Dafeiyu-9.9.9-Windows-x64-Update.zip')

  // 各平台各自发布：这个平台的安装包还没补上时，说明要等一等，而不是「检查更新失败」
  for (const [platform, name] of [
    ['win32', 'Windows'],
    ['darwin', 'Mac'],
  ]) {
    const waiting = await context.newPage()
    waiting.on('pageerror', (error) => failures.push(error.message))
    await waiting.addInitScript((value) => {
      window.dafeiyuDesktop.platform = value
      window.dafeiyuDesktop.update.check = () =>
        Promise.resolve({ status: 'preparing', currentVersion: '1.1.0', latestVersion: '9.9.9' })
    }, platform)
    await waiting.goto(`http://127.0.0.1:${server.address().port}/`)
    await waiting.getByText('设置', { exact: true }).click()
    await waiting.getByRole('tab', { name: '关于与更新' }).click()
    await waiting.getByTestId('check-update').click()
    await waiting
      .getByTestId('online-update-status')
      .getByText(`新版本 9.9.9 已发布，${name} 安装包还没补上，请过一会儿再检查`)
      .waitFor()
    // 可以再点一次检查
    assert.equal(await waiting.getByTestId('check-update').isEnabled(), true)
    if (SHOTS) {
      await waiting.screenshot({ path: join(SHOTS, `${platform}-update-preparing.png`) })
    }
    await waiting.close()
  }

  // 安卓：从 GitHub 查到新版本，但安装包还没补上；补上以后再检查就能下载
  const android = await browser.newContext({ viewport: { width: 412, height: 915 } })
  const phone = await android.newPage()
  phone.on('pageerror', (error) => failures.push(error.message))
  await phone.addInitScript(() => {
    localStorage.setItem('dafeiyu:api-key', 'sk-test')
    localStorage.setItem('dafeiyu:locale', 'zh-CN')
    // 让 Capacitor 认为运行在安卓应用里；原生插件调用发到这里，不会有回应
    window.androidBridge = { postMessage: () => {} }
  })
  let assets = []
  await phone.route('https://api.github.com/**', (route) =>
    route.fulfill({
      json: { tag_name: 'v9.9.9', html_url: '', published_at: '', body: '', assets },
      headers: { 'Access-Control-Allow-Origin': '*' },
    })
  )
  await phone.goto(`http://127.0.0.1:${server.address().port}/`)
  await phone.getByRole('button', { name: '打开边栏' }).click()
  await phone.getByText('设置', { exact: true }).click()
  await phone.getByRole('tab', { name: '关于与更新' }).click()
  const checkButton = phone.getByRole('button', { name: '检查更新', exact: true })
  await checkButton.click()
  await phone.getByText('新版本 9.9.9 已发布，安卓安装包还没补上，请过一会儿再检查').waitFor()
  if (SHOTS) {
    await phone.screenshot({ path: join(SHOTS, 'android-update-preparing.png') })
  }
  assets = [
    {
      name: 'Dafeiyu-9.9.9-Android.apk',
      browser_download_url: 'https://example.com/a.apk',
      size: 1,
    },
  ]
  await checkButton.click()
  await phone.getByText('发现新版本 9.9.9').waitFor()
  await phone.getByRole('button', { name: '下载安装包' }).waitFor()
  await android.close()

  assert.deepEqual(failures, [])
  console.log(
    '✓ 更新界面测试通过（检查更新、下载进度、取消重试、升级；上传更新包；各平台安装包还没补上）'
  )
} finally {
  await browser.close()
  server.close()
}
