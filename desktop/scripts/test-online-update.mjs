// 在线更新（检查更新 → 下载 → 校验）测试：用本地模拟的 GitHub Releases，纯 Node.js，Linux/Windows 均可运行。
// 先运行 node scripts/build.mjs 生成 test-dist/online-update.cjs。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { SIGNATURE_ENTRY, keyFromSecret, signManifest } from '../../scripts/lib/update-signing.mjs'
import { writeZip } from '../../scripts/lib/zip-writer.mjs'
import { startMockReleaseServer } from './mock-release-server.mjs'

process.env.DFY_UPDATE_PLATFORM = 'win32'
process.env.DFY_UPDATE_ARCH = 'x64'

const require = createRequire(import.meta.url)
const {
  checkForUpdate,
  downloadUpdate,
  parseSums,
  releaseHighlights,
  updateAssetName,
} = require('../test-dist/online-update.cjs')

const KEY = keyFromSecret('dafeiyu-unit-test-signing-key-0123456789')
const publicKey = KEY.publicKey

const root = mkdtempSync(join(tmpdir(), 'dfy-online-update-test-'))
after(() => rmSync(root, { recursive: true, force: true }))

const code = (v) => {
  const [a, b, c] = v.split('.').map(Number)
  return a * 1_000_000 + b * 1_000 + c
}
// 约 1.5MB，下载时会分多块、触发进度回调
const installer = Buffer.alloc(1536 * 1024, 'MZ fake installer ')

let counter = 0
/** 生成一个模拟发布目录，里面是 version 的更新包；manifestVersion 可模拟包内版本与发布不一致 */
const makeRelease = async (version, { manifestVersion = version, sums } = {}) => {
  const dir = join(root, `release-${counter++}`)
  mkdirSync(dir)
  const file = `Dafeiyu-${manifestVersion}-Windows-x64-Setup.exe`
  const manifest = {
    app: 'dafeiyu',
    kind: 'windows-installer',
    platform: 'win32',
    arch: 'x64',
    version: manifestVersion,
    versionCode: code(manifestVersion),
    file,
    sha256: createHash('sha256').update(installer).digest('hex'),
    size: installer.length,
    createdAt: new Date().toISOString(),
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifest))
  await writeZip(join(dir, updateAssetName(version)), [
    { name: 'manifest.json', data: manifestBytes },
    { name: SIGNATURE_ENTRY, data: Buffer.from(signManifest(manifestBytes, KEY.privateKey)) },
    { name: file, data: installer, store: true },
  ])
  writeFileSync(join(dir, `Dafeiyu-${version}-Android.apk`), 'apk')
  if (sums !== undefined) {
    writeFileSync(join(dir, 'SHA256SUMS.txt'), sums)
  }
  return dir
}

const servers = []
after(() => Promise.all(servers.map((server) => server.close())))
const serve = async (dir, options = {}) => {
  const server = await startMockReleaseServer({ dir, ...options })
  servers.push(server)
  return {
    server,
    feed: {
      repo: 'maggieyangaz-wq/Dafeiyu',
      apiBase: server.origin,
      webBase: server.origin,
      fetch: (url, init) => fetch(url, init),
      userAgent: 'Dafeiyu-test',
    },
  }
}

const downloadDir = () => join(root, `download-${counter++}`)

test('解析 SHA256SUMS.txt', () => {
  const sha = 'a'.repeat(64)
  const sums = parseSums(
    `${sha}  Dafeiyu-1.0.0-Android.apk\r\n${'B'.repeat(64)} *Dafeiyu-1.0.0-Web.zip\nnoise\n`
  )
  assert.equal(sums.get('Dafeiyu-1.0.0-Android.apk'), sha)
  assert.equal(sums.get('Dafeiyu-1.0.0-Web.zip'), 'b'.repeat(64))
  assert.equal(sums.size, 2)
})

test('发布说明只保留更新内容', () => {
  const notes =
    '## 大肥鱼 v1.1.0\r\n\r\n- 新功能\r\n  - 细节\r\n\r\n## 下载\r\n\r\n| 平台 | 文件 |\r\n'
  assert.equal(releaseHighlights(notes), '- 新功能\n  - 细节')
  assert.equal(releaseHighlights('普通说明'), '普通说明')
})

test('发现新版本，下载并通过双重校验', async () => {
  const { feed } = await serve(await makeRelease('1.1.0'))
  const { result, release } = await checkForUpdate(feed, '1.0.2')
  assert.equal(result.status, 'available', JSON.stringify(result))
  assert.equal(result.release.version, '1.1.0')
  assert.equal(result.release.assetName, 'Dafeiyu-1.1.0-Windows-x64-Update.zip')
  assert.equal(result.release.notes, '- 模拟发布说明')
  assert.ok(result.release.size > installer.length)
  assert.equal('assetUrl' in result.release, false, '下载地址不暴露给页面')

  const progress = []
  const dir = downloadDir()
  const inspection = await downloadUpdate(feed, release, '1.0.2', dir, {
    publicKey,
    onProgress: (p) => progress.push(p),
  })
  assert.equal(inspection.ok, true, JSON.stringify(inspection))
  assert.equal(inspection.manifest.version, '1.1.0')
  assert.ok(existsSync(inspection.path))
  assert.deepEqual(
    readdirSync(dir),
    ['Dafeiyu-1.1.0-Windows-x64-Update.zip'],
    '不留下 .partial 文件'
  )
  assert.ok(progress.length >= 3, `progress events: ${progress.length}`)
  const last = progress.at(-1)
  assert.equal(last.received, last.total)
  assert.equal(last.version, '1.1.0')
})

test('已是最新版本', async () => {
  const { feed } = await serve(await makeRelease('1.1.0'))
  const { result, release } = await checkForUpdate(feed, '1.1.0')
  assert.deepEqual(result, { status: 'latest', currentVersion: '1.1.0', latestVersion: '1.1.0' })
  assert.equal(release, undefined)
})

test('本机版本比发布版更新时不提示升级', async () => {
  const { feed } = await serve(await makeRelease('1.0.1'))
  const { result } = await checkForUpdate(feed, '1.1.0')
  assert.equal(result.status, 'latest')
})

test('GitHub API 限流时改用 SHA256SUMS.txt 检查，仍能下载', async () => {
  const { feed, server } = await serve(await makeRelease('1.2.3'), { apiStatus: 403 })
  const { result, release } = await checkForUpdate(feed, '1.0.0')
  assert.equal(result.status, 'available', JSON.stringify(result))
  assert.equal(result.release.version, '1.2.3')
  assert.ok(
    server.requests.includes('/maggieyangaz-wq/Dafeiyu/releases/latest/download/SHA256SUMS.txt')
  )
  const inspection = await downloadUpdate(feed, release, '1.0.0', downloadDir(), { publicKey })
  assert.equal(inspection.ok, true, JSON.stringify(inspection))
  // 下载时使用按版本固定的地址
  assert.ok(
    server.requests.includes('/maggieyangaz-wq/Dafeiyu/releases/download/v1.2.3/SHA256SUMS.txt')
  )
})

test('更新包与 SHA256SUMS.txt 不一致时拒绝，并删除下载的文件', async () => {
  const sums = `${'0'.repeat(64)}  Dafeiyu-1.1.0-Windows-x64-Update.zip\n`
  const { feed } = await serve(await makeRelease('1.1.0', { sums }))
  const { release } = await checkForUpdate(feed, '1.0.0')
  const dir = downloadDir()
  const inspection = await downloadUpdate(feed, release, '1.0.0', dir, { publicKey })
  assert.equal(inspection.ok, false)
  assert.equal(inspection.reason, 'checksum')
  assert.deepEqual(readdirSync(dir), [])
})

test('SHA256SUMS.txt 里没有更新包时拒绝', async () => {
  const sums = `${'0'.repeat(64)}  Dafeiyu-1.1.0-Android.apk\n`
  const { feed } = await serve(await makeRelease('1.1.0', { sums }))
  const { result, release } = await checkForUpdate(feed, '1.0.0')
  assert.equal(result.status, 'available')
  const inspection = await downloadUpdate(feed, release, '1.0.0', downloadDir(), { publicKey })
  assert.equal(inspection.reason, 'release-incomplete')
})

test('发布缺少 SHA256SUMS.txt 时检查失败', async () => {
  const { feed } = await serve(await makeRelease('1.1.0'), { omitSums: true })
  const { result } = await checkForUpdate(feed, '1.0.0')
  assert.equal(result.status, 'error')
  assert.match(result.message, /SHA256SUMS/)
})

test('包内版本与发布版本不一致时拒绝', async () => {
  const { feed } = await serve(await makeRelease('1.1.0', { manifestVersion: '1.1.1' }))
  const { release } = await checkForUpdate(feed, '1.0.0')
  const inspection = await downloadUpdate(feed, release, '1.0.0', downloadDir(), { publicKey })
  assert.equal(inspection.ok, false)
  assert.equal(inspection.reason, 'release-incomplete')
  assert.equal(inspection.manifest.version, '1.1.1')
})

test('无法连接时返回错误而不是抛出', async () => {
  const { feed, server } = await serve(await makeRelease('1.1.0'))
  await server.close()
  const { result } = await checkForUpdate(feed, '1.0.0')
  assert.equal(result.status, 'error')
})

test('可以取消下载', async () => {
  const { feed } = await serve(await makeRelease('1.1.0'), { chunkDelayMs: 40 })
  const { release } = await checkForUpdate(feed, '1.0.0')
  const controller = new AbortController()
  const dir = downloadDir()
  const inspection = await downloadUpdate(feed, release, '1.0.0', dir, {
    publicKey,
    signal: controller.signal,
    onProgress: (p) => {
      if (p.received > 0) {
        controller.abort()
      }
    },
  })
  assert.equal(inspection.ok, false)
  assert.equal(inspection.reason, 'cancelled')
  assert.deepEqual(readdirSync(dir), [])
})

test('下载的更新包签名不对时拒绝（发布页上的包被换成别人签名的包）', async () => {
  const { feed } = await serve(await makeRelease('1.1.0'))
  const { release } = await checkForUpdate(feed, '1.0.0')
  const other = keyFromSecret('someone-elses-signing-key-0123456789abcdef')
  const inspection = await downloadUpdate(feed, release, '1.0.0', downloadDir(), {
    publicKey: other.publicKey,
  })
  assert.equal(inspection.ok, false)
  assert.equal(inspection.reason, 'bad-signature')
})
