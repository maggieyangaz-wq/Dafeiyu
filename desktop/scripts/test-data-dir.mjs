// 数据存放位置测试（纯 Node.js，Linux/Windows 均可运行）：检查目标文件夹、搬移、失败撤销、启动时的指针文件。
// 先运行 node scripts/build.mjs 生成 test-dist/data-location.cjs。
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const {
  MARKER_FILE,
  POINTER_FILE,
  SUBFOLDER,
  moveDataDir,
  planDataDir,
  readPointer,
  resolveStartup,
  writePointer,
} = require('../test-dist/data-location.cjs')

// 不放在系统临时文件夹里（数据文件夹不允许放在那里）
const root = mkdtempSync(join(process.env.RUNNER_TEMP || join(process.cwd(), 'test-dist'), 'dfy-data-test-'))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))

let counter = 0
const fresh = (name = 'case') => {
  const dir = join(root, `${name}-${counter++}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

const write = (file, content) => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, content)
}

/** 模拟一个数据文件夹：Chromium 存储、DSH 引擎（很多小文件）、DSH 数据、缓存、默认位置的指针文件 */
const makeData = (dir, { files = 300, pointer = false } = {}) => {
  write(join(dir, 'Local Storage', 'leveldb', '000003.log'), 'chat history')
  write(join(dir, 'IndexedDB', 'app_dafeiyu_0.indexeddb.leveldb', 'CURRENT'), 'MANIFEST-000001')
  write(join(dir, 'window-state.json'), '{"width":1200}')
  write(join(dir, MARKER_FILE), '{"app":"dafeiyu"}')
  write(join(dir, 'dsh-home', 'sessions', 'one.json'), '{"id":1}')
  write(join(dir, 'dsh-engine', 'node', 'node.exe'), Buffer.alloc(256 * 1024, 7))
  for (let i = 0; i < files; i++) {
    write(join(dir, 'dsh-engine', 'pkg', 'node_modules', `mod${i % 20}`, `file-${i}.js`), `module.exports = ${i}\n`)
  }
  write(join(dir, 'Cache', 'Cache_Data', 'data_0'), Buffer.alloc(4096))
  write(join(dir, 'GPUCache', 'index'), 'x')
  if (pointer) {
    write(join(dir, POINTER_FILE), '{}')
  }
}

const listAll = (dir, prefix = '') =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listAll(join(dir, entry.name), join(prefix, entry.name))
      : [join(prefix, entry.name)]
  )

const planOptions = (extra) => ({
  installDir: join(root, 'install'),
  tempDir: join(root, 'system-temp'),
  ...extra,
})

test('空文件夹：直接使用；有别的文件：在里面建 Dafeiyu 子文件夹', async () => {
  const current = fresh('current')
  makeData(current, { files: 10 })
  const empty = fresh('empty')
  writeFileSync(join(empty, 'desktop.ini'), '')
  const plan = await planDataDir(planOptions({ picked: empty, current, defaultDir: current }))
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.equal(plan.target, empty)
  assert.equal(plan.mode, 'move')
  assert.ok(plan.sizeBytes > 256 * 1024, 'size counts dsh-engine')
  assert.ok(plan.sizeBytes < 300 * 1024, 'size skips caches')

  const busy = fresh('busy')
  writeFileSync(join(busy, 'notes.txt'), 'mine')
  const nested = await planDataDir(planOptions({ picked: busy, current, defaultDir: current }))
  assert.equal(nested.ok, true, JSON.stringify(nested))
  assert.equal(nested.target, join(busy, SUBFOLDER))

  const missing = join(fresh('parent'), 'new', 'deep')
  const created = await planDataDir(planOptions({ picked: missing, current, defaultDir: current }))
  assert.equal(created.ok, true, JSON.stringify(created))
  assert.equal(created.target, missing)
  assert.equal(existsSync(missing), false, 'planning must not create folders')
})

test('不能用的位置都被拒绝', async () => {
  const current = fresh('current')
  makeData(current, { files: 5 })
  const reject = async (picked, reason, extra = {}) => {
    const plan = await planDataDir(planOptions({ picked, current, defaultDir: current, ...extra }))
    assert.equal(plan.ok, false, `${picked} should be rejected`)
    assert.equal(plan.reason, reason, JSON.stringify(plan))
    return plan
  }
  await reject(current, 'same')
  await reject(join(current, 'sub'), 'inside-current')
  await reject(join(root, 'install', 'data'), 'inside-install')
  await reject(join(root, 'system-temp', 'data'), 'temp')
  // 已有 Dafeiyu 子文件夹且里面有别的文件
  const taken = fresh('taken')
  writeFileSync(join(taken, 'a.txt'), 'a')
  write(join(taken, SUBFOLDER, 'b.txt'), 'b')
  await reject(taken, 'not-empty')
  await reject(join(taken, SUBFOLDER), 'not-empty', { exact: true })
  // 空间不够
  const space = await reject(fresh('space'), 'no-space', { freeBytes: 1024, otherVolume: true })
  assert.ok(space.needBytes > space.freeBytes)
  if (process.platform === 'win32') {
    await reject('\\\\server\\share\\dafeiyu', 'network')
  }
})

test('已有大肥鱼数据的文件夹：直接改用，不搬移', async () => {
  const current = fresh('current')
  makeData(current, { files: 5 })
  const other = fresh('other')
  makeData(other, { files: 5 })
  const plan = await planDataDir(planOptions({ picked: other, current, defaultDir: current }))
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.equal(plan.mode, 'use-existing')
  assert.equal(plan.target, other)
  assert.equal(plan.sizeBytes, 0)
})

test('搬回默认位置：默认位置里只有指针文件也算空', async () => {
  const defaultDir = fresh('default')
  write(join(defaultDir, POINTER_FILE), '{}')
  const current = fresh('custom')
  makeData(current, { files: 5 })
  const plan = await planDataDir(
    planOptions({ picked: defaultDir, exact: true, current, defaultDir })
  )
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.equal(plan.mode, 'move')
  assert.equal(plan.target, defaultDir)
  assert.equal(plan.targetIsDefault, true)
})

for (const forceCopy of [true, false]) {
  test(`搬移数据（${forceCopy ? '跨磁盘复制' : '同一磁盘改名'}）：内容完整，旧位置只剩指针文件`, async () => {
    const from = fresh('from')
    makeData(from, { files: 400, pointer: true })
    const before = listAll(from)
      .filter((file) => !file.startsWith('Cache') && !file.startsWith('GPUCache') && file !== POINTER_FILE)
      .sort()
    const to = join(fresh('drive'), 'Dafeiyu')
    let commits = 0
    let last
    const result = await moveDataDir({
      from,
      to,
      forceCopy,
      commit: () => {
        commits++
        // commit 时新位置的数据必须已经完整
        assert.equal(readFileSync(join(to, 'dsh-home', 'sessions', 'one.json'), 'utf8'), '{"id":1}')
      },
      onProgress: (progress) => {
        last = progress
      },
    })
    assert.equal(commits, 1)
    assert.equal(result.method, forceCopy ? 'copy' : 'rename')
    assert.equal(result.leftovers, 0)
    assert.equal(last.phase, 'cleanup')
    assert.deepEqual(listAll(to).sort(), before)
    assert.equal(readFileSync(join(to, 'dsh-engine', 'pkg', 'node_modules', 'mod3', 'file-123.js'), 'utf8'), 'module.exports = 123\n')
    assert.equal(readFileSync(join(to, 'dsh-engine', 'node', 'node.exe')).length, 256 * 1024)
    assert.deepEqual(readdirSync(from), [POINTER_FILE], 'old folder keeps only the pointer file')
  })
}

test('大文件边复制边报告进度', async () => {
  const from = fresh('from')
  write(join(from, 'dsh-engine', 'node', 'big.bin'), Buffer.alloc(40 * 1024 * 1024, 1))
  chmodSync(join(from, 'dsh-engine', 'node', 'big.bin'), 0o755)
  const to = join(fresh('drive'), 'Dafeiyu')
  const seen = []
  await moveDataDir({
    from,
    to,
    forceCopy: true,
    progressIntervalMs: 0,
    commit: () => {},
    onProgress: (progress) => progress.phase === 'copy' && seen.push(progress.done),
  })
  assert.ok(seen.some((done) => done > 0 && done < 40 * 1024 * 1024), `no partial progress: ${seen}`)
  assert.equal(seen.at(-1), 40 * 1024 * 1024)
  assert.equal(readFileSync(join(to, 'dsh-engine', 'node', 'big.bin')).length, 40 * 1024 * 1024)
  if (process.platform !== 'win32') {
    // node 等可执行文件复制后仍可执行
    assert.equal(statSync(join(to, 'dsh-engine', 'node', 'big.bin')).mode & 0o777, 0o755)
  }
})

test('不在默认位置的旧文件夹搬空后整个删掉', async () => {
  const from = join(fresh('old-drive'), 'Dafeiyu')
  makeData(from, { files: 20 })
  const to = fresh('new')
  await moveDataDir({ from, to, forceCopy: true, commit: () => {} })
  assert.equal(existsSync(from), false)
  assert.ok(existsSync(join(to, 'window-state.json')))
})

test('复制中途出错：删掉已复制的文件，原数据不动', async () => {
  const from = fresh('from')
  makeData(from, { files: 200, pointer: true })
  const before = listAll(from).sort()
  const to = join(fresh('drive'), 'Dafeiyu')
  let commits = 0
  await assert.rejects(
    moveDataDir({ from, to, forceCopy: true, failAfterFiles: 50, commit: () => commits++ }),
    /simulated copy failure/
  )
  assert.equal(commits, 0)
  assert.deepEqual(listAll(from).sort(), before)
  assert.equal(existsSync(to), false, 'new folder created by the move is removed')

  // 目标文件夹原本就存在：清空但保留文件夹
  const existing = fresh('existing-empty')
  await assert.rejects(
    moveDataDir({ from, to: existing, targetExisted: true, forceCopy: true, failAfterFiles: 10, commit: () => {} })
  )
  assert.deepEqual(readdirSync(existing), [])
  assert.deepEqual(listAll(from).sort(), before)
})

for (const forceCopy of [true, false]) {
  test(`写指针文件失败（${forceCopy ? '复制' : '改名'}）：撤销搬移`, async () => {
    const from = fresh('from')
    makeData(from, { files: 30, pointer: true })
    const before = listAll(from).sort()
    const to = join(fresh('drive'), 'Dafeiyu')
    await assert.rejects(
      moveDataDir({
        from,
        to,
        forceCopy,
        commit: () => {
          throw new Error('disk full')
        },
      }),
      /disk full/
    )
    assert.deepEqual(listAll(from).sort(), before)
    assert.equal(existsSync(to), false)
  })
}

test('启动：指针文件决定数据位置，待搬移 / 找不到文件夹分别处理', () => {
  const defaultDir = fresh('default')
  assert.deepEqual(resolveStartup(defaultDir), { kind: 'normal', dataDir: defaultDir })

  const custom = fresh('custom')
  writePointer(defaultDir, { dataDir: custom })
  assert.deepEqual(resolveStartup(defaultDir), { kind: 'normal', dataDir: custom })

  // 指向默认位置时不写 dataDir
  writePointer(defaultDir, { dataDir: defaultDir })
  assert.deepEqual(readPointer(defaultDir), {})

  const gone = join(root, 'unplugged-drive', 'Dafeiyu')
  writePointer(defaultDir, { dataDir: gone })
  assert.deepEqual(resolveStartup(defaultDir), { kind: 'missing', dataDir: gone })

  const pending = {
    from: defaultDir,
    to: custom,
    mode: 'move',
    targetExisted: true,
    requestedAt: new Date().toISOString(),
  }
  writePointer(defaultDir, { pending })
  const move = resolveStartup(defaultDir)
  assert.equal(move.kind, 'move')
  assert.equal(move.pending.to, custom)

  // 与当前位置对不上的待搬移记录被丢掉
  writePointer(defaultDir, { dataDir: custom, pending })
  assert.deepEqual(resolveStartup(defaultDir), { kind: 'normal', dataDir: custom })
  assert.equal(readPointer(defaultDir).pending, undefined)
  assert.equal(readPointer(defaultDir).dataDir, custom)
  assert.equal(existsSync(join(defaultDir, `${POINTER_FILE}.tmp`)), false)
})
