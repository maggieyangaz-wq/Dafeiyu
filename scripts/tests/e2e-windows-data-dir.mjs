// Windows 版“数据存放位置”界面测试：在浏览器里模拟桌面端接口（window.dafeiyuDesktop），
// 验证 设置 → 数据管理 → 数据存放位置：显示当前位置、选不能用的文件夹时提示原因、
// 确认后用选好的位置和界面语言调用 apply、已有数据的文件夹改用、恢复默认位置，以及 DSH 面板里的安装位置入口。
// 真实的检查与搬移由 desktop/scripts/test-data-dir.mjs 和 Windows 安装测试覆盖。
//   node scripts/tests/e2e-windows-data-dir.mjs [--screenshots <dir>]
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

/** 页面里运行：模拟 preload 暴露的桌面端接口；pick 依次返回 window.__picks 里的结果 */
const installFakeDesktop = ({ current, isDefault }) => {
  const calls = []
  const defaultDir = 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu'
  window.__desktopCalls = calls
  window.__picks = []
  const noop = () => Promise.resolve()
  window.dafeiyuDesktop = {
    getInfo: () =>
      Promise.resolve({
        version: '1.1.0',
        platform: 'win32',
        arch: 'x64',
        electron: '45',
        chrome: '140',
        userData: current,
      }),
    openExternal: noop,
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
      info: () => Promise.resolve({ current, defaultDir, isDefault }),
      pick: () => {
        calls.push(['pick'])
        return new Promise((resolve) => setTimeout(() => resolve(window.__picks.shift() ?? null), 100))
      },
      planDefault: () => {
        calls.push(['planDefault'])
        return Promise.resolve({
          ok: true,
          mode: 'move',
          current,
          target: defaultDir,
          targetIsDefault: true,
          sizeBytes: 300 * 1024 * 1024,
          sameVolume: false,
        })
      },
      apply: (target, locale) => {
        calls.push(['apply', target, locale])
        // 真实应用会在这里关闭并重新打开
        return new Promise(() => {})
      },
      open: () => {
        calls.push(['open'])
        return Promise.resolve()
      },
    },
    dsh: {
      status: () =>
        Promise.resolve({
          state: 'installed',
          dshVersion: '1.2.0',
          nodeVersion: 'v24.11.0',
          installDir: `${current}\\dsh-engine`,
        }),
      install: noop,
      uninstall: noop,
      start: noop,
      stop: noop,
      openWindow: noop,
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
const failures = []
const openPage = async (desktop, { mode } = {}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'zh-CN' })
  await context.addInitScript((appMode) => {
    localStorage.setItem('dafeiyu:api-key', 'sk-test')
    localStorage.setItem('dafeiyu:locale', 'zh-CN')
    if (appMode) {
      localStorage.setItem('dafeiyu:app-mode', appMode)
    }
  }, mode ?? null)
  await context.addInitScript(installFakeDesktop, desktop)
  const page = await context.newPage()
  page.on('pageerror', (error) => failures.push(error.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  return page
}
const openDataSettings = async (page) => {
  await page.getByText('设置', { exact: true }).click()
  await page.getByRole('tab', { name: '数据管理' }).click()
  const cell = page.getByTestId('data-dir')
  await cell.scrollIntoViewIfNeeded()
  return cell
}

try {
  // 1. 默认位置：显示路径与“默认”，选了不能用的文件夹提示原因，再选一个能用的确认
  {
    const current = 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu'
    const page = await openPage({ current, isDefault: true })
    const cell = await openDataSettings(page)
    await cell.getByText('数据存放位置').waitFor()
    await page.getByTestId('data-dir-current').getByText(current).waitFor()
    await cell.getByText('默认', { exact: true }).waitFor()
    assert.equal(await cell.getByText('恢复默认位置').count(), 0)
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'data-dir-default.png') })
    }

    await page.evaluate(() =>
      window.__picks.push({ ok: false, reason: 'not-empty', target: 'D:\\Photos\\Dafeiyu' })
    )
    await page.getByTestId('data-dir-change').click()
    await cell.getByText('D:\\Photos\\Dafeiyu 里已经有别的文件，请选一个空文件夹').waitFor()

    await page.evaluate(() =>
      window.__picks.push({
        ok: false,
        reason: 'no-space',
        target: 'E:\\Dafeiyu',
        needBytes: 1300 * 1024 * 1024,
        freeBytes: 200 * 1024 * 1024,
      })
    )
    await page.getByTestId('data-dir-change').click()
    await cell.getByText('磁盘空间不够：需要约 1.3 GB，只剩 200 MB').waitFor()

    await page.evaluate((from) =>
      window.__picks.push({
        ok: true,
        mode: 'move',
        current: from,
        target: 'D:\\Dafeiyu',
        targetIsDefault: false,
        sizeBytes: 1.2 * 1024 * 1024 * 1024,
        sameVolume: false,
      })
    , current)
    await page.getByTestId('data-dir-change').click()
    const dialog = page.getByRole('dialog', { name: '更改数据存放位置' })
    await dialog.getByText('→ D:\\Dafeiyu').waitFor()
    await dialog.getByText('把数据（约 1.2 GB）搬到新位置').waitFor()
    await dialog.getByText('跨磁盘复制可能需要几分钟').waitFor()
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'data-dir-confirm.png') })
    }
    // 取消不调用 apply
    await dialog.getByRole('button', { name: '取消' }).click()
    await dialog.waitFor({ state: 'detached' })

    await page.evaluate((from) =>
      window.__picks.push({
        ok: true,
        mode: 'move',
        current: from,
        target: 'D:\\Dafeiyu',
        targetIsDefault: false,
        sizeBytes: 1.2 * 1024 * 1024 * 1024,
        sameVolume: false,
      })
    , current)
    await cell.getByRole('button', { name: '打开' }).click()
    await page.getByTestId('data-dir-change').click()
    await page.getByTestId('data-dir-apply').click()
    await page.getByRole('button', { name: '正在重启…' }).waitFor()
    const calls = await page.evaluate(() => window.__desktopCalls)
    assert.deepEqual(calls, [
      ['pick'],
      ['pick'],
      ['pick'],
      ['open'],
      ['pick'],
      ['apply', 'D:\\Dafeiyu', 'zh-CN'],
    ])
    await page.context().close()
  }

  // 2. 自定义位置：已有数据的文件夹改用；恢复默认位置
  {
    const current = 'D:\\Dafeiyu'
    const page = await openPage({ current, isDefault: false })
    const cell = await openDataSettings(page)
    await page.getByTestId('data-dir-current').getByText(current).waitFor()
    await page.evaluate(() =>
      window.__picks.push({
        ok: true,
        mode: 'use-existing',
        current: 'D:\\Dafeiyu',
        target: 'E:\\Backup\\Dafeiyu',
        targetIsDefault: false,
        sizeBytes: 0,
        sameVolume: false,
      })
    )
    await page.getByTestId('data-dir-change').click()
    const dialog = page.getByRole('dialog', { name: '更改数据存放位置' })
    await dialog.getByText('这个文件夹里已经有大肥鱼的数据').waitFor()
    await dialog.getByRole('button', { name: '改用并重启' }).waitFor()
    await dialog.getByRole('button', { name: '取消' }).click()

    await cell.getByRole('button', { name: '恢复默认位置' }).click()
    await dialog.getByText('→ C:\\Users\\me\\AppData\\Roaming\\Dafeiyu').waitFor()
    await dialog.getByText('把数据（约 300 MB）搬到新位置').waitFor()
    await page.getByTestId('data-dir-apply').click()
    const calls = await page.evaluate(() => window.__desktopCalls)
    assert.deepEqual(calls, [
      ['pick'],
      ['planDefault'],
      ['apply', 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu', 'zh-CN'],
    ])
    await page.context().close()
  }

  // 3. DSH 面板显示安装位置，“更改位置”打开 设置 → 数据管理
  {
    const current = 'D:\\Dafeiyu'
    const page = await openPage({ current, isDefault: false }, { mode: 'dsh' })
    await page.getByText('安装位置').waitFor()
    await page.getByText('D:\\Dafeiyu\\dsh-engine').waitFor()
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'data-dir-dsh.png') })
    }
    await page.getByRole('button', { name: '更改位置' }).click()
    await page.getByRole('tab', { name: '数据管理', selected: true }).waitFor()
    await page.getByTestId('data-dir').waitFor()
    await page.context().close()
  }

  assert.deepEqual(failures, [])
  console.log('✓ Windows 数据存放位置界面测试通过（显示位置、拒绝原因、确认搬移、改用已有数据、恢复默认、DSH 入口）')
} finally {
  await browser.close()
  server.close()
}
