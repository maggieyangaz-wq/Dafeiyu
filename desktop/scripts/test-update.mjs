// 桌面端更新包校验测试（纯 Node.js，Linux/Windows 均可运行）。
// 先运行 node scripts/build.mjs 生成 test-dist/update.cjs。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SIGNATURE_ENTRY, keyFromSecret, signManifest } from '../../scripts/lib/update-signing.mjs'
import { writeZip } from '../../scripts/lib/zip-writer.mjs'

process.env.DFY_UPDATE_PLATFORM = 'win32'
process.env.DFY_UPDATE_ARCH = 'x64'

const require = createRequire(import.meta.url)
const { inspectUpdate, extractInstaller } = require('../test-dist/update.cjs')

const dir = mkdtempSync(join(tmpdir(), 'dfy-update-test-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))

// 测试用的发布密钥，以及一把“别人的”密钥
const KEY = keyFromSecret('dafeiyu-unit-test-signing-key-0123456789')
const OTHER_KEY = keyFromSecret('someone-elses-signing-key-0123456789abcdef')
const check = { publicKey: KEY.publicKey }

const installer = Buffer.from('MZ fake installer for tests '.repeat(1000))
const sha = createHash('sha256').update(installer).digest('hex')
const code = (v) => {
  const [a, b, c] = v.split('.').map(Number)
  return a * 1_000_000 + b * 1_000 + c
}

let counter = 0
const makePackage = async (
  overrides = {},
  { data = installer, fileName, skipManifest = false, signWith = KEY, tamper } = {}
) => {
  const version = overrides.version ?? '1.0.1'
  const file = overrides.file ?? `Dafeiyu-${version}-Windows-x64-Setup.exe`
  const manifest = {
    app: 'dafeiyu',
    kind: 'windows-installer',
    platform: 'win32',
    arch: 'x64',
    version,
    versionCode: code(version),
    file,
    sha256: sha,
    size: data.length,
    createdAt: new Date().toISOString(),
    ...overrides,
  }
  const target = join(dir, `pkg-${counter++}.zip`)
  const entries = [{ name: fileName ?? file, data, store: true }]
  if (!skipManifest) {
    const bytes = Buffer.from(JSON.stringify(manifest))
    // tamper：签名之后再改 manifest（模拟别人改了包里的版本号或安装程序哈希）
    const shipped = tamper ? Buffer.from(JSON.stringify({ ...manifest, ...tamper })) : bytes
    entries.unshift({ name: 'manifest.json', data: shipped })
    if (signWith) {
      entries.unshift({
        name: SIGNATURE_ENTRY,
        data: Buffer.from(signManifest(bytes, signWith.privateKey)),
      })
    }
  }
  await writeZip(target, entries)
  return target
}

test('合法的新版本更新包通过校验并能解出安装程序', async () => {
  const pkg = await makePackage()
  const result = await inspectUpdate(pkg, '1.0.0', check)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.manifest.version, '1.0.1')
  const extracted = await extractInstaller(result)
  assert.ok(existsSync(extracted))
  assert.ok(readFileSync(extracted).equals(installer))
})

test('跨大版本升级', async () => {
  const result = await inspectUpdate(await makePackage({ version: '2.0.0' }), '1.9.999', check)
  assert.equal(result.ok, true)
})

const expectReason = async (pkgPromise, current, reason, options = check) => {
  const result = await inspectUpdate(await pkgPromise, current, options)
  assert.equal(result.ok, false)
  assert.equal(result.reason, reason, JSON.stringify(result))
}

test('拒绝相同版本', () => expectReason(makePackage({ version: '1.0.0' }), '1.0.0', 'same'))
test('拒绝降级', () => expectReason(makePackage({ version: '0.9.0' }), '1.0.0', 'older'))
test('拒绝校验和不一致', () =>
  expectReason(makePackage({ sha256: '0'.repeat(64) }), '1.0.0', 'checksum'))
test('拒绝其他应用的包', () => expectReason(makePackage({ app: 'other' }), '1.0.0', 'wrong-app'))
test('拒绝其他平台的包', () =>
  expectReason(makePackage({ platform: 'darwin' }), '1.0.0', 'wrong-platform'))
test('拒绝 versionCode 与版本号不一致', () =>
  expectReason(makePackage({ versionCode: 9 }), '1.0.0', 'bad-manifest'))
test('拒绝缺少 manifest', () =>
  expectReason(makePackage({}, { skipManifest: true }), '1.0.0', 'bad-manifest'))
test('拒绝缺少安装程序', () =>
  expectReason(makePackage({}, { fileName: 'other.exe' }), '1.0.0', 'bad-manifest'))
test('拒绝路径穿越的文件名', async () => {
  const result = await inspectUpdate(
    await makePackage({ file: '../evil.exe' }, { fileName: '../evil.exe' }),
    '1.0.0',
    check
  )
  assert.equal(result.ok, false)
  // yauzl 在读取目录时就会拒绝 ../ 路径
  assert.ok(['bad-manifest', 'unreadable'].includes(result.reason), JSON.stringify(result))
})
test('拒绝不是 ZIP 的文件', () => {
  const bogus = join(dir, 'bogus.zip')
  writeFileSync(bogus, 'not a zip')
  return expectReason(Promise.resolve(bogus), '1.0.0', 'unreadable')
})

test('拒绝没有签名的包', () =>
  expectReason(makePackage({}, { signWith: null }), '1.0.0', 'bad-signature'))
test('拒绝别人的密钥签名的包', () =>
  expectReason(makePackage({}, { signWith: OTHER_KEY }), '1.0.0', 'bad-signature'))
test('拒绝签名后被改过的包（换了安装程序和哈希）', async () => {
  const evil = Buffer.from('MZ evil installer')
  const result = await inspectUpdate(
    await makePackage(
      {},
      {
        data: evil,
        tamper: { sha256: createHash('sha256').update(evil).digest('hex'), size: evil.length },
      }
    ),
    '1.0.0',
    check
  )
  assert.equal(result.reason, 'bad-signature', JSON.stringify(result))
})
test('拒绝签名后改了版本号的包', () =>
  expectReason(
    makePackage({ version: '1.0.1' }, { tamper: { version: '9.0.0', versionCode: 9_000_000 } }),
    '1.0.0',
    'bad-signature'
  ))
test('没有内置公钥的构建拒绝所有更新包', () =>
  expectReason(makePackage(), '1.0.0', 'bad-signature', { publicKey: null }))
