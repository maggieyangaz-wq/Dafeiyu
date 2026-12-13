// Windows 版“数据存放位置”界面测试：在浏览器里模拟桌面端接口（window.dafeiyuDesktop），
// 验证 设置 → 数据管理 → 数据存放位置：显示当前位置、选不能用的文件夹时提示原因、
// 确认后用选好的位置和界面语言调用 apply、已有数据的文件夹改用、恢复默认位置；
// 以及 DSH 引擎页面的引擎位置：提示并改用电脑上已有的 DSH（桌面版 / npm）、改回下载的引擎、更改下载文件夹。
// 真实的检查与搬移由 desktop/scripts/test-data-dir.mjs、test-dsh-engine.mjs 和 Windows 测试覆盖。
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
const installFakeDesktop = ({ current, isDefault, dsh = {} }) => {
  const calls = []
  const defaultDir = 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu'
  window.__desktopCalls = calls
  window.__picks = []
  window.__folderPicks = []
  window.__existingPicks = []
  const noop = () => Promise.resolve()
  // DSH 引擎：用哪个、下载到哪里
  const engine = {
    use: 'downloaded',
    downloadDir: `${current}\\dsh-engine`,
    downloadDirIsDefault: true,
    downloaded: dsh.downloaded ?? true,
    version: '0.2.2-rc.5',
  }
  // npm 源上的 latest；没给时就是现在装的版本
  const latest = dsh.latest ?? engine.version
  // 下载的引擎正在运行（running）；端口每次启动都不同
  let running = dsh.running ?? false
  let port = 4321
  const known = [...(dsh.detected ?? [])]
  const dshStatus = () =>
    engine.use === 'existing'
      ? {
          state: 'installed',
          dshVersion: engine.existing.dshVersion,
          nodeVersion: engine.existing.nodeVersion,
          installDir: engine.existing.root,
          existing: { ...engine.existing, available: true },
        }
      : {
          state: !engine.downloaded ? 'not-installed' : running ? 'running' : 'installed',
          dshVersion: engine.downloaded ? engine.version : undefined,
          nodeVersion: engine.downloaded ? 'v24.11.0' : undefined,
          installDir: engine.downloadDir,
          ...(running ? { url: `http://127.0.0.1:${port}/?token=t`, workspace: 'D:\\work\\proj' } : {}),
        }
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
      status: () => Promise.resolve(dshStatus()),
      install: noop,
      uninstall: noop,
      checkUpdate: () =>
        Promise.resolve({
          current: engine.version,
          latest,
          newer: latest !== engine.version,
          nodeRange: '>=24.9.0',
          nodeOk: true,
        }),
      update: (options) => {
        calls.push(['update', options.registry])
        // 和主进程一样：运行中时停止、更新、再启动（端口变了）；失败时旧版不动，重新启动原来的版本
        if (running) {
          port++
        }
        if (dsh.updateFails) {
          return new Promise((_, reject) => setTimeout(() => reject(new Error('npm install exited with code 1')), 100))
        }
        engine.version = latest
        return new Promise((resolve) => setTimeout(() => resolve(dshStatus()), 100))
      },
      start: () => {
        calls.push(['start'])
        return Promise.resolve(dshStatus())
      },
      stop: () => {
        calls.push(['stop'])
        return Promise.resolve(dshStatus())
      },
      openInBrowser: noop,
      onEvent: () => () => {},
      engine: () => Promise.resolve({ ...engine }),
      detect: () => {
        calls.push(['detect'])
        return Promise.resolve(dsh.detected ?? [])
      },
      pickExisting: () => {
        calls.push(['pickExisting'])
        const check = window.__existingPicks.shift() ?? null
        if (check?.ok) {
          known.push(check.dsh)
        }
        return new Promise((resolve) => setTimeout(() => resolve(check), 50))
      },
      useExisting: (root, removeDownloaded) => {
        calls.push(['useExisting', root, removeDownloaded])
        engine.use = 'existing'
        engine.existing = known.find((item) => item.root === root)
        engine.existingAvailable = true
        if (removeDownloaded) {
          engine.downloaded = false
        }
        return Promise.resolve(dshStatus())
      },
      useDownloaded: () => {
        calls.push(['useDownloaded'])
        engine.use = 'downloaded'
        return Promise.resolve(dshStatus())
      },
      pickFolder: () => {
        calls.push(['pickFolder'])
        return new Promise((resolve) => setTimeout(() => resolve(window.__folderPicks.shift() ?? null), 50))
      },
      planDefaultFolder: () => new Promise(() => {}),
      setFolder: (target, removeOld) => {
        calls.push(['setFolder', target, removeOld])
        engine.downloadDir = target
        engine.downloadDirIsDefault = false
        return Promise.resolve(dshStatus())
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

  const engineCalls = (page) =>
    page.evaluate(() => window.__desktopCalls.filter((call) => call[0] !== 'detect'))

  // 3. DSH 引擎还没下载：提示电脑上已经装了 DSH 桌面版，直接使用；改回大肥鱼下载的引擎
  {
    const current = 'D:\\Dafeiyu'
    const desktopDsh = {
      kind: 'desktop',
      root: 'C:\\Users\\me\\AppData\\Local\\Programs\\DeepSeek Harness',
      command: 'C:\\Users\\me\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe',
      args: ['--expose-internals', 'cli.js'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      dshVersion: '0.2.2-rc.5',
      nodeVersion: 'v24.21.0',
    }
    const page = await openPage(
      { current, isDefault: false, dsh: { downloaded: false, detected: [desktopDsh] } },
      { mode: 'dsh' }
    )
    const engine = page.getByTestId('dsh-engine')
    await page.getByTestId('dsh-download-dir').getByText('D:\\Dafeiyu\\dsh-engine').waitFor()
    await engine.getByText('默认 · 跟着数据存放位置').waitFor()
    await engine.getByRole('radio', { name: '大肥鱼下载', checked: true }).waitFor()
    await page
      .getByTestId('dsh-detected')
      .getByText('电脑上已经装了 DSH 桌面版 0.2.2-rc.5，可以直接用，不用再下载约 1 GB。')
      .waitFor()
    await page.getByRole('button', { name: '安装 DSH 引擎' }).waitFor()
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'dsh-engine-detected.png') })
    }

    await page.getByRole('button', { name: '直接使用' }).click()
    const dialog = page.getByRole('dialog', { name: '使用电脑上已有的 DSH' })
    await dialog.getByText(desktopDsh.root).waitFor()
    await dialog.getByRole('radio', { name: /DSH 桌面版 · dsh 0\.2\.2-rc\.5 · Node\.js v24\.21\.0/, checked: true }).waitFor()
    // 还没下载过引擎：没有“删除下载的引擎”选项
    assert.equal(await dialog.getByRole('checkbox').count(), 0)
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'dsh-engine-existing-dialog.png') })
    }
    await page.getByTestId('dsh-existing-use').click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByTestId('dsh-existing-root').getByText(desktopDsh.root).waitFor()
    await engine.getByRole('radio', { name: '电脑上已有的 DSH', checked: true }).waitFor()
    await page.getByText('dsh 0.2.2-rc.5 · Node.js v24.21.0').waitFor()
    await page.getByRole('button', { name: '启动' }).waitFor()
    // 已有的 DSH 不归大肥鱼管：没有安装、重新安装、卸载和下载源
    for (const name of ['安装 DSH 引擎', '重新安装', '卸载']) {
      assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, name)
    }
    assert.equal(await page.getByText('下载源').count(), 0)
    assert.equal(await page.getByTestId('dsh-detected').count(), 0)
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'dsh-engine-existing.png') })
    }

    await engine.getByRole('radio', { name: '大肥鱼下载' }).click()
    await page.getByTestId('dsh-download-dir').waitFor()
    await page.getByText('下载源').waitFor()
    assert.deepEqual(await engineCalls(page), [
      ['useExisting', desktopDsh.root, false],
      ['useDownloaded'],
    ])
    await page.context().close()
  }

  // 4. 已下载的引擎：更改下载文件夹（拒绝原因、确认搬移）；浏览选择已有的 DSH（找不到、Node.js 太旧、npm 安装的 dsh）
  {
    const current = 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu'
    const page = await openPage({ current, isDefault: true, dsh: { downloaded: true, detected: [] } }, { mode: 'dsh' })
    const engine = page.getByTestId('dsh-engine')
    await page.getByTestId('dsh-download-dir').getByText(`${current}\\dsh-engine`).waitFor()
    await page.getByRole('button', { name: '卸载' }).waitFor()
    assert.equal(await page.getByTestId('dsh-detected').count(), 0)

    await page.evaluate(() =>
      window.__folderPicks.push({ ok: false, reason: 'inside-data', target: 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu\\x' })
    )
    await page.getByTestId('dsh-folder-change').click()
    await engine.getByText('不能放在数据存放位置里面。想让引擎跟着数据走，请点「恢复默认位置」').waitFor()

    await page.evaluate((from) =>
      window.__folderPicks.push({
        ok: true,
        mode: 'move',
        current: `${from}\\dsh-engine`,
        target: 'D:\\Tools\\dsh-engine',
        targetIsDefault: false,
        currentInstalled: true,
        sizeBytes: 1.1 * 1024 * 1024 * 1024,
        sameVolume: false,
      })
    , current)
    await page.getByTestId('dsh-folder-change').click()
    const folderDialog = page.getByRole('dialog', { name: '更改 DSH 引擎下载位置' })
    await folderDialog.getByText('→ D:\\Tools\\dsh-engine').waitFor()
    await folderDialog.getByText('把已下载的引擎（约 1.1 GB）搬到新位置').waitFor()
    await folderDialog.getByText('跨磁盘复制可能需要几分钟').waitFor()
    await folderDialog.getByText('放在这里后，引擎和数据存放位置互不影响').waitFor()
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'dsh-engine-folder.png') })
    }
    await page.getByTestId('dsh-folder-apply').click()
    await folderDialog.waitFor({ state: 'detached' })
    await page.getByTestId('dsh-download-dir').getByText('D:\\Tools\\dsh-engine').waitFor()
    await engine.getByRole('button', { name: '恢复默认位置' }).waitFor()

    await engine.getByRole('radio', { name: '电脑上已有的 DSH' }).click()
    const dialog = page.getByRole('dialog', { name: '使用电脑上已有的 DSH' })
    await dialog.getByText('没有自动找到').waitFor()
    await page.evaluate(() => {
      window.__existingPicks.push({ ok: false, reason: 'not-found', path: 'E:\\Stuff' })
      window.__existingPicks.push({
        ok: false,
        reason: 'old-node',
        path: 'C:\\Users\\me\\AppData\\Roaming\\npm',
        dshVersion: '0.2.2-rc.5',
        nodeVersion: 'v22.20.0',
      })
      window.__existingPicks.push({
        ok: true,
        dsh: {
          kind: 'npm',
          root: 'C:\\Users\\me\\AppData\\Roaming\\npm',
          command: 'C:\\Program Files\\nodejs\\node.exe',
          args: ['bin.js'],
          env: {},
          dshVersion: '0.2.2-rc.5',
          nodeVersion: 'v24.11.0',
        },
      })
    })
    const browse = dialog.getByRole('button', { name: '浏览…' })
    await browse.click()
    await dialog.getByText('E:\\Stuff 里没有找到 DSH').waitFor()
    await browse.click()
    await dialog.getByText('找到了 dsh 0.2.2-rc.5，但电脑上的 Node.js v22.20.0 太旧').waitFor()
    await browse.click()
    await dialog.getByRole('radio', { name: /npm 安装的 dsh · dsh 0\.2\.2-rc\.5/, checked: true }).waitFor()
    const remove = dialog.getByRole('checkbox', { name: '同时删除大肥鱼下载的引擎，释放约 1 GB 空间' })
    assert.equal(await remove.isChecked(), false)
    await remove.check()
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'dsh-engine-browse.png') })
    }
    await page.getByTestId('dsh-existing-use').click()
    await page.getByTestId('dsh-existing-root').getByText('C:\\Users\\me\\AppData\\Roaming\\npm').waitFor()
    await engine.getByText('npm 安装的 dsh', { exact: true }).waitFor()
    assert.deepEqual(await engineCalls(page), [
      ['pickFolder'],
      ['pickFolder'],
      ['setFolder', 'D:\\Tools\\dsh-engine', false],
      ['pickExisting'],
      ['pickExisting'],
      ['pickExisting'],
      ['useExisting', 'C:\\Users\\me\\AppData\\Roaming\\npm', true],
    ])
    await page.context().close()
  }

  // 5. 下载的引擎有官方新版：打开页面就查到，点「更新 DSH」调用 update（用选的下载源），更新后显示已是最新
  {
    const current = 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu'
    const page = await openPage(
      { current, isDefault: true, dsh: { downloaded: true, detected: [], latest: '0.3.0' } },
      { mode: 'dsh' }
    )
    const row = page.getByTestId('dsh-update')
    await row.getByText('有新版 dsh 0.3.0（现在 0.2.2-rc.5）').waitFor()
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'dsh-update-available.png') })
    }
    await row.getByTestId('dsh-update-button').click()
    await row.getByText('已是官方最新版（0.3.0）').waitFor()
    await page.getByText('dsh 0.3.0 · Node.js v24.11.0').waitFor()
    assert.deepEqual(await engineCalls(page), [['update', 'https://registry.npmjs.org']])

    // 再点「检查更新」：仍是最新
    await page.getByTestId('dsh-update-check').click()
    await row.getByText('已是官方最新版（0.3.0）').waitFor()
    await page.context().close()

    // 下载源选国内镜像：更新用 npmmirror
    const mirrorPage = await openPage(
      { current, isDefault: true, dsh: { downloaded: true, detected: [], latest: '0.3.0' } },
      { mode: 'dsh' }
    )
    await mirrorPage.evaluate(() => localStorage.setItem('dafeiyu:dsh-mirror', 'china'))
    await mirrorPage.reload()
    await mirrorPage.getByTestId('dsh-update').getByText('有新版 dsh 0.3.0（现在 0.2.2-rc.5）').waitFor()
    await mirrorPage.getByTestId('dsh-update-button').click()
    await mirrorPage.getByTestId('dsh-update').getByText('已是官方最新版（0.3.0）').waitFor()
    assert.deepEqual(await engineCalls(mirrorPage), [['update', 'https://registry.npmmirror.com']])
    await mirrorPage.context().close()
  }

  // 6. DSH 正在运行时有新版：工作台顶栏「有新版」→「更新 DSH」先确认，确认后只调用 update
  //    （停止、更新、重新启动都由主进程做，界面不再自己启动），更新好回到工作台显示新版本；
  //    更新失败时留在「引擎与日志」显示错误，回到工作台还是原来的版本在运行
  {
    const current = 'C:\\Users\\me\\AppData\\Roaming\\Dafeiyu'
    const page = await openPage(
      { current, isDefault: true, dsh: { downloaded: true, running: true, detected: [], latest: '0.3.0' } },
      { mode: 'dsh' }
    )
    const workbench = page.getByTestId('dsh-workbench')
    await workbench.getByText('运行中 · dsh 0.2.2-rc.5 · proj').waitFor()
    await page.getByTestId('dsh-update-badge').click()
    await page.getByTestId('dsh-update').getByText('有新版 dsh 0.3.0（现在 0.2.2-rc.5）').waitFor()
    await page.getByTestId('dsh-update-button').click()
    await page
      .getByRole('dialog')
      .getByText('装好 dsh 0.3.0 后自动重新启动，更新失败时也会重新启动原来的版本')
      .waitFor()
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'dsh-update-running-confirm.png') })
    }
    await page.getByTestId('dsh-update-confirm').click()
    await workbench.getByText('运行中 · dsh 0.3.0 · proj').waitFor()
    await page.getByTestId('dsh-update').waitFor({ state: 'detached' })
    assert.equal(await page.getByTestId('dsh-webview').getAttribute('src'), 'http://127.0.0.1:4322/?token=t')
    assert.deepEqual(await engineCalls(page), [['update', 'https://registry.npmjs.org']])
    await page.context().close()

    const failing = await openPage(
      {
        current,
        isDefault: true,
        dsh: { downloaded: true, running: true, detected: [], latest: '0.3.0', updateFails: true },
      },
      { mode: 'dsh' }
    )
    await failing.getByTestId('dsh-update-badge').click()
    await failing.getByTestId('dsh-update-button').click()
    await failing.getByTestId('dsh-update-confirm').click()
    await failing.getByText('✗ npm install exited with code 1').waitFor()
    await failing.getByTestId('dsh-update').getByText('有新版 dsh 0.3.0（现在 0.2.2-rc.5）').waitFor()
    if (SHOTS) {
      await failing.screenshot({ path: join(SHOTS, 'dsh-update-running-failed.png') })
    }
    await failing.getByTestId('dsh-back').click()
    await failing.getByTestId('dsh-workbench').getByText('运行中 · dsh 0.2.2-rc.5 · proj').waitFor()
    assert.deepEqual(await engineCalls(failing), [['update', 'https://registry.npmjs.org']])
    await failing.context().close()
  }

  assert.deepEqual(failures, [])
  console.log(
    '✓ Windows 数据存放位置与 DSH 引擎位置界面测试通过（显示位置、拒绝原因、确认搬移、改用已有数据、恢复默认、使用已有的 DSH、更改下载位置、检查和更新 DSH、运行中更新）'
  )
} finally {
  await browser.close()
  server.close()
}
