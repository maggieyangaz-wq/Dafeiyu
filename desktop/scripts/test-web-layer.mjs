// 只更新界面的小更新包测试（纯 Node.js，Linux/Windows/Mac 均可运行）：
// 生成小更新包 → 检查更新时优先选它 → 下载校验 → 装到数据文件夹 → 启动时决定用哪份界面。
// 先运行 node scripts/build.mjs 生成 test-dist/*.cjs。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
import { shellId } from '../../scripts/lib/shell-id.mjs'
import { SIGNATURE_ENTRY, keyFromSecret, signManifest } from '../../scripts/lib/update-signing.mjs'
import { writeZip } from '../../scripts/lib/zip-writer.mjs'
import { startMockReleaseServer } from './mock-release-server.mjs'

process.env.DFY_UPDATE_PLATFORM = 'win32'
process.env.DFY_UPDATE_ARCH = 'x64'

const require = createRequire(import.meta.url)
const { inspectUpdate } = require('../test-dist/update.cjs')
const { checkForUpdate, downloadUpdate } = require('../test-dist/online-update.cjs')
const { installWebLayer, resolveWebRoot, WEB_UPDATE_DIR } = require('../test-dist/web-layer.cjs')

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SHELL = shellId()
const SECRET = 'dafeiyu-unit-test-signing-key-0123456789'
const KEY = keyFromSecret(SECRET)
const publicKey = KEY.publicKey
const OTHER_SHELL = 'f'.repeat(64)

const root = mkdtempSync(join(tmpdir(), 'dfy-web-layer-test-'))
after(() => rmSync(root, { recursive: true, force: true }))

let counter = 0
const fresh = (name) => {
  const dir = join(root, `${name}-${counter++}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 用 scripts/make-web-update-package.mjs 生成 version 的小更新包，返回输出目录 */
const makeWebPackage = (version, { outDir = fresh('release') } = {}) => {
  const dist = fresh('dist')
  writeFileSync(join(dist, 'index.html'), `<!doctype html><title>大肥鱼 ${version}</title>`)
  writeFileSync(join(dist, 'version.json'), JSON.stringify({ version }))
  mkdirSync(join(dist, 'assets'))
  writeFileSync(join(dist, 'assets', 'app.js'), `console.log(${JSON.stringify(version)})`)
  // 这几个只给网页版 / iOS 用，桌面端界面里不应出现
  writeFileSync(join(dist, 'sw.js'), '// service worker')
  writeFileSync(join(dist, '_headers'), '/*')
  mkdirSync(join(dist, 'ios-startup'))
  writeFileSync(join(dist, 'ios-startup', 'a.png'), 'png')
  execFileSync(
    process.execPath,
    [join(REPO_ROOT, 'scripts', 'make-web-update-package.mjs'), dist, outDir],
    {
      env: { ...process.env, DFY_VERSION: version, DFY_UPDATE_SIGNING_KEY: SECRET },
      stdio: 'pipe',
    }
  )
  return outDir
}

const webZip = (dir, version) => join(dir, `Dafeiyu-${version}-Desktop-Web-Update.zip`)

/** 一个最小的完整更新包（Windows，已签名），与小更新包放在同一个发布里 */
const addFullPackage = async (dir, version) => {
  const installer = Buffer.from('MZ fake installer '.repeat(100))
  const file = `Dafeiyu-${version}-Windows-x64-Setup.exe`
  const [a, b, c] = version.split('.').map(Number)
  const manifestBytes = Buffer.from(
    JSON.stringify({
      app: 'dafeiyu',
      kind: 'windows-installer',
      platform: 'win32',
      arch: 'x64',
      version,
      versionCode: a * 1_000_000 + b * 1_000 + c,
      file,
      sha256: createHash('sha256').update(installer).digest('hex'),
      size: installer.length,
      createdAt: new Date().toISOString(),
    })
  )
  await writeZip(join(dir, `Dafeiyu-${version}-Windows-x64-Update.zip`), [
    { name: 'manifest.json', data: manifestBytes },
    { name: SIGNATURE_ENTRY, data: Buffer.from(signManifest(manifestBytes, KEY.privateKey)) },
    { name: file, data: installer, store: true },
  ])
}

const servers = []
after(() => Promise.all(servers.map((server) => server.close())))
const serve = async (dir, options = {}) => {
  const server = await startMockReleaseServer({ dir, ...options })
  servers.push(server)
  return {
    repo: 'maggieyangaz-wq/Dafeiyu',
    apiBase: server.origin,
    webBase: server.origin,
    fetch: (url, init) => fetch(url, init),
    userAgent: 'Dafeiyu-test',
  }
}

test('小更新包里只有桌面端界面文件，manifest 带电脑端程序指纹', async () => {
  const dir = makeWebPackage('2.0.0')
  assert.deepEqual(readdirSync(dir).sort(), [
    'Dafeiyu-2.0.0-Desktop-Web-Update.json',
    'Dafeiyu-2.0.0-Desktop-Web-Update.zip',
  ])
  const json = JSON.parse(readFileSync(join(dir, 'Dafeiyu-2.0.0-Desktop-Web-Update.json'), 'utf8'))
  assert.equal(json.kind, 'web-layer')
  assert.equal(json.platform, 'any')
  assert.equal(json.arch, 'any')
  assert.equal(json.version, '2.0.0')
  assert.equal(json.shell, SHELL)
  assert.equal(json.files, 3, 'index.html、version.json、assets/app.js')

  const inspection = await inspectUpdate(webZip(dir, '2.0.0'), '1.9.0', {
    publicKey,
    shellId: SHELL,
  })
  assert.equal(inspection.ok, true, JSON.stringify(inspection))
  assert.deepEqual(inspection.manifest, json)
})

test('小更新包带发布签名；别的密钥、没有签名的打包都会失败', async () => {
  const dir = makeWebPackage('2.0.0')
  const other = keyFromSecret('someone-elses-signing-key-0123456789abcdef')
  const wrong = await inspectUpdate(webZip(dir, '2.0.0'), '1.9.0', {
    publicKey: other.publicKey,
    shellId: SHELL,
  })
  assert.equal(wrong.reason, 'bad-signature')
  const dist = fresh('dist')
  writeFileSync(join(dist, 'index.html'), 'x')
  writeFileSync(join(dist, 'version.json'), JSON.stringify({ version: '2.0.0' }))
  const env = { ...process.env, DFY_VERSION: '2.0.0' }
  delete env.DFY_UPDATE_SIGNING_KEY
  const script = join(REPO_ROOT, 'scripts', 'make-web-update-package.mjs')
  assert.throws(() =>
    execFileSync(process.execPath, [script, dist, fresh('out')], { env, stdio: 'pipe' })
  )
  assert.throws(() =>
    execFileSync(process.execPath, [script, dist, fresh('out')], {
      env: { ...env, DFY_UPDATE_SIGNING_KEY: 'too-short' },
      stdio: 'pipe',
    })
  )
})

test('电脑端程序指纹不同或缺少时要求改用完整更新包', async () => {
  const dir = makeWebPackage('2.0.0')
  for (const shell of [OTHER_SHELL, undefined]) {
    const inspection = await inspectUpdate(webZip(dir, '2.0.0'), '1.9.0', {
      publicKey,
      shellId: shell,
    })
    assert.equal(inspection.ok, false)
    assert.equal(inspection.reason, 'needs-full-update')
  }
  const same = await inspectUpdate(webZip(dir, '2.0.0'), '2.0.0', { publicKey, shellId: SHELL })
  assert.equal(same.reason, 'same', '同版本仍按原规则拒绝')
})

test('装上小更新包后启动时用新界面；旧界面文件被清掉', async () => {
  const dataDir = fresh('data')
  const bundledRoot = fresh('bundled')
  for (const version of ['2.0.0', '2.0.1']) {
    const inspection = await inspectUpdate(webZip(makeWebPackage(version), version), '1.9.0', {
      publicKey,
      shellId: SHELL,
    })
    assert.equal(inspection.ok, true, JSON.stringify(inspection))
    const installed = await installWebLayer(inspection, dataDir)
    assert.equal(installed.version, version)
    assert.ok(existsSync(join(installed.root, 'index.html')))
  }
  const base = join(dataDir, WEB_UPDATE_DIR)
  assert.deepEqual(readdirSync(base).sort(), ['2.0.1', 'current.json'])
  const files = readdirSync(join(base, '2.0.1'), { recursive: true }).map((f) =>
    f.replaceAll('\\', '/')
  )
  assert.deepEqual(files.sort(), ['assets', 'assets/app.js', 'index.html', 'version.json'])

  const web = resolveWebRoot({ bundledRoot, bundledVersion: '1.9.0', dataDir, shellId: SHELL })
  assert.equal(web.root, join(base, '2.0.1'))
  assert.equal(web.version, '2.0.1')
  assert.equal(web.layer.shell, SHELL)
  assert.equal(web.discarded, undefined)
})

const installed = async (version) => {
  const dataDir = fresh('data')
  const inspection = await inspectUpdate(webZip(makeWebPackage(version), version), '1.0.0', {
    publicKey,
    shellId: SHELL,
  })
  await installWebLayer(inspection, dataDir)
  return dataDir
}

test('装了改过电脑端程序的完整更新后删掉小更新包', async () => {
  const dataDir = await installed('2.0.0')
  const bundledRoot = fresh('bundled')
  const web = resolveWebRoot({
    bundledRoot,
    bundledVersion: '1.9.0',
    dataDir,
    shellId: OTHER_SHELL,
  })
  assert.deepEqual(web, {
    root: bundledRoot,
    version: '1.9.0',
    layer: null,
    discarded: 'shell-changed',
  })
  assert.equal(existsSync(join(dataDir, WEB_UPDATE_DIR)), false)
})

test('装了同版本或更新的完整更新后删掉小更新包', async () => {
  for (const bundledVersion of ['2.0.0', '2.1.0']) {
    const dataDir = await installed('2.0.0')
    const web = resolveWebRoot({ bundledRoot: 'bundled', bundledVersion, dataDir, shellId: SHELL })
    assert.equal(web.discarded, 'superseded')
    assert.equal(web.version, bundledVersion)
    assert.equal(existsSync(join(dataDir, WEB_UPDATE_DIR)), false)
  }
})

test('界面文件丢失或记录损坏时退回安装包里的界面', async () => {
  const missing = await installed('2.0.0')
  rmSync(join(missing, WEB_UPDATE_DIR, '2.0.0', 'index.html'))
  assert.equal(
    resolveWebRoot({ bundledRoot: 'b', bundledVersion: '1.9.0', dataDir: missing, shellId: SHELL })
      .discarded,
    'missing-files'
  )
  for (const state of [
    'not json',
    JSON.stringify({ version: '2.0.0', shell: SHELL, dir: '../x' }),
  ]) {
    const broken = await installed('2.0.0')
    writeFileSync(join(broken, WEB_UPDATE_DIR, 'current.json'), state)
    const web = resolveWebRoot({
      bundledRoot: 'b',
      bundledVersion: '1.9.0',
      dataDir: broken,
      shellId: SHELL,
    })
    assert.equal(web.discarded, 'unreadable')
    assert.equal(web.root, 'b')
    assert.equal(existsSync(join(broken, WEB_UPDATE_DIR)), false)
  }
  const none = fresh('data')
  assert.deepEqual(
    resolveWebRoot({ bundledRoot: 'b', bundledVersion: '1.9.0', dataDir: none, shellId: SHELL }),
    {
      root: 'b',
      version: '1.9.0',
      layer: null,
    }
  )
})

test('在线检查：电脑端程序没变时选小更新包，下载并校验', async () => {
  const dir = makeWebPackage('2.0.0')
  await addFullPackage(dir, '2.0.0')
  const feed = await serve(dir)
  const { result, release } = await checkForUpdate(feed, '1.9.0', undefined, SHELL)
  assert.equal(result.status, 'available', JSON.stringify(result))
  assert.equal(result.release.kind, 'web-layer')
  assert.equal(result.release.assetName, 'Dafeiyu-2.0.0-Desktop-Web-Update.zip')
  const download = fresh('download')
  const inspection = await downloadUpdate(feed, release, '1.9.0', download, {
    publicKey,
    shellId: SHELL,
  })
  assert.equal(inspection.ok, true, JSON.stringify(inspection))
  assert.equal(inspection.manifest.kind, 'web-layer')
})

test('在线检查：电脑端程序变了时选完整更新包', async () => {
  const dir = makeWebPackage('2.0.0')
  await addFullPackage(dir, '2.0.0')
  const feed = await serve(dir)
  for (const shell of [OTHER_SHELL, undefined]) {
    const { result } = await checkForUpdate(feed, '1.9.0', undefined, shell)
    assert.equal(result.status, 'available', JSON.stringify(result))
    assert.equal(result.release.kind, 'full')
    assert.equal(result.release.assetName, 'Dafeiyu-2.0.0-Windows-x64-Update.zip')
  }
})

test('在线检查：GitHub API 限流时也能从 SHA256SUMS.txt 找到小更新包', async () => {
  const dir = makeWebPackage('2.0.0')
  await addFullPackage(dir, '2.0.0')
  const feed = await serve(dir, { apiStatus: 403 })
  const { result, release } = await checkForUpdate(feed, '1.9.0', undefined, SHELL)
  assert.equal(result.release.kind, 'web-layer', JSON.stringify(result))
  const inspection = await downloadUpdate(feed, release, '1.9.0', fresh('download'), {
    publicKey,
    shellId: SHELL,
  })
  assert.equal(inspection.ok, true, JSON.stringify(inspection))
})

test('在线检查：只有小更新包而电脑端程序变了时提示没有可用的更新包', async () => {
  const feed = await serve(makeWebPackage('2.0.0'))
  const { result } = await checkForUpdate(feed, '1.9.0', undefined, OTHER_SHELL)
  assert.equal(result.status, 'error', JSON.stringify(result))
})

test('在线检查：Mac 安装包还没补上时提示稍后再检查，电脑端程序没变时照样能用小更新包', async () => {
  for (const apiStatus of [0, 403]) {
    const feed = { ...(await serve(makeWebPackage('2.0.0'), { apiStatus })), platform: 'darwin' }
    const waiting = await checkForUpdate(feed, '1.9.0', undefined, OTHER_SHELL)
    assert.deepEqual(waiting, {
      result: { status: 'preparing', currentVersion: '1.9.0', latestVersion: '2.0.0' },
    })
    const small = await checkForUpdate(feed, '1.9.0', undefined, SHELL)
    assert.equal(small.result.release?.kind, 'web-layer', JSON.stringify(small.result))
    const latest = await checkForUpdate(feed, '2.0.0', undefined, OTHER_SHELL)
    assert.equal(latest.result.status, 'latest')
  }
})
