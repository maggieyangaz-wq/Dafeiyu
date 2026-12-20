// 停止 DSH 以后，大肥鱼不再占用电脑上已有的 DSH（真实的大肥鱼 + 官方 DSH 桌面版，Windows / Mac）：
//   1. 安装官方 DSH 桌面版（Windows 静默安装；Mac 从 .dmg 拷到 ~/Applications）
//   2. 打开大肥鱼：DSH 引擎页面自动找到它，改用它，启动 dsh web，再停止
//   3. 大肥鱼还开着：DSH 桌面版的文件夹里没有进程在运行；大肥鱼自己也没打开它的任何文件
//      （Windows：app.asar 能改名，DSH 桌面版自己的安装程序能覆盖安装，也就是能更新；Mac：lsof 里没有 .app 里的文件）
//   4. 再启动 DSH，直接退出大肥鱼：DSH 的进程全部结束
// 需要先构建：pnpm build && (cd desktop && npm run build)
//   node desktop/scripts/test-dsh-release.mjs
// 环境变量 DSH_TEST_DESKTOP_URL：官方桌面版安装包 / Mac 的 .dmg（默认 download.deepseek.com；设为 skip 跳过）
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeProcesses, installOfficialDshDesktop, openFilesUnder, processesUnder } from './lib/dsh-desktop.mjs'

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = join(DESKTOP, '..')
const requireRoot = createRequire(join(ROOT, 'package.json'))
const requireDesktop = createRequire(join(DESKTOP, 'package.json'))
const { _electron: electron } = requireRoot('playwright')
const electronPath = requireDesktop('electron')

if (!['win32', 'darwin'].includes(process.platform)) {
  console.log('DSH 桌面版只有 Windows 和 Mac 版，跳过')
  process.exit(0)
}
if (!existsSync(join(DESKTOP, 'dist', 'main.cjs')) || !existsSync(join(DESKTOP, 'dist', 'web', 'index.html'))) {
  console.error('请先构建：pnpm build && (cd desktop && npm run build)')
  process.exit(1)
}

const isWin = process.platform === 'win32'
const work = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'dfy-dsh-release-'))
const userData = join(work, 'user-data')
mkdirSync(userData, { recursive: true })

const env = { ...process.env }
// Electron 不认识某些 NODE_OPTIONS（例如 --use-openssl-ca），测试环境里去掉
delete env.NODE_OPTIONS
delete env.ELECTRON_RUN_AS_NODE

const step = (text) => console.log(`• ${text}`)
const sleep = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms))

const launch = async () => {
  const app = await electron.launch({
    executablePath: electronPath,
    args: [...(isWin ? [] : ['--no-sandbox']), DESKTOP, `--user-data-dir=${userData}`, '--lang=zh-CN'],
    env,
    timeout: 60_000,
  })
  const page = await app.firstWindow()
  await page.waitForFunction(() => Boolean(document.documentElement.dataset.dafeiyuVersion), null, { timeout: 30_000 })
  return { app, page }
}

/** 等 dir 里的进程全部结束；返回最后还在的 */
const waitNoProcesses = async (dir, timeout) => {
  const deadline = Date.now() + timeout
  let left = processesUnder(dir)
  while (left.length && Date.now() < deadline) {
    await sleep(500)
    left = processesUnder(dir)
  }
  return left
}

/** 改名再改回来：有程序打开着这个文件（不允许删除）时 Windows 会拒绝；杀毒软件扫描时可能短暂失败，多试几次 */
const tryRename = async (file) => {
  let lastError
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      renameSync(file, `${file}.dfy-test`)
      renameSync(`${file}.dfy-test`, file)
      return null
    } catch (error) {
      lastError = error
      await sleep(1000)
    }
  }
  return lastError
}

const failures = []
const check = (ok, message) => {
  if (ok) {
    console.log(`  ✓ ${message}`)
  } else {
    console.log(`  ✗ ${message}`)
    failures.push(message)
  }
}

let desktop = null
let app = null
try {
  step('install the official DSH Desktop')
  desktop = await installOfficialDshDesktop(work)
  if (desktop) {
    await run()
  }
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await app?.close().catch(() => {})
  await desktop?.uninstall()
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}

async function run() {
  console.log(`  installed at ${desktop.root}`)

  step('open Dafeiyu, find DSH Desktop on the DSH page and switch to it')
  let page
  ;({ app, page } = await launch())
  const found = await page.evaluate(() => window.dafeiyuDesktop.dsh.detect())
  const item = found.find((entry) => entry.kind === 'desktop')
  assert.ok(item, `DSH Desktop not detected: ${JSON.stringify(found)}`)
  console.log(`  detected DSH Desktop ${item.dshVersion} (Node.js ${item.nodeVersion}) at ${item.root}`)
  await page.evaluate((root) => window.dafeiyuDesktop.dsh.useExisting(root, false), item.root)

  step('start and stop DSH')
  const running = await page.evaluate(() => window.dafeiyuDesktop.dsh.start({ apiKey: 'sk-dafeiyu-test' }))
  assert.equal(running.state, 'running', running.error)
  console.log(`  running: ${processesUnder(desktop.root).length} DSH process(es)`)
  const stopped = await page.evaluate(() => window.dafeiyuDesktop.dsh.stop())
  assert.equal(stopped.state, 'stopped', stopped.error)

  step('Dafeiyu is still open: nothing holds DSH Desktop any more')
  const left = await waitNoProcesses(desktop.root, 5000)
  check(left.length === 0, `no process runs from the DSH Desktop folder after stop${left.length ? `\n${describeProcesses(left)}` : ''}`)
  const appPid = app.process().pid
  const open = openFilesUnder(appPid, desktop.root)
  if (open) {
    check(open.length === 0, `Dafeiyu (pid ${appPid}) has no DSH Desktop file open${open.length ? `: ${open.join(', ')}` : ''}`)
  }
  if (isWin) {
    const asar = join(desktop.root, 'resources', 'app.asar')
    const error = await tryRename(asar)
    check(!error, `resources\\app.asar can be replaced${error ? ` (${error.code ?? error.message})` : ''}`)
    // DSH 桌面版自己更新时就是这样：安装程序先删掉旧文件，再装上新版
    const status = desktop.reinstall()
    check(status === 0, `DSH Desktop's own installer can update it while Dafeiyu is open (exit code ${status})`)
    const again = await page.evaluate(() => window.dafeiyuDesktop.dsh.detect())
    check(
      again.some((entry) => entry.kind === 'desktop'),
      'DSH Desktop is still found after its installer ran'
    )
  }

  step('start DSH again, then quit Dafeiyu while it runs')
  const second = await page.evaluate(() => window.dafeiyuDesktop.dsh.start({ apiKey: 'sk-dafeiyu-test' }))
  assert.equal(second.state, 'running', second.error)
  await app.close()
  app = null
  const afterQuit = await waitNoProcesses(desktop.root, 15_000)
  check(afterQuit.length === 0, `DSH ends with Dafeiyu${afterQuit.length ? `\n${describeProcesses(afterQuit)}` : ''}`)

  assert.deepEqual(failures, [], `${failures.length} check(s) failed`)
  console.log('✓ DSH release test passed')
}
