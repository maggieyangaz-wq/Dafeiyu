// Mac 版应用内升级测试（纯 Node.js）：
//   - 认出 .app 的位置、换不了新版的几种情况（隔离运行、磁盘映像里、没有写入权限）
//   - 登录 shell 的 PATH 合并
//   - 在 Mac 上用真实的 sh / ditto / codesign 跑升级脚本：
//       等旧进程退出 → 解压 → 检查签名 → 替换 .app → 去掉隔离标记；签名不对或压缩包坏了时保留旧版并记下原因
// 先运行 node scripts/build.mjs 生成 test-dist/*.cjs。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const {
  appBundlePath,
  launchMacUpdate,
  macInstallProblem,
  macUpdateScript,
  shellQuote,
  takeMacUpdateFailure,
} = require('../test-dist/mac-update.cjs')
const { mergePath, readLoginShellPath } = require('../test-dist/shell-path.cjs')

const mac = process.platform === 'darwin'
const root = mkdtempSync(join(tmpdir(), 'dfy-mac-update-test-'))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))

test('从进程路径找到 .app', () => {
  assert.equal(
    appBundlePath('/Applications/Dafeiyu.app/Contents/MacOS/Dafeiyu'),
    '/Applications/Dafeiyu.app'
  )
  assert.equal(
    appBundlePath('/Users/me/Applications/大肥鱼 副本.app/Contents/MacOS/Dafeiyu'),
    '/Users/me/Applications/大肥鱼 副本.app'
  )
  // 开发时用 electron . 启动
  assert.equal(appBundlePath('/repo/desktop/node_modules/electron/dist/electron'), null)
})

test('换不了新版的情况：隔离运行、磁盘映像里、没有写入权限', () => {
  const ok = { writable: () => true }
  const readOnly = { writable: () => false }
  assert.equal(macInstallProblem('/Applications/Dafeiyu.app', ok), null)
  assert.equal(macInstallProblem(null, ok), 'not-bundle')
  assert.equal(
    macInstallProblem('/private/var/folders/x/T/AppTranslocation/1234/d/Dafeiyu.app', ok),
    'translocated'
  )
  assert.equal(macInstallProblem('/Volumes/大肥鱼 1.7.0/Dafeiyu.app', readOnly), 'disk-image')
  assert.equal(macInstallProblem('/Applications/Dafeiyu.app', readOnly), 'not-writable')
  // 文件夹能写、但 .app 本身不能写（例如别的用户装的）
  assert.equal(
    macInstallProblem('/Applications/Dafeiyu.app', {
      writable: (path) => path === '/Applications',
    }),
    'not-writable'
  )
})

test('sh 单引号转义', () => {
  assert.equal(shellQuote("/tmp/it's here"), `'/tmp/it'\\''s here'`)
  if (process.platform !== 'win32') {
    const value = 'a\'b "c" $HOME `x` 中文'
    assert.equal(
      execFileSync('/bin/sh', ['-c', `printf %s ${shellQuote(value)}`], { encoding: 'utf8' }),
      value
    )
  }
})

test('合并 PATH：登录 shell 的在前，去掉重复和相对路径，补上 Homebrew', () => {
  assert.equal(
    mergePath(
      '/opt/homebrew/bin:/Users/me/.nvm/versions/node/v24.11.0/bin:/usr/bin',
      '/usr/bin:/bin:relative',
      ['/opt/homebrew/bin', '/usr/local/bin']
    ),
    '/opt/homebrew/bin:/Users/me/.nvm/versions/node/v24.11.0/bin:/usr/bin:/bin:/usr/local/bin'
  )
  assert.equal(mergePath(null, '/usr/bin:/bin'), '/usr/bin:/bin')
})

test('读登录 shell 的 PATH', { skip: process.platform === 'win32' }, async () => {
  const shell = existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash'
  const path = await readLoginShellPath(shell)
  assert.ok(path && path.includes('/usr/bin'), String(path))
  // 不存在的 shell：读不到，不报错
  assert.equal(await readLoginShellPath('/no/such/shell', 1000), null)
})

test('升级脚本包含要换的位置，并且是合法的 sh', { skip: process.platform === 'win32' }, () => {
  const script = macUpdateScript({
    pid: 123,
    appZip: "/tmp/it's/App.zip",
    bundle: '/Applications/Dafeiyu.app',
    version: '1.7.0',
    workDir: '/tmp/work',
    logFile: '/tmp/log/update.log',
    resultFile: '/tmp/log/update-result.json',
    relaunch: false,
  })
  assert.match(script, /APP='\/Applications\/Dafeiyu\.app'/)
  assert.match(script, /RELAUNCH=0/)
  const file = join(root, 'syntax.sh')
  writeFileSync(file, script)
  execFileSync('/bin/sh', ['-n', file])
})

// ---------- 真实的升级（只在 Mac 上） ----------

/** 做一个最小的 .app（可执行文件是 sh 脚本），用 ad-hoc 签名 */
const makeApp = (dir, version, { sign = true } = {}) => {
  const app = join(dir, 'Dafeiyu.app')
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
  mkdirSync(join(app, 'Contents', 'Resources'), { recursive: true })
  writeFileSync(
    join(app, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.dafeiyu.test</string>
<key>CFBundleExecutable</key><string>Dafeiyu</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`
  )
  writeFileSync(join(app, 'Contents', 'MacOS', 'Dafeiyu'), `#!/bin/sh\necho ${version}\n`, {
    mode: 0o755,
  })
  writeFileSync(join(app, 'Contents', 'Resources', 'version.txt'), version)
  if (sign) {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app])
  }
  return app
}

const zipApp = (app, zip) => execFileSync('ditto', ['-c', '-k', '--keepParent', app, zip])

const waitFor = async (check, timeoutMs = 30_000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error('timed out')
}

const runUpdate = async (name, newApp) => {
  const dir = join(root, name)
  const installed = makeApp(join(dir, 'Applications'), '1.6.0')
  // 模拟从网上下载的旧版：带隔离标记
  execFileSync('xattr', ['-w', 'com.apple.quarantine', '0081;00000000;Safari;', installed])
  const work = join(dir, 'work')
  mkdirSync(work, { recursive: true })
  const zip = join(work, 'Dafeiyu-1.7.0-macOS-arm64-App.zip')
  newApp(join(dir, 'new'), zip)
  // 正在运行的“旧版大肥鱼”：脚本要等它退出
  const running = spawn('sleep', ['2'], { stdio: 'ignore' })
  const logFile = join(dir, 'logs', 'update.log')
  const resultFile = join(dir, 'logs', 'update-result.json')
  const started = Date.now()
  await launchMacUpdate({
    pid: running.pid,
    appZip: zip,
    bundle: installed,
    version: '1.7.0',
    workDir: work,
    logFile,
    resultFile,
    relaunch: false,
  })
  await waitFor(() => existsSync(logFile) && /完成|失败/.test(readFileSync(logFile, 'utf8')))
  return { installed, logFile, resultFile, elapsed: Date.now() - started, zip, work }
}

test('Mac：等旧版退出后换成新版，去掉隔离标记', { skip: !mac }, async () => {
  const result = await runUpdate('ok', (dir, zip) => zipApp(makeApp(dir, '1.7.0'), zip))
  const log = readFileSync(result.logFile, 'utf8')
  assert.match(log, /完成/, log)
  assert.ok(result.elapsed >= 1500, `脚本没有等旧进程退出（${result.elapsed}ms）`)
  assert.equal(
    readFileSync(join(result.installed, 'Contents', 'Resources', 'version.txt'), 'utf8'),
    '1.7.0'
  )
  execFileSync('codesign', ['--verify', '--deep', '--strict', result.installed])
  const attrs = execFileSync('xattr', [result.installed], { encoding: 'utf8' })
  assert.doesNotMatch(attrs, /com\.apple\.quarantine/)
  assert.equal(existsSync(`${result.installed}.dafeiyu-old`), false)
  assert.equal(existsSync(result.zip), false, '升级包用完后删除')
  assert.equal(existsSync(join(result.work, 'stage')), false)
  assert.equal(takeMacUpdateFailure(result.resultFile), null)
})

test('Mac：新版签名不对时保留旧版，并记下原因（提示一次）', { skip: !mac }, async () => {
  const result = await runUpdate('bad-signature', (dir, zip) => {
    const app = makeApp(dir, '1.7.0')
    // 签名后又被改动
    writeFileSync(join(app, 'Contents', 'Resources', 'version.txt'), 'tampered')
    zipApp(app, zip)
  })
  assert.match(readFileSync(result.logFile, 'utf8'), /失败：signature/)
  assert.equal(
    readFileSync(join(result.installed, 'Contents', 'Resources', 'version.txt'), 'utf8'),
    '1.6.0'
  )
  const failure = takeMacUpdateFailure(result.resultFile)
  assert.equal(failure?.version, '1.7.0')
  assert.equal(failure?.error, 'signature')
  // 只提示一次
  assert.equal(takeMacUpdateFailure(result.resultFile), null)
})

test('Mac：压缩包坏了时保留旧版', { skip: !mac }, async () => {
  const result = await runUpdate('bad-zip', (_dir, zip) => writeFileSync(zip, 'not a zip'))
  assert.match(readFileSync(result.logFile, 'utf8'), /失败：unzip/)
  assert.equal(
    readFileSync(join(result.installed, 'Contents', 'Resources', 'version.txt'), 'utf8'),
    '1.6.0'
  )
  assert.equal(takeMacUpdateFailure(result.resultFile)?.error, 'unzip')
})
