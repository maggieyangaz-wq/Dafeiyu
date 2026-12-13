// DSH 引擎端到端测试（纯 Node.js）：下载便携 Node.js 24 → npm 安装比 latest 早一点的 @deepseek-ai/dsh → 启动它 → 检查更新、
// 运行中只更新 dsh 包到 latest（自动停止旧版、装好后重新启动）→ 访问工作台地址 → 停止 → 把数据文件夹搬到别处（与“更改数据存放位置”相同的复制）→
// 在新位置再次启动 → 把引擎单独搬到另一个下载文件夹再启动 →
// 当作“电脑上已有的 DSH”启动（另一份大肥鱼引擎；npm 安装的 dsh + 电脑上的 Node.js）→
// 每次启动都带 --patch（默认工作区放在数据文件夹里），最新的 dsh 必须接受它 →
// Windows / Mac 上再安装官方 DSH 桌面版（Windows 静默安装；Mac 从 .dmg 拷到「应用程序」），自动找到它并用它启动 → 卸载。
// 每次停止后，DSH 所在的文件夹里不能还有进程在运行。
// 用法：node scripts/test-dsh.mjs [--keep]
// 环境变量：DSH_TEST_NODE_MIRROR（默认 https://nodejs.org/dist）、DSH_TEST_REGISTRY（默认 npmjs）、
//           DSH_TEST_DESKTOP_URL（官方桌面版安装包 / Mac 的 .dmg，默认 download.deepseek.com；设为 skip 跳过）
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { describeProcesses, processesUnder } from './lib/dsh-desktop.mjs'

const require = createRequire(import.meta.url)
const { DshCore } = require('../test-dist/dsh-core.cjs')
const { moveDataDir } = require('../test-dist/data-location.cjs')
const {
  compareVersions,
  detectExistingDsh,
  hasDownloadedEngine,
  inspectExistingDsh,
  planEngineFolder,
  registryInstallLocations,
} = require('../test-dist/dsh-engine.cjs')

const keep = process.argv.includes('--keep')
// 下载文件夹不能放在系统临时文件夹里：CI 上用 RUNNER_TEMP
const root = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'dfy-dsh-test-'))
const events = []
const emit = (event) => {
  events.push(event)
  if (event.type === 'log') {
    console.log(`  ${event.line}`)
  } else if (event.type === 'status') {
    console.log(`[status] ${event.status.state}${event.status.error ? ` ${event.status.error}` : ''}`)
  }
}
// 与应用相同的布局：数据文件夹下的 dsh-engine 与 dsh-home；engineDir / existing 对应设置里的引擎选择
const makeCore = (dataDir, { engineDir, existing, dshSpec } = {}) =>
  new DshCore({
    baseDir: engineDir ?? join(dataDir, 'dsh-engine'),
    homeDir: join(dataDir, 'dsh-home'),
    // 与应用相同：dsh web --patch 让 DSH 把默认工作区建在数据文件夹里
    documentsDir: dataDir,
    existing,
    refreshExisting: async (item) => {
      const check = await inspectExistingDsh(item.root)
      return check.ok ? check.dsh : null
    },
    fetch: (url) => fetch(url),
    emit,
    dshSpec,
  })
let core = makeCore(join(root, 'data'))

const nodeMirror = process.env.DSH_TEST_NODE_MIRROR || 'https://nodejs.org/dist'
const registry = process.env.DSH_TEST_REGISTRY || 'https://registry.npmjs.org/'

/** npm 上比 latest 早一点的那个 dsh 版本（模拟“装好以后官方出了新版”）；DSH_TEST_PREVIOUS 可以指定 */
const previousDshVersion = async () => {
  if (process.env.DSH_TEST_PREVIOUS) {
    return process.env.DSH_TEST_PREVIOUS
  }
  const response = await fetch(`${registry.replace(/\/+$/, '')}/@deepseek-ai%2Fdsh`, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  })
  assert.equal(response.status, 200, 'npm registry')
  const packument = await response.json()
  const latest = packument['dist-tags'].latest
  const older = Object.keys(packument.versions)
    .filter((version) => (compareVersions(version, latest) ?? 0) < 0)
    .sort((a, b) => compareVersions(b, a))
  assert.ok(older.length, `no dsh version older than ${latest}`)
  return older[0]
}

// dsh web 启动时不校验 API Key，这里用占位值即可
const API_KEY = 'sk-dafeiyu-test'

/**
 * 启动 dsh web（launch 给了就用它启动，例如运行中更新后的自动重新启动），用令牌登录并打开工作台，再停止；
 * patch：这个 dsh 必须接受 --patch（不用退回不带它启动）
 */
const checkRunning = async (label, { patch = false, launch } = {}) => {
  const before = events.length
  const running = await (launch ? launch() : core.start({ apiKey: API_KEY, workspace: root }))
  assert.equal(running.state, 'running', running.error)
  const patchRejected = events
    .slice(before)
    .some((event) => event.type === 'log' && /does not support --patch/.test(event.line))
  console.log(`  --patch (default workspace in the data folder): ${patchRejected ? 'not supported, started without it' : 'accepted'}`)
  if (patch) {
    assert.equal(patchRejected, false, `${label}: dsh rejected --patch`)
  }
  assert.match(running.url ?? '', /^http:\/\/127\.0\.0\.1:\d+\/\?token=/)
  // 带令牌访问根路径：303 跳转并下发登录 Cookie；带 Cookie 再访问得到工作台页面
  const login = await fetch(running.url, { redirect: 'manual' })
  assert.equal(login.status, 303)
  const cookie = login.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ')
  assert.ok(cookie, 'no login cookie')
  const response = await fetch(new URL(login.headers.get('location') ?? './', running.url), { headers: { cookie } })
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /<html/i)
  const denied = await fetch(new URL('/', running.url))
  assert.equal(denied.status, 401, 'dsh web must require the launch token')
  // 日志里不应出现访问令牌
  const token = new URL(running.url).searchParams.get('token')
  assert.ok(!events.some((event) => event.type === 'log' && event.line.includes(token)), 'token leaked into logs')
  console.log(`✓ dsh web reachable (${label})`)

  const stopped = await core.stop()
  assert.equal(stopped.state, 'stopped', stopped.error)
  // 停止以后 DSH 的进程全部结束（停止就是等它们结束了才返回；留一点时间给系统收尾）
  let left = processesUnder(running.installDir)
  for (let attempt = 0; attempt < 4 && left.length; attempt++) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500))
    left = processesUnder(running.installDir)
  }
  assert.deepEqual(left, [], `${label}: DSH processes left after stop:\n${describeProcesses(left)}`)
  console.log('✓ stopped, no DSH process left')
}

const started = Date.now()
try {
  assert.equal((await core.status()).state, 'not-installed')
  // 先装上一个版本，再用「检查更新 → 更新 DSH」换成官方最新版
  const previous = await previousDshVersion()
  core = makeCore(join(root, 'data'), { dshSpec: previous })
  const first = await core.install({ nodeMirror, registry })
  assert.equal(first.state, 'installed')
  assert.match(first.nodeVersion ?? '', /^v24\./)
  assert.equal(first.dshVersion, previous)
  console.log(`✓ installed node ${first.nodeVersion}, dsh ${first.dshVersion} in ${Math.round((Date.now() - started) / 1000)}s`)
  await checkRunning('previous version')

  core = makeCore(join(root, 'data'))
  const info = await core.checkUpdate(registry)
  console.log(`  update check: ${JSON.stringify(info)}`)
  assert.equal(info.current, previous)
  assert.equal(info.newer, true)
  // 会话和设置（DSH_HOME）更新后原样还在
  const homeMarker = join(root, 'data', 'dsh-home', 'dafeiyu-update-marker.txt')
  writeFileSync(homeMarker, 'keep')
  // 运行中更新：旧版正在运行时「更新 DSH」——停止旧版（连同它派生的进程）、换上新版，
  // 再用原来的 API Key 和工作文件夹自动重新启动；新版能打开工作台，停止后不留进程
  const previousRun = await core.start({ apiKey: API_KEY, workspace: root })
  assert.equal(previousRun.state, 'running', previousRun.error)
  assert.equal(previousRun.dshVersion, previous)
  let installed
  await checkRunning('updated while running', {
    patch: true,
    launch: async () => {
      const updateStarted = Date.now()
      installed = await core.update({ nodeMirror, registry })
      assert.equal(installed.state, 'running', installed.error)
      assert.equal(installed.dshVersion, info.latest)
      assert.equal(installed.workspace, root)
      assert.notEqual(installed.url, previousRun.url)
      console.log(
        `✓ updated dsh ${previous} → ${installed.dshVersion} while it was running, restarted in ${Math.round((Date.now() - updateStarted) / 1000)}s`
      )
      return installed
    },
  })
  assert.equal((await core.status()).state, 'stopped')
  if (info.nodeOk) {
    assert.equal(installed.nodeVersion, first.nodeVersion, 'Node.js should not be downloaded again')
  }
  assert.equal(readFileSync(homeMarker, 'utf8'), 'keep')
  assert.ok(!existsSync(join(root, 'data', 'dsh-engine', 'pkg.new')))
  assert.ok(!existsSync(join(root, 'data', 'dsh-engine', 'pkg.old')))
  assert.equal((await core.checkUpdate(registry)).newer, false)

  // 更改数据存放位置：整个数据文件夹复制到新位置（路径带空格和中文）后，DSH 在新位置照常启动
  const moved = join(root, 'moved drive', '大肥鱼 数据')
  const moveStarted = Date.now()
  const result = await moveDataDir({ from: join(root, 'data'), to: moved, forceCopy: true, commit: () => {} })
  console.log(
    `✓ moved ${result.files} files (${Math.round(result.bytes / 1024 / 1024)} MB) to ${moved} in ${Math.round((Date.now() - moveStarted) / 1000)}s`
  )
  core = makeCore(moved)
  const relocated = await core.status()
  assert.equal(relocated.state, 'installed')
  assert.equal(relocated.dshVersion, installed.dshVersion)
  assert.equal(relocated.installDir, join(moved, 'dsh-engine'))
  await checkRunning('after moving the data folder')

  // 引擎单独放到另一个下载文件夹（与 DSH 引擎页面“下载位置 → 更改”相同的检查和搬移），数据文件夹不动
  const engineFolder = join(root, 'tools drive', 'DSH 引擎')
  const plan = await planEngineFolder({
    picked: engineFolder,
    exact: true,
    current: join(moved, 'dsh-engine'),
    dataDir: moved,
    installDir: join(root, 'install'),
    tempDir: join(root, 'not-used-temp'),
  })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.equal(plan.mode, 'move')
  const engineMoveStarted = Date.now()
  await moveDataDir({ from: plan.current, to: plan.target, commit: () => {} })
  console.log(`✓ moved the engine to ${engineFolder} in ${Math.round((Date.now() - engineMoveStarted) / 1000)}s`)
  assert.ok(hasDownloadedEngine(engineFolder))
  assert.equal(existsSync(join(moved, 'dsh-engine')), false)
  core = makeCore(moved, { engineDir: engineFolder })
  assert.equal((await core.status()).installDir, engineFolder)
  await checkRunning('engine in its own download folder')

  // 电脑上已有的 DSH：另一份大肥鱼下载的引擎
  const otherCopy = await inspectExistingDsh(engineFolder)
  assert.ok(otherCopy.ok, JSON.stringify(otherCopy))
  assert.equal(otherCopy.dsh.kind, 'dafeiyu')
  core = makeCore(join(root, 'fresh data'), { existing: otherCopy.dsh })
  assert.equal((await core.status()).existing?.available, true)
  await checkRunning('existing Dafeiyu engine')

  // 电脑上已有的 DSH：npm 安装的 dsh，用电脑上的 Node.js（CI 的 Node 24）运行
  const npmPrefix = join(root, 'npm prefix')
  mkdirSync(join(npmPrefix, 'node_modules', '@deepseek-ai'), { recursive: true })
  symlinkSync(
    join(engineFolder, 'pkg', 'node_modules', '@deepseek-ai', 'dsh'),
    join(npmPrefix, 'node_modules', '@deepseek-ai', 'dsh'),
    'junction'
  )
  const npmCheck = await inspectExistingDsh(npmPrefix)
  assert.ok(npmCheck.ok, JSON.stringify(npmCheck))
  assert.equal(npmCheck.dsh.kind, 'npm')
  console.log(`✓ npm dsh ${npmCheck.dsh.dshVersion} with ${npmCheck.dsh.command} ${npmCheck.dsh.nodeVersion}`)
  core = makeCore(join(root, 'fresh data'), { existing: npmCheck.dsh })
  await checkRunning('dsh installed with npm')

  if (process.platform === 'win32' && process.env.DSH_TEST_DESKTOP_URL !== 'skip') {
    await testOfficialDesktop()
  }
  if (process.platform === 'darwin' && process.env.DSH_TEST_DESKTOP_URL !== 'skip') {
    await testOfficialMacDesktop()
  }

  core = makeCore(moved, { engineDir: engineFolder })
  if (!keep) {
    const removed = await core.uninstall()
    assert.equal(removed.state, 'not-installed')
    assert.equal(existsSync(engineFolder), false)
    console.log('✓ uninstalled')
  }
  console.log(`✓ DSH engine test passed in ${Math.round((Date.now() - started) / 1000)}s`)
} finally {
  await core.stop().catch(() => {})
  if (!keep) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}

/** 静默安装官方 DSH 桌面版，自动找到它，用它的 dsh 启动 dsh web，再卸载 */
async function testOfficialDesktop() {
  const url = process.env.DSH_TEST_DESKTOP_URL || 'https://download.deepseek.com/desktop/dsh-latest-windows-x64.exe'
  const setup = join(root, 'dsh-desktop-setup.exe')
  const downloadStarted = Date.now()
  try {
    const response = await fetch(url)
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`)
    }
    await pipeline(Readable.fromWeb(response.body), createWriteStream(setup))
  } catch (error) {
    // 官方下载站不可用时不算大肥鱼的错，只提示
    console.log(`::warning::未能下载官方 DSH 桌面版（${url}）：${error.message}，跳过桌面版测试`)
    return
  }
  console.log(`✓ downloaded DSH Desktop in ${Math.round((Date.now() - downloadStarted) / 1000)}s`)
  const install = spawnSync(setup, ['/S'], { stdio: 'inherit', timeout: 10 * 60_000 })
  assert.equal(install.status, 0, `DSH Desktop installer exited with ${install.status}`)
  let found = []
  for (let attempt = 0; attempt < 60 && !found.some((item) => item.kind === 'desktop'); attempt++) {
    found = await detectExistingDsh()
    if (!found.some((item) => item.kind === 'desktop')) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 2000))
    }
  }
  const desktop = found.find((item) => item.kind === 'desktop')
  if (!desktop) {
    const programs = join(process.env.LOCALAPPDATA ?? '', 'Programs')
    console.log('Programs:', existsSync(programs) ? readdirSync(programs) : '(missing)')
    console.log('Registry:', await registryInstallLocations())
  }
  assert.ok(desktop, `DSH Desktop not detected: ${JSON.stringify(found)}`)
  console.log(`✓ detected DSH Desktop ${desktop.dshVersion} (Node.js ${desktop.nodeVersion}) at ${desktop.root}`)
  try {
    core = makeCore(join(root, 'desktop data'), { existing: desktop })
    await checkRunning('official DSH Desktop')
  } finally {
    await core.stop().catch(() => {})
    spawnSync('taskkill', ['/im', 'DeepSeek Harness.exe', '/t', '/f'], { stdio: 'ignore' })
    const uninstaller = readdirSync(desktop.root).find((name) => /^uninstall.*\.exe$/i.test(name))
    if (uninstaller) {
      spawnSync(join(desktop.root, uninstaller), ['/S'], { stdio: 'inherit', timeout: 5 * 60_000 })
    }
  }
}

/** Mac：从官方 .dmg 把 DeepSeek Harness.app 拷到 ~/Applications，自动找到它，用它的 dsh 启动 dsh web，再删除 */
async function testOfficialMacDesktop() {
  const url = process.env.DSH_TEST_DESKTOP_URL || 'https://download.deepseek.com/desktop/dsh-latest-macos-arm64.dmg'
  const dmg = join(root, 'dsh-desktop.dmg')
  const downloadStarted = Date.now()
  try {
    const response = await fetch(url)
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`)
    }
    await pipeline(Readable.fromWeb(response.body), createWriteStream(dmg))
  } catch (error) {
    console.log(`::warning::未能下载官方 DSH 桌面版（${url}）：${error.message}，跳过桌面版测试`)
    return
  }
  console.log(`✓ downloaded DSH Desktop in ${Math.round((Date.now() - downloadStarted) / 1000)}s`)
  const mount = join(root, 'dsh-dmg')
  mkdirSync(mount, { recursive: true })
  const attach = spawnSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, dmg], { stdio: 'inherit' })
  assert.equal(attach.status, 0, 'hdiutil attach failed')
  const applications = join(homedir(), 'Applications')
  const app = join(applications, 'DeepSeek Harness.app')
  try {
    const source = readdirSync(mount).find((name) => name.endsWith('.app'))
    assert.ok(source, `no .app in the DSH Desktop disk image: ${readdirSync(mount)}`)
    mkdirSync(applications, { recursive: true })
    rmSync(app, { recursive: true, force: true })
    const copy = spawnSync('ditto', [join(mount, source), app], { stdio: 'inherit' })
    assert.equal(copy.status, 0, 'ditto failed')
  } finally {
    spawnSync('hdiutil', ['detach', mount, '-force'], { stdio: 'inherit' })
  }
  try {
    const found = await detectExistingDsh()
    const desktop = found.find((item) => item.kind === 'desktop')
    assert.ok(desktop, `DSH Desktop not detected: ${JSON.stringify(found)}`)
    assert.equal(desktop.root, app)
    console.log(`✓ detected DSH Desktop ${desktop.dshVersion} (Node.js ${desktop.nodeVersion}) at ${desktop.root}`)
    core = makeCore(join(root, 'desktop data'), { existing: desktop })
    await checkRunning('official DSH Desktop (Mac)', { patch: true })
  } finally {
    await core.stop().catch(() => {})
    rmSync(app, { recursive: true, force: true })
  }
}
