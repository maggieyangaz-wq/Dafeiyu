// DSH 引擎位置测试（纯 Node.js，Linux/Windows/Mac 均可运行）：用哪个引擎的配置、认出电脑上已有的 DSH
// （DSH 桌面版、npm 安装的 dsh、另一份大肥鱼引擎）、自动查找、更改下载文件夹、按已有 DSH 的方式启动。
// 真实的下载、搬移和启动（含官方 DSH 桌面版）由 scripts/test-dsh.mjs 在 Windows 上测试。
// 先运行 node scripts/build.mjs 生成 test-dist/*.cjs。
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const {
  ENGINE_CONFIG_FILE,
  compareVersions,
  detectExistingDsh,
  downloadEngineDir,
  hasDownloadedEngine,
  inspectExistingDsh,
  nodeSatisfies,
  nodeSatisfiesRange,
  parseCmdLauncher,
  parseRegQuery,
  parseShLauncher,
  planEngineFolder,
  readAsarFile,
  readEngineConfig,
  removeEngineFiles,
  writeEngineConfig,
} = require('../test-dist/dsh-engine.cjs')
const { moveDataDir } = require('../test-dist/data-location.cjs')
const { DshCore } = require('../test-dist/dsh-core.cjs')
const { descendantsOf, listProcesses, parseProcessList, survivors } = require('../test-dist/process-tree.cjs')

// 不放在系统临时文件夹里（下载文件夹不允许放在那里）
const root = mkdtempSync(join(process.env.RUNNER_TEMP || join(process.cwd(), 'test-dist'), 'dfy-engine-test-'))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))

let counter = 0
const fresh = (name = 'case') => {
  const dir = join(root, `${name}-${counter++}`)
  mkdirSync(dir, { recursive: true })
  return dir
}
const write = (file, content = '') => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, content)
}
const win = process.platform === 'win32'

/** 官方 DSH 桌面版 0.2.2 的 resources\runtime\cli\bin\dsh.cmd 原文 */
const DESKTOP_CMD = [
  '@echo off',
  'setlocal DisableDelayedExpansion',
  'set "ELECTRON_RUN_AS_NODE=1"',
  '"%~dp0..\\..\\..\\..\\DeepSeek Harness.exe" --expose-internals "%~dp0..\\..\\..\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js" %*',
  'exit /b %errorlevel%',
].join('\r\n')

/** 模拟 DSH 桌面版的安装文件夹 */
const makeDesktop = (dir) => {
  write(join(dir, 'DeepSeek Harness.exe'), 'MZ')
  write(join(dir, 'Uninstall DeepSeek Harness.exe'), 'MZ')
  write(join(dir, 'resources', 'app.asar'), 'asar')
  write(join(dir, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'), DESKTOP_CMD)
  write(
    join(dir, 'resources', 'runtime', 'primary-runtime', 'runtime.json'),
    JSON.stringify({ desktopVersion: '0.2.2-rc.5', node: '24.21.0' })
  )
  return dir
}
const desktopCli = (dir) =>
  join(dir, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')

/** 官方 DSH 桌面版 0.2.2 Mac 版 DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh 原文 */
const DESKTOP_SH = `#!/bin/sh
# Run the installed CLI without changing the invoking shell or working directory.
set -e
launcher=$0
while [ -L "$launcher" ]; do
  directory=$(CDPATH= cd -- "$(dirname -- "$launcher")" && pwd -P)
  target=$(readlink "$launcher")
  case "$target" in
    /*) launcher=$target ;;
    *) launcher=$directory/$target ;;
  esac
done
resources=$(CDPATH= cd -- "$(dirname -- "$launcher")/../../.." && pwd -P)
ELECTRON_RUN_AS_NODE=1 exec "$resources/../MacOS/DeepSeek Harness" --expose-internals "$resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js" "$@"
`

/** 模拟 Mac 版 DSH 桌面版：DeepSeek Harness.app */
const makeMacDesktop = (app) => {
  const resources = join(app, 'Contents', 'Resources')
  write(join(app, 'Contents', 'MacOS', 'DeepSeek Harness'), 'macho')
  write(join(app, 'Contents', 'Info.plist'), '<plist/>')
  write(join(resources, 'app.asar'), 'asar')
  write(join(resources, 'runtime', 'cli', 'bin', 'dsh'), DESKTOP_SH)
  write(
    join(resources, 'runtime', 'primary-runtime', 'runtime.json'),
    JSON.stringify({ desktopVersion: '0.2.2-rc.5', platform: 'darwin', arch: 'arm64', node: '24.21.0' })
  )
  return app
}
const macDesktopCli = (app) =>
  join(app, 'Contents', 'Resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')

/** 模拟 npm 安装的 dsh 包 */
const makePackage = (pkgDir, version = '0.2.2-rc.5') => {
  write(join(pkgDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version, bin: { dsh: 'lib/bin.js' } }))
  write(join(pkgDir, 'lib', 'bin.js'), '')
  return pkgDir
}
const nodeName = win ? 'node.exe' : 'node'

/** 模拟大肥鱼下载的引擎 */
const makeEngine = (dir, files = 20) => {
  write(win ? join(dir, 'node', 'node.exe') : join(dir, 'node', 'bin', 'node'), Buffer.alloc(64 * 1024, 1))
  write(join(dir, 'node-version.json'), JSON.stringify({ version: 'v24.11.0' }))
  makePackage(join(dir, 'pkg', 'node_modules', '@deepseek-ai', 'dsh'))
  for (let i = 0; i < files; i++) {
    write(join(dir, 'pkg', 'node_modules', `dep${i % 5}`, `f${i}.js`), `module.exports = ${i}\n`)
  }
  return dir
}

test('配置：默认用下载的引擎（数据文件夹里的 dsh-engine），可以单独指定下载文件夹或改用已有的 DSH', () => {
  const data = fresh('config')
  assert.deepEqual(readEngineConfig(data), { use: 'downloaded' })
  assert.equal(downloadEngineDir(data, readEngineConfig(data)), join(data, 'dsh-engine'))

  const custom = join(root, 'D drive', 'Engine')
  writeEngineConfig(data, { use: 'downloaded', downloadDir: custom })
  assert.equal(downloadEngineDir(data, readEngineConfig(data)), custom)

  // 下载文件夹就是默认位置时不记录，跟着数据文件夹走
  writeEngineConfig(data, { use: 'downloaded', downloadDir: join(data, 'dsh-engine') })
  assert.deepEqual(JSON.parse(readFileSync(join(data, ENGINE_CONFIG_FILE), 'utf8')), { use: 'downloaded' })

  const existing = { kind: 'npm', root: '/x', command: '/x/node', args: ['/x/bin.js'], env: {}, dshVersion: '1' }
  writeEngineConfig(data, { use: 'existing', existing, downloadDir: custom })
  assert.deepEqual(readEngineConfig(data), { use: 'existing', existing, downloadDir: custom })

  // 记录坏了：回到下载的引擎
  write(join(data, ENGINE_CONFIG_FILE), JSON.stringify({ use: 'existing', existing: { kind: 'x' } }))
  assert.deepEqual(readEngineConfig(data), { use: 'downloaded' })
  write(join(data, ENGINE_CONFIG_FILE), '{oops')
  assert.deepEqual(readEngineConfig(data), { use: 'downloaded' })
})

test('Node.js 版本要求：24.9 或更新', () => {
  assert.ok(nodeSatisfies('v24.9.0'))
  assert.ok(nodeSatisfies('v24.21.0'))
  assert.ok(nodeSatisfies('v25.0.0'))
  assert.ok(!nodeSatisfies('v24.8.1'))
  assert.ok(!nodeSatisfies('v22.20.0'))
  assert.ok(!nodeSatisfies('nope'))
})

test('读懂 DSH 桌面版 dsh.cmd 的启动方式', () => {
  const install = join(root, 'parse', 'DeepSeek Harness')
  const bin = join(install, 'resources', 'runtime', 'cli', 'bin')
  const launch = parseCmdLauncher(DESKTOP_CMD, bin)
  assert.deepEqual(launch, {
    command: join(install, 'DeepSeek Harness.exe'),
    args: ['--expose-internals', desktopCli(install)],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  })
  // 看不懂的脚本不猜
  assert.equal(parseCmdLauncher('@echo off\r\nnode "%dp0%\\x.js" %*', bin), null)
  assert.equal(parseCmdLauncher('@echo off', bin), null)
})

test('认出 DSH 桌面版：选安装文件夹、里面的子文件夹或装着它的上一级文件夹都行', async () => {
  const programs = fresh('programs')
  const install = makeDesktop(join(programs, 'DeepSeek Harness'))
  for (const picked of [
    install,
    join(install, 'resources'),
    join(install, 'resources', 'runtime', 'cli', 'bin'),
    programs,
  ]) {
    const check = await inspectExistingDsh(picked)
    assert.ok(check.ok, `${picked}: ${JSON.stringify(check)}`)
    assert.equal(check.dsh.kind, 'desktop')
    assert.equal(check.dsh.root, install)
    assert.equal(check.dsh.command, join(install, 'DeepSeek Harness.exe'))
    assert.deepEqual(check.dsh.args, ['--expose-internals', desktopCli(install)])
    assert.deepEqual(check.dsh.env, { ELECTRON_RUN_AS_NODE: '1' })
    assert.equal(check.dsh.dshVersion, '0.2.2-rc.5')
    assert.equal(check.dsh.nodeVersion, 'v24.21.0')
  }
  // 没有主程序时不算
  rmSync(join(install, 'DeepSeek Harness.exe'))
  rmSync(join(install, 'Uninstall DeepSeek Harness.exe'))
  assert.equal((await inspectExistingDsh(install)).ok, false)
})

test('读懂 Mac 版 DSH 桌面版 dsh 启动脚本（sh）', () => {
  const resources = join(root, 'parse-mac', 'DeepSeek Harness.app', 'Contents', 'Resources')
  assert.deepEqual(parseShLauncher(DESKTOP_SH, resources), {
    command: join(resources, '..', 'MacOS', 'DeepSeek Harness'),
    args: [
      '--expose-internals',
      join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'),
    ],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  })
  // 看不懂的脚本不猜
  assert.equal(parseShLauncher('#!/bin/sh\nexec node "$HOME/x.js" "$@"', resources), null)
  assert.equal(parseShLauncher('#!/bin/sh\necho hi', resources), null)
})

test('认出 Mac 版 DSH 桌面版：选 .app、它里面的文件、或「应用程序」文件夹都行', async () => {
  const applications = fresh('Applications')
  const app = makeMacDesktop(join(applications, 'DeepSeek Harness.app'))
  write(join(applications, 'Other.app', 'Contents', 'Info.plist'), '<plist/>')
  for (const picked of [
    app,
    join(app, 'Contents', 'Resources'),
    join(app, 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'),
    applications,
  ]) {
    const check = await inspectExistingDsh(picked, { platform: 'darwin' })
    assert.ok(check.ok, `${picked}: ${JSON.stringify(check)}`)
    assert.equal(check.dsh.kind, 'desktop')
    assert.equal(check.dsh.root, app)
    assert.equal(check.dsh.command, join(app, 'Contents', 'MacOS', 'DeepSeek Harness'))
    assert.deepEqual(check.dsh.args, ['--expose-internals', macDesktopCli(app)])
    assert.deepEqual(check.dsh.env, { ELECTRON_RUN_AS_NODE: '1' })
    assert.equal(check.dsh.dshVersion, '0.2.2-rc.5')
    assert.equal(check.dsh.nodeVersion, 'v24.21.0')
  }
  // 读不懂启动脚本时按固定布局找 Contents/MacOS 里的主程序
  write(join(app, 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'), '#!/bin/sh\necho changed\n')
  const fallback = await inspectExistingDsh(app, { platform: 'darwin' })
  assert.ok(fallback.ok)
  assert.equal(fallback.dsh.command, join(app, 'Contents', 'MacOS', 'DeepSeek Harness'))
  assert.deepEqual(fallback.dsh.args, ['--expose-internals', macDesktopCli(app)])
  // 没有主程序时不算
  rmSync(join(app, 'Contents', 'MacOS'), { recursive: true })
  assert.equal((await inspectExistingDsh(app, { platform: 'darwin' })).ok, false)
})

test('Mac 自动查找：「应用程序」里的 DeepSeek Harness.app、链接到它的 dsh 命令、Homebrew 的 npm 全局安装', async () => {
  const home = fresh('mac-home')
  const app = makeMacDesktop(join(home, 'Applications', 'DeepSeek Harness.app'))
  const brew = join(home, 'opt', 'homebrew')
  makePackage(join(brew, 'lib', 'node_modules', '@deepseek-ai', 'dsh'))
  write(join(brew, 'bin', 'node'), '')
  write(join(brew, 'bin', 'dsh'), '')
  const found = await detectExistingDsh({
    platform: 'darwin',
    env: { HOME: home, PATH: join(brew, 'bin') },
    probe: async () => 'v24.12.0',
  })
  assert.deepEqual(
    found.map((item) => [item.kind, item.root]),
    [
      ['desktop', app],
      ['npm', brew],
    ]
  )
  // DSH 桌面版把 dsh 命令链接到 PATH 里（例如 ~/.local/bin/dsh）：顺着链接也能找到 .app
  if (!win) {
    const elsewhere = fresh('mac-elsewhere')
    const moved = makeMacDesktop(join(elsewhere, 'Tools', 'DeepSeek Harness.app'))
    const bin = join(elsewhere, 'bin')
    mkdirSync(bin, { recursive: true })
    symlinkSync(join(moved, 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'), join(bin, 'dsh'))
    const linked = await detectExistingDsh({
      platform: 'darwin',
      env: { HOME: fresh('empty-home'), PATH: bin },
      probe: async () => undefined,
    })
    assert.deepEqual(
      linked.map((item) => [item.kind, item.root]),
      [['desktop', moved]]
    )
  }
})

test('认出 npm 安装的 dsh：用电脑上 24.9 以上的 Node.js 运行', async () => {
  const prefix = fresh('npm')
  const pkg = makePackage(join(prefix, 'node_modules', '@deepseek-ai', 'dsh'))
  const nodeDir = fresh('nodejs')
  const node = join(nodeDir, nodeName)
  write(node, '')
  const versions = new Map()
  const options = { env: { PATH: nodeDir }, probe: async (binary) => versions.get(binary) }

  versions.set(node, 'v24.11.0')
  for (const picked of [prefix, pkg, join(pkg, 'lib')]) {
    const check = await inspectExistingDsh(picked, options)
    assert.ok(check.ok, JSON.stringify(check))
    assert.deepEqual(check.dsh, {
      kind: 'npm',
      root: prefix,
      command: node,
      args: [join(pkg, 'lib', 'bin.js')],
      env: {},
      dshVersion: '0.2.2-rc.5',
      nodeVersion: 'v24.11.0',
    })
  }

  versions.set(node, 'v22.20.0')
  assert.deepEqual(await inspectExistingDsh(prefix, options), {
    ok: false,
    reason: 'old-node',
    path: prefix,
    dshVersion: '0.2.2-rc.5',
    nodeVersion: 'v22.20.0',
  })

  // 包旁边自带的 Node.js 优先（例如 nvm 的版本文件夹）
  const bundledNode = win ? join(prefix, 'node.exe') : join(prefix, 'bin', 'node')
  write(bundledNode, '')
  versions.set(bundledNode, 'v24.9.0')
  const bundled = await inspectExistingDsh(prefix, options)
  assert.ok(bundled.ok)
  assert.equal(bundled.dsh.command, bundledNode)

  const lonely = fresh('npm-no-node')
  makePackage(join(lonely, 'node_modules', '@deepseek-ai', 'dsh'))
  assert.deepEqual(await inspectExistingDsh(lonely, { env: { PATH: '' }, probe: async () => undefined }), {
    ok: false,
    reason: 'no-node',
    path: lonely,
    dshVersion: '0.2.2-rc.5',
  })
})

test('认出另一份大肥鱼下载的引擎；选到现在的下载文件夹时提示', async () => {
  const oldData = fresh('old-data')
  const engine = makeEngine(join(oldData, 'dsh-engine'))
  for (const picked of [engine, oldData, join(engine, 'pkg')]) {
    const check = await inspectExistingDsh(picked)
    assert.ok(check.ok, JSON.stringify(check))
    assert.equal(check.dsh.kind, 'dafeiyu')
    assert.equal(check.dsh.root, engine)
    assert.equal(check.dsh.command, win ? join(engine, 'node', 'node.exe') : join(engine, 'node', 'bin', 'node'))
    assert.equal(check.dsh.nodeVersion, 'v24.11.0')
  }
  const current = await inspectExistingDsh(engine, { downloadDir: engine })
  assert.equal(current.ok, false)
  assert.equal(current.reason, 'is-current')
  assert.deepEqual(await inspectExistingDsh(fresh('empty')), { ok: false, reason: 'not-found', path: join(root, `empty-${counter - 1}`) })
})

test('自动查找：默认安装位置、已安装程序列表、%APPDATA%\\npm、PATH 里的 dsh 命令', async () => {
  const home = fresh('home')
  const local = join(home, 'AppData', 'Local')
  const roaming = join(home, 'AppData', 'Roaming')
  const defaultInstall = makeDesktop(join(local, 'Programs', 'DeepSeek Harness'))
  const customInstall = makeDesktop(join(home, 'D', 'Apps', 'DSH'))
  const npmPrefix = join(roaming, 'npm')
  makePackage(join(npmPrefix, 'node_modules', '@deepseek-ai', 'dsh'))
  write(join(npmPrefix, 'dsh.cmd'), '@echo off')
  const nodeDir = join(home, 'Program Files', 'nodejs')
  write(join(nodeDir, 'node.exe'), '')
  const found = await detectExistingDsh({
    platform: 'win32',
    env: { LOCALAPPDATA: local, APPDATA: roaming, PATH: [npmPrefix, nodeDir].join(';') },
    installLocations: async () => [customInstall, defaultInstall, join(home, 'missing')],
    probe: async (binary) => (binary === join(nodeDir, 'node.exe') ? 'v24.11.0' : undefined),
  })
  assert.deepEqual(
    found.map((item) => [item.kind, item.root]),
    [
      ['desktop', defaultInstall],
      ['desktop', customInstall],
      ['npm', npmPrefix],
    ]
  )
  assert.equal(found[2].command, join(nodeDir, 'node.exe'))

  // Unix：PATH 里的 <prefix>/bin，包在 <prefix>/lib/node_modules
  const unix = fresh('unix-prefix')
  makePackage(join(unix, 'lib', 'node_modules', '@deepseek-ai', 'dsh'))
  write(join(unix, 'bin', 'dsh'), '')
  write(join(unix, 'bin', 'node'), '')
  const unixFound = await detectExistingDsh({
    platform: 'linux',
    env: { PATH: join(unix, 'bin') },
    probe: async () => 'v24.12.0',
  })
  assert.deepEqual(unixFound.map((item) => [item.kind, item.root]), [['npm', unix]])
})

test('解析 reg query 的输出', () => {
  const text = [
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{1234}',
    '    DisplayName    REG_SZ    DeepSeek Harness 0.2.2-rc.5',
    '    InstallLocation    REG_SZ    C:\\Users\\me\\AppData\\Local\\Programs\\DeepSeek Harness',
    '    EstimatedSize    REG_DWORD    0x1',
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Other',
    '    DisplayName    REG_SZ    Other App',
  ].join('\r\n')
  assert.deepEqual(parseRegQuery(text), [
    {
      DisplayName: 'DeepSeek Harness 0.2.2-rc.5',
      InstallLocation: 'C:\\Users\\me\\AppData\\Local\\Programs\\DeepSeek Harness',
    },
    { DisplayName: 'Other App' },
  ])
})

test('更改下载文件夹：检查能不能用、搬已下载的引擎、直接用已有的引擎', async () => {
  const data = fresh('engine-data')
  const installDir = fresh('install')
  const tempDir = fresh('temp')
  const base = { dataDir: data, installDir, tempDir }
  const current = join(data, 'dsh-engine')

  // 还没下载：空文件夹 → 以后下载到那里
  const empty = fresh('empty-target')
  let plan = await planEngineFolder({ ...base, current, picked: empty })
  assert.equal(plan.ok, true)
  assert.equal(plan.mode, 'empty')
  assert.equal(plan.target, empty)
  assert.equal(plan.currentInstalled, false)

  // 已有别的文件 → 建 dsh-engine 子文件夹
  const tools = fresh('tools')
  write(join(tools, 'readme.txt'), 'hi')
  plan = await planEngineFolder({ ...base, current, picked: tools })
  assert.equal(plan.target, join(tools, 'dsh-engine'))

  // 只有上次没装完留下的引擎文件：直接用
  const partial = fresh('partial')
  write(join(partial, 'node-v24.11.0-win-x64.zip'), 'x')
  plan = await planEngineFolder({ ...base, current, picked: partial })
  assert.equal(plan.target, partial)

  // 下载过：搬过去
  makeEngine(current, 40)
  plan = await planEngineFolder({ ...base, current, picked: empty })
  assert.equal(plan.mode, 'move')
  assert.equal(plan.currentInstalled, true)
  assert.ok(plan.sizeBytes > 64 * 1024)

  // 目标已经有大肥鱼的引擎：直接用
  const other = makeEngine(fresh('other-engine'))
  plan = await planEngineFolder({ ...base, current, picked: other })
  assert.equal(plan.mode, 'use-existing')
  assert.equal(plan.target, other)

  // 不能用的位置
  const reject = async (picked, reason, extra = {}) => {
    const result = await planEngineFolder({ ...base, current, picked, ...extra })
    assert.equal(result.ok, false, picked)
    assert.equal(result.reason, reason, picked)
    return result
  }
  await reject(current, 'same')
  await reject(join(current, 'sub'), 'inside-current')
  await reject(join(data, 'engines'), 'inside-data')
  await reject(join(installDir, 'engine'), 'inside-install')
  await reject(join(tempDir, 'engine'), 'temp')
  const space = await reject(empty, 'no-space', { otherVolume: true, freeBytes: 1024 })
  assert.ok(space.needBytes > 0)
  if (win) {
    await reject('\\\\server\\share\\engine', 'network')
  }

  // 选数据文件夹本身 = 默认位置（跟着数据走）
  const custom = join(root, 'custom-engine')
  plan = await planEngineFolder({ ...base, current: custom, picked: data })
  assert.equal(plan.ok, true)
  assert.equal(plan.target, current)
  assert.equal(plan.targetIsDefault, true)
  assert.equal(plan.mode, 'use-existing')

  // 搬过去（与设置里确认后相同）：引擎能在新位置找到，旧位置删掉
  const moved = join(root, 'moved engine', '引擎')
  plan = await planEngineFolder({ ...base, current, picked: moved, exact: true })
  assert.equal(plan.mode, 'move')
  let committed = false
  await moveDataDir({ from: current, to: moved, commit: () => (committed = true) })
  assert.ok(committed)
  assert.ok(hasDownloadedEngine(moved))
  assert.equal(existsSync(current), false)
})

test('卸载只删引擎自己的文件', async () => {
  const dir = makeEngine(fresh('uninstall'))
  write(join(dir, 'my notes.txt'), 'keep me')
  assert.equal(await removeEngineFiles(dir), 0)
  assert.equal(hasDownloadedEngine(dir), false)
  assert.ok(existsSync(join(dir, 'my notes.txt')))
  // 只剩引擎文件时整个文件夹删掉
  const only = makeEngine(fresh('uninstall-all'))
  await removeEngineFiles(only)
  assert.equal(existsSync(only), false)
})

test('用已有的 DSH 启动：按它的启动方式运行 dsh web，DSH_HOME 仍在大肥鱼的数据文件夹里', async () => {
  const dir = fresh('fake-dsh')
  const report = join(dir, 'report.json')
  // 假的 dsh：记下参数和环境变量，打印访问地址后一直运行
  const script = join(dir, 'fake-dsh.mjs')
  write(
    script,
    `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(report)}, JSON.stringify({ argv: process.argv.slice(2), home: process.env.DSH_HOME, key: process.env.DEEPSEEK_API_KEY, marker: process.env.DFY_TEST_MARKER }))
console.log('dsh web: http://127.0.0.1:4321/?token=secret-token')
setInterval(() => {}, 1000)
`
  )
  const existing = {
    kind: 'npm',
    root: dir,
    command: process.execPath,
    args: [script],
    env: { DFY_TEST_MARKER: 'from-existing' },
    dshVersion: '0.2.2-rc.5',
    nodeVersion: process.version,
  }
  const events = []
  const home = join(dir, 'data', 'dsh-home')
  let refreshed = 0
  const core = new DshCore({
    baseDir: join(dir, 'data', 'dsh-engine'),
    homeDir: home,
    existing,
    refreshExisting: async (item) => {
      refreshed++
      return item
    },
    fetch: () => Promise.reject(new Error('no network')),
    emit: (event) => events.push(event),
  })
  const status = await core.status()
  assert.equal(status.state, 'installed')
  assert.equal(status.installDir, dir)
  assert.equal(status.dshVersion, '0.2.2-rc.5')
  assert.deepEqual(status.existing, { ...existing, available: true })
  await assert.rejects(core.install({ registry: 'x', nodeMirror: 'y' }))
  await assert.rejects(core.uninstall())

  try {
    const running = await core.start({ apiKey: 'sk-test', workspace: dir })
    assert.equal(running.state, 'running', running.error)
    assert.equal(running.url, 'http://127.0.0.1:4321/?token=secret-token')
    assert.equal(refreshed, 1)
    const seen = JSON.parse(readFileSync(report, 'utf8'))
    assert.deepEqual(seen.argv, ['web', '--no-open', '--host', '127.0.0.1', '--port', '0'])
    assert.equal(seen.home, home)
    assert.equal(seen.key, 'sk-test')
    assert.equal(seen.marker, 'from-existing')
    assert.ok(!events.some((event) => event.type === 'log' && event.line.includes('secret-token')))
  } finally {
    assert.equal((await core.stop()).state, 'stopped')
  }

  // 找不到了（卸载或搬走）：显示未安装，启动时报错
  const gone = new DshCore({
    baseDir: join(dir, 'none'),
    homeDir: home,
    existing: { ...existing, command: join(dir, 'missing.exe') },
    fetch: () => Promise.reject(new Error('no network')),
    emit: () => {},
  })
  assert.equal((await gone.status()).state, 'not-installed')
  assert.equal((await gone.status()).existing.available, false)
  await assert.rejects(gone.start({ apiKey: 'sk-test' }), /not found/)

  // 启动前重新检查发现已经没了
  const vanished = new DshCore({
    baseDir: join(dir, 'none'),
    homeDir: home,
    existing,
    refreshExisting: async () => null,
    fetch: () => Promise.reject(new Error('no network')),
    emit: () => {},
  })
  const failed = await vanished.start({ apiKey: 'sk-test' })
  assert.equal(failed.state, 'error')
  assert.match(failed.error, /not found/)
})

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * 假的 dsh：像真的 DSH 运行工具和终端一样派生两个一直运行的子进程（一个普通的、一个 detached 的），
 * 收到 SIGTERM 时自己退出但不管子进程；ignoreTerm 时干脆不理 SIGTERM（卡住的 DSH）
 */
const startTreeDsh = async (name, { ignoreTerm = false } = {}) => {
  const dir = fresh(name)
  const report = join(dir, 'report.json')
  const script = join(dir, 'tree-dsh.mjs')
  write(
    script,
    `import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const keep = 'setInterval(() => {}, 1000)'
const children = [
  spawn(process.execPath, ['-e', keep], { stdio: 'ignore', windowsHide: true }),
  spawn(process.execPath, ['-e', keep], { stdio: 'ignore', windowsHide: true, detached: true }),
]
for (const child of children) child.unref()
writeFileSync(${JSON.stringify(report)}, JSON.stringify({ pid: process.pid, children: children.map((child) => child.pid) }))
process.on('SIGTERM', () => ${ignoreTerm ? '{}' : 'process.exit(0)'})
console.log('dsh web: http://127.0.0.1:4321/?token=t')
setInterval(() => {}, 1000)
`
  )
  const events = []
  const core = new DshCore({
    baseDir: join(dir, 'engine'),
    homeDir: join(dir, 'home'),
    existing: { kind: 'npm', root: dir, command: process.execPath, args: [script], env: {}, dshVersion: '0.0.1' },
    fetch: () => Promise.reject(new Error('no network')),
    emit: (event) => events.push(event),
  })
  const running = await core.start({ apiKey: 'sk-test', workspace: dir })
  assert.equal(running.state, 'running', running.error)
  const info = JSON.parse(readFileSync(report, 'utf8'))
  const pids = [info.pid, ...info.children]
  assert.ok(pids.every(pidAlive))
  return { core, pids, events }
}

test('停止 DSH：等它和它派生的进程（包括 detached 的）都结束了才算停止', async () => {
  const { core, pids } = await startTreeDsh('tree')
  try {
    const stopped = await core.stop()
    assert.equal(stopped.state, 'stopped', stopped.error)
    assert.deepEqual(pids.filter(pidAlive), [], 'processes left after stop')
  } finally {
    for (const pid of pids.filter(pidAlive)) {
      process.kill(pid, 'SIGKILL')
    }
  }
})

test('停止 DSH：不理会结束信号的 DSH 也会被强制结束', async () => {
  const { core, pids } = await startTreeDsh('stuck', { ignoreTerm: true })
  try {
    const stopped = await core.stop()
    assert.equal(stopped.state, 'stopped', stopped.error)
    assert.deepEqual(pids.filter(pidAlive), [], 'processes left after stop')
  } finally {
    for (const pid of pids.filter(pidAlive)) {
      process.kill(pid, 'SIGKILL')
    }
  }
})

test('进程树：解析进程列表、找出派生的进程；Windows 上父进程号被重用时不误认', () => {
  assert.deepEqual(parseProcessList('  10     1 Sat Dec 13 03:32:44 2026\n 11 10 Sat Dec 13 03:32:45 2026\r\nbad line\n'), [
    { pid: 10, ppid: 1, started: 'Sat Dec 13 03:32:44 2026' },
    { pid: 11, ppid: 10, started: 'Sat Dec 13 03:32:45 2026' },
  ])
  // Windows：启动时间是数字（ticks）；300 的父进程号 100 是以前另一个进程的（300 比 100 启动得早），不算 100 派生的
  const list = [
    { pid: 100, ppid: 1, started: '1000' },
    { pid: 101, ppid: 100, started: '1001' },
    { pid: 102, ppid: 101, started: '1002' },
    { pid: 103, ppid: 100, started: '1005' },
    { pid: 300, ppid: 100, started: '500' },
    { pid: 400, ppid: 2, started: '1003' },
  ]
  assert.deepEqual(
    descendantsOf(list, [list[0]]).map((entry) => entry.pid),
    [101, 103, 102]
  )
  // DSH（100）结束后：还活着的 101；102 已经结束；104 是 101 后来派生的；105 的父进程（DSH）已经结束，进程号没被占用；
  // 101 的进程号如果被别的进程（启动时间不同）占用了，就不算
  const known = [list[0], list[1], list[2]]
  const now = [
    { pid: 101, ppid: 100, started: '1001' },
    { pid: 104, ppid: 101, started: '1010' },
    { pid: 105, ppid: 100, started: '1020' },
    { pid: 300, ppid: 100, started: '500' },
    { pid: 400, ppid: 2, started: '1003' },
  ]
  assert.deepEqual(
    survivors(now, known)
      .map((entry) => entry.pid)
      .sort(),
    [101, 104, 105]
  )
  assert.deepEqual(
    survivors([{ pid: 101, ppid: 7, started: '9999' }, { pid: 106, ppid: 101, started: '10000' }], known).map((entry) => entry.pid),
    []
  )
})

test('进程树：能列出这台电脑上的进程（包括这个测试自己）', async () => {
  const list = await listProcesses()
  const self = list.find((entry) => entry.pid === process.pid)
  assert.ok(self, 'this process is listed')
  assert.equal(self.ppid, process.ppid)
  assert.ok(self.started)
})

test('直接从 asar 包里读文件（不经过 Electron 的 asar 支持，读完就关）', async () => {
  const dir = fresh('asar')
  const content = Buffer.from(JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.3-rc.1' }))
  const other = Buffer.from('hello')
  // 与 @electron/asar 相同的格式：两段 Pickle（头部长度、JSON 目录），文件内容接在后面，offset 是字符串
  const header = {
    files: {
      dsh: {
        files: {
          'other.txt': { size: other.length, offset: '0' },
          'package.json': { size: content.length, offset: String(other.length) },
          'native.node': { size: 3, unpacked: true },
        },
      },
    },
  }
  const json = Buffer.from(JSON.stringify(header))
  const padded = Math.ceil(json.length / 4) * 4
  const headerPickle = Buffer.alloc(8 + padded)
  headerPickle.writeUInt32LE(4 + padded, 0)
  headerPickle.writeUInt32LE(json.length, 4)
  json.copy(headerPickle, 8)
  const sizePickle = Buffer.alloc(8)
  sizePickle.writeUInt32LE(4, 0)
  sizePickle.writeUInt32LE(headerPickle.length, 4)
  const archive = join(dir, 'app.asar')
  writeFileSync(archive, Buffer.concat([sizePickle, headerPickle, other, content]))
  write(join(dir, 'app.asar.unpacked', 'dsh', 'native.node'), 'bin')

  assert.deepEqual(await readAsarFile(archive, ['dsh', 'package.json']), content)
  assert.deepEqual(await readAsarFile(archive, ['dsh', 'other.txt']), other)
  assert.equal(String(await readAsarFile(archive, ['dsh', 'native.node'])), 'bin')
  assert.equal(await readAsarFile(archive, ['dsh', 'missing.json']), null)
  assert.equal(await readAsarFile(archive, ['dsh']), null)
  assert.equal(await readAsarFile(archive, ['dsh', 'package.json'], 10), null, 'too large')
  assert.equal(await readAsarFile(join(dir, 'missing.asar'), ['dsh', 'package.json']), null)
  write(join(dir, 'broken.asar'), 'not an asar archive at all')
  assert.equal(await readAsarFile(join(dir, 'broken.asar'), ['dsh', 'package.json']), null)
})

test('搬移引擎时显示“正在搬移”和进度，出错时显示错误', async () => {
  const events = []
  const core = new DshCore({
    baseDir: makeEngine(fresh('busy')),
    homeDir: fresh('busy-home'),
    fetch: () => Promise.reject(new Error('no network')),
    emit: (event) => events.push(event),
  })
  await core.runBusy('moving', 'dsh-move', async (progress) => {
    assert.equal((await core.status()).state, 'moving')
    assert.ok(core.isBusy)
    await assert.rejects(core.start({ apiKey: 'sk' }), /busy/)
    progress(10)
    progress(10.5)
    progress(100)
  })
  assert.deepEqual(
    events.filter((event) => event.type === 'progress').map((event) => [event.stage, event.percent]),
    [
      ['dsh-move', 10],
      ['dsh-move', 100],
    ]
  )
  assert.equal((await core.status()).state, 'installed')
  await assert.rejects(
    core.runBusy('moving', 'dsh-move', async () => {
      throw new Error('disk full')
    }),
    /disk full/
  )
  const status = await core.status()
  assert.equal(status.state, 'error')
  assert.equal(status.error, 'disk full')
})

test('版本号比较（dsh 带预发布后缀）和 Node.js 版本要求', () => {
  assert.ok(compareVersions('0.2.2', '0.2.2-rc.5') > 0)
  assert.ok(compareVersions('0.2.2-rc.5', '0.2.2-rc.4') > 0)
  assert.ok(compareVersions('0.2.2-rc.10', '0.2.2-rc.9') > 0)
  assert.ok(compareVersions('0.2.3-alpha.1', '0.2.2') > 0)
  assert.ok(compareVersions('0.3.0-alpha.1', '0.3.0-rc.1') < 0)
  assert.ok(compareVersions('1.0.0-rc.1', '1.0.0-rc.1.1') < 0)
  assert.equal(compareVersions('v24.11.0', '24.11.0'), 0)
  assert.equal(compareVersions('latest', '1.0.0'), undefined)

  // dsh 0.2.2-rc.5 要求 >=24.9.0；0.2.3-alpha.2 起要求 ^24.22.3 || >=26.13.1
  assert.equal(nodeSatisfiesRange('v24.11.0', '>=24.9.0'), true)
  assert.equal(nodeSatisfiesRange('v24.8.1', '>=24.9.0'), false)
  assert.equal(nodeSatisfiesRange('v24.11.0', '^24.22.3 || >=26.13.1'), false)
  assert.equal(nodeSatisfiesRange('v24.22.3', '^24.22.3 || >=26.13.1'), true)
  assert.equal(nodeSatisfiesRange('v25.0.0', '^24.22.3 || >=26.13.1'), false)
  assert.equal(nodeSatisfiesRange('v26.13.1', '^24.22.3 || >=26.13.1'), true)
  assert.equal(nodeSatisfiesRange('v24.1.0', '24.x'), true)
  assert.equal(nodeSatisfiesRange('v24.1.0', '>= 24 < 26'), true)
  assert.equal(nodeSatisfiesRange('v26.0.0', '>= 24 < 26'), false)
  assert.equal(nodeSatisfiesRange('v24.1.0', undefined), true)
  // 看不懂的写法交给 npm 判断
  assert.equal(nodeSatisfiesRange('v24.1.0', 'node-lts'), true)
})

/**
 * 模拟能更新的下载引擎：node 是测试用的 Node.js 本身，npm-cli.js 是假的 npm——
 * 把 `install @deepseek-ai/dsh@版本 --prefix 文件夹` 装成一个假的 dsh 包，并把参数记下来；
 * 环境变量 DFY_FAKE_NPM_FAIL 设了就装一半后失败；DFY_FAKE_DSH_BIN 设了就用这个文件当新版 dsh 的 lib/bin.js。
 */
const makeUpdatableEngine = (dir, nodeVersion = 'v24.11.0') => {
  const nodeBinary = win ? join(dir, 'node', 'node.exe') : join(dir, 'node', 'bin', 'node')
  mkdirSync(join(nodeBinary, '..'), { recursive: true })
  if (win) {
    copyFileSync(process.execPath, nodeBinary)
  } else {
    symlinkSync(process.execPath, nodeBinary)
  }
  write(join(dir, 'node-version.json'), JSON.stringify({ version: nodeVersion }))
  const npmCli = win
    ? join(dir, 'node', 'node_modules', 'npm', 'bin', 'npm-cli.js')
    : join(dir, 'node', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  write(
    npmCli,
    `const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const args = process.argv.slice(2)
appendFileSync(process.env.DFY_FAKE_NPM_REPORT, JSON.stringify(args) + '\\n')
const spec = args[1]
const prefix = args[args.indexOf('--prefix') + 1]
const pkg = join(prefix, 'node_modules', '@deepseek-ai', 'dsh')
mkdirSync(join(pkg, 'lib'), { recursive: true })
writeFileSync(join(pkg, 'lib', 'bin.js'), process.env.DFY_FAKE_DSH_BIN ? readFileSync(process.env.DFY_FAKE_DSH_BIN) : '')
if (process.env.DFY_FAKE_NPM_FAIL) {
  console.error('npm error network')
  process.exit(1)
}
writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: spec.slice(spec.lastIndexOf('@') + 1), bin: { dsh: 'lib/bin.js' } }))
`
  )
  makePackage(join(dir, 'pkg', 'node_modules', '@deepseek-ai', 'dsh'), '0.2.2-rc.5')
  write(join(dir, 'pkg', 'package.json'), JSON.stringify({ name: 'dafeiyu-dsh-engine', private: true, allowScripts: { koffi: true }, dependencies: { '@deepseek-ai/dsh': '^0.2.2-rc.5' } }))
  return dir
}

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test('检查官方新版、只更新 dsh 包：Node.js 不重下，会话不动，失败时旧版照常能用', async () => {
  const dir = makeUpdatableEngine(fresh('update'))
  const home = fresh('update-home')
  write(join(home, 'sessions', 'old-session.json'), '{"keep":true}')
  const report = join(fresh('update-report'), 'npm.jsonl')
  writeFileSync(report, '')
  process.env.DFY_FAKE_NPM_REPORT = report
  const npmCalls = () => readFileSync(report, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const urls = []
  let latest = { version: '0.3.0', engines: { node: '>=24.9.0' } }
  let nodeIndex = []
  const events = []
  const core = new DshCore({
    baseDir: dir,
    homeDir: home,
    fetch: async (url) => {
      urls.push(url)
      if (url === 'https://registry.example/@deepseek-ai/dsh/latest') {
        return jsonResponse(latest)
      }
      if (url === 'https://nodejs.example/dist/index.json') {
        return jsonResponse(nodeIndex)
      }
      return jsonResponse({}, 404)
    },
    emit: (event) => events.push(event),
  })
  const options = { registry: 'https://registry.example/', nodeMirror: 'https://nodejs.example/dist' }

  // 有新版
  assert.deepEqual(await core.checkUpdate(options.registry), {
    current: '0.2.2-rc.5',
    latest: '0.3.0',
    newer: true,
    nodeRange: '>=24.9.0',
    nodeOk: true,
  })
  const nodeBefore = readFileSync(join(dir, 'node-version.json'), 'utf8')

  // 更新：只装 dsh 包，版本号写死成 latest 查到的那个
  const updated = await core.update(options)
  assert.equal(updated.state, 'installed', updated.error)
  assert.equal(updated.dshVersion, '0.3.0')
  assert.equal(readFileSync(join(dir, 'node-version.json'), 'utf8'), nodeBefore)
  assert.ok(!urls.some((url) => url.includes('nodejs.example')), 'Node.js 不应该重新下载')
  assert.deepEqual(npmCalls().map((args) => [args[0], args[1], args[args.indexOf('--registry') + 1]]), [
    ['install', '@deepseek-ai/dsh@0.3.0', 'https://registry.example'],
  ])
  // 新版装在 pkg.new 里，装好后换过去；沿用原来的 package.json（allowScripts）
  assert.equal(npmCalls()[0][npmCalls()[0].indexOf('--prefix') + 1], join(dir, 'pkg.new'))
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'pkg', 'package.json'), 'utf8')).allowScripts['node-pty'], true)
  assert.ok(!existsSync(join(dir, 'pkg.new')) && !existsSync(join(dir, 'pkg.old')))
  assert.equal(readFileSync(join(home, 'sessions', 'old-session.json'), 'utf8'), '{"keep":true}')
  assert.ok(events.some((event) => event.type === 'log' && event.line.includes('0.2.2-rc.5 → 0.3.0')))

  // 已是最新：不再运行 npm
  assert.equal((await core.checkUpdate(options.registry)).newer, false)
  assert.equal((await core.update(options)).dshVersion, '0.3.0')
  assert.equal(npmCalls().length, 1)

  // npm 失败：旧版原样保留，pkg.new 清掉，显示错误
  latest = { version: '0.4.0', engines: { node: '>=24.9.0' } }
  process.env.DFY_FAKE_NPM_FAIL = '1'
  try {
    await assert.rejects(core.update(options), /exited with code 1/)
  } finally {
    delete process.env.DFY_FAKE_NPM_FAIL
  }
  let status = await core.status()
  assert.equal(status.state, 'error')
  assert.equal(status.dshVersion, '0.3.0')
  assert.ok(!existsSync(join(dir, 'pkg.new')))

  // 新版要求更新的 Node.js：最新的 Node.js 24 也不够时不动任何东西
  latest = { version: '0.5.0', engines: { node: '^24.22.3 || >=26.13.1' } }
  nodeIndex = [{ version: 'v24.20.0', files: ['win-x64-zip', 'linux-x64', 'osx-arm64-tar', 'osx-x64-tar', 'win-arm64-zip', 'linux-arm64'] }]
  const info = await core.checkUpdate(options.registry)
  assert.equal(info.newer, true)
  assert.equal(info.nodeOk, false)
  await assert.rejects(core.update(options), /needs Node\.js \^24\.22\.3 \|\| >=26\.13\.1/)
  status = await core.status()
  assert.equal(status.dshVersion, '0.3.0')
  assert.equal(readFileSync(join(dir, 'node-version.json'), 'utf8'), nodeBefore)
  assert.equal(npmCalls().length, 2)

  // 只接受 https 的 npm 源；查不到版本号时报错
  await assert.rejects(core.checkUpdate('http://registry.example'), /invalid npm registry/)
  latest = { name: 'x' }
  await assert.rejects(core.checkUpdate(options.registry), /no usable dsh version/)
  delete process.env.DFY_FAKE_NPM_REPORT
})

/**
 * 假的 dsh 命令（lib/bin.js）：像真的 DSH 一样派生一个 detached 的子进程，
 * 把自己的版本号、进程号、工作文件夹和 API Key 记到 DFY_FAKE_DSH_REPORT，再打印工作台地址
 */
const LIVE_DSH = `const { spawn } = require('node:child_process')
const { appendFileSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const version = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')).version
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, detached: true })
child.unref()
appendFileSync(process.env.DFY_FAKE_DSH_REPORT, JSON.stringify({ version, pid: process.pid, child: child.pid, cwd: process.cwd(), apiKey: process.env.DEEPSEEK_API_KEY }) + '\\n')
process.on('SIGTERM', () => process.exit(0))
console.log('dsh web: http://127.0.0.1:4321/?token=t')
setInterval(() => {}, 1000)
`

test('运行中更新：先停止 DSH（连同派生的进程），装好后用原来的 API Key 和工作文件夹重新启动；更新失败时重新启动原来的版本', async () => {
  const dir = makeUpdatableEngine(fresh('live-update'))
  const scripts = fresh('live-update-scripts')
  const bin = join(scripts, 'bin.js')
  write(bin, LIVE_DSH)
  copyFileSync(bin, join(dir, 'pkg', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'))
  const report = join(scripts, 'dsh.jsonl')
  writeFileSync(report, '')
  writeFileSync(join(scripts, 'npm.jsonl'), '')
  process.env.DFY_FAKE_NPM_REPORT = join(scripts, 'npm.jsonl')
  process.env.DFY_FAKE_DSH_BIN = bin
  process.env.DFY_FAKE_DSH_REPORT = report
  const launches = () => readFileSync(report, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const workspace = fresh('live-update-workspace')
  const events = []
  let latest = '0.3.0'
  const core = new DshCore({
    baseDir: dir,
    homeDir: fresh('live-update-home'),
    fetch: async (url) =>
      url === 'https://registry.example/@deepseek-ai/dsh/latest'
        ? jsonResponse({ version: latest, engines: { node: '>=24.9.0' } })
        : jsonResponse({}, 404),
    emit: (event) => events.push(event),
  })
  const options = { registry: 'https://registry.example/', nodeMirror: 'https://nodejs.example/dist' }
  /** 每次启动的 dsh：版本号、API Key、工作文件夹 */
  const launched = (entry) => ({ version: entry.version, apiKey: entry.apiKey, cwd: realpathSync(entry.cwd) })
  const expected = (version) => ({ version, apiKey: 'sk-live', cwd: realpathSync(workspace) })
  const pids = []
  try {
    const running = await core.start({ apiKey: 'sk-live', workspace })
    assert.equal(running.state, 'running', running.error)
    const [first] = launches()
    assert.deepEqual(launched(first), expected('0.2.2-rc.5'))
    pids.push(first.pid, first.child)

    // 有新版：停止旧版（连同它派生的进程），换上新版，再用原来的 API Key 和工作文件夹启动
    const updated = await core.update(options)
    assert.equal(updated.state, 'running', updated.error)
    assert.equal(updated.dshVersion, '0.3.0')
    assert.equal(updated.workspace, workspace)
    assert.deepEqual([first.pid, first.child].filter(pidAlive), [], 'old DSH processes left after the update')
    assert.equal(launches().length, 2)
    const second = launches()[1]
    assert.deepEqual(launched(second), expected('0.3.0'))
    pids.push(second.pid, second.child)
    assert.ok(!existsSync(join(dir, 'pkg.new')) && !existsSync(join(dir, 'pkg.old')))

    // 更新失败（下载中断）：旧版原样保留，并且重新启动它，然后报告错误
    latest = '0.4.0'
    process.env.DFY_FAKE_NPM_FAIL = '1'
    try {
      await assert.rejects(core.update(options), /exited with code 1/)
    } finally {
      delete process.env.DFY_FAKE_NPM_FAIL
    }
    const restarted = await core.status()
    assert.equal(restarted.state, 'running', restarted.error)
    assert.equal(restarted.dshVersion, '0.3.0')
    assert.deepEqual([second.pid, second.child].filter(pidAlive), [], 'DSH processes left after the failed update')
    assert.equal(launches().length, 3)
    const third = launches()[2]
    assert.deepEqual(launched(third), expected('0.3.0'))
    pids.push(third.pid, third.child)
    assert.ok(!existsSync(join(dir, 'pkg.new')))
    assert.ok(events.some((event) => event.type === 'log' && event.line.includes('重新启动原来的 dsh 0.3.0')))

    // 没在运行时更新：只更新，不启动
    assert.equal((await core.stop()).state, 'stopped')
    latest = '0.5.0'
    const quiet = await core.update(options)
    assert.equal(quiet.state, 'installed', quiet.error)
    assert.equal(quiet.dshVersion, '0.5.0')
    assert.equal(launches().length, 3)
  } finally {
    await core.stop().catch(() => {})
    for (const pid of pids.filter(pidAlive)) {
      process.kill(pid, 'SIGKILL')
    }
    delete process.env.DFY_FAKE_NPM_REPORT
    delete process.env.DFY_FAKE_DSH_BIN
    delete process.env.DFY_FAKE_DSH_REPORT
  }
})

test('用电脑上已有的 DSH 时不检查、不更新（它由自己的安装包更新）', async () => {
  const core = new DshCore({
    baseDir: fresh('existing-update'),
    homeDir: fresh('existing-update-home'),
    existing: { kind: 'desktop', root: '/x', command: '/x/dsh', args: [], env: {}, dshVersion: '0.2.2' },
    fetch: () => Promise.reject(new Error('no network')),
    emit: () => {},
  })
  await assert.rejects(core.checkUpdate('https://registry.npmjs.org'), /existing DSH/)
  await assert.rejects(core.update({ registry: 'https://registry.npmjs.org', nodeMirror: 'https://nodejs.org/dist' }), /existing DSH/)
})

test('卸载时 pkg.new、pkg.old（更新中断留下的）也一起删掉', async () => {
  const dir = makeEngine(fresh('leftover'))
  makePackage(join(dir, 'pkg.new', 'node_modules', '@deepseek-ai', 'dsh'))
  makePackage(join(dir, 'pkg.old', 'node_modules', '@deepseek-ai', 'dsh'))
  assert.equal(await removeEngineFiles(dir), 0)
  assert.ok(!existsSync(dir))
})

// 避免在系统临时文件夹里留下东西
test('测试文件夹不在系统临时文件夹里', () => {
  assert.ok(!root.startsWith(tmpdir()) || process.env.RUNNER_TEMP)
})
