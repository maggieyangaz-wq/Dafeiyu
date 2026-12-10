import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { writeZip } from '../lib/zip-writer.mjs'

test('writeZip 生成标准 ZIP（unzip 可读）', async (t) => {
  let hasUnzip = true
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' })
  } catch {
    hasUnzip = false
  }
  const dir = mkdtempSync(join(tmpdir(), 'dfy-zip-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const target = join(dir, 'a.zip')
  const big = Buffer.alloc(300_000, 7)
  await writeZip(target, [
    { name: 'manifest.json', data: Buffer.from('{"a":1}\n') },
    { name: '中文.bin', data: big, store: true },
  ])
  const bytes = readFileSync(target)
  assert.equal(bytes.readUInt32LE(0), 0x04034b50)
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50)
  if (!hasUnzip) {
    t.skip('unzip not installed')
    return
  }
  // Ubuntu 24.04 的 unzip 6.0-28 在 UTF-8 区域设置下会把带 UTF-8 标记的文件名转乱码，
  // 用 C 区域设置让它按原样写出文件名
  const env = { ...process.env, LC_ALL: 'C' }
  execFileSync('unzip', ['-q', '-t', target], { env })
  execFileSync('unzip', ['-q', target, '-d', join(dir, 'out')], { env })
  assert.equal(readFileSync(join(dir, 'out', 'manifest.json'), 'utf8'), '{"a":1}\n')
  assert.ok(readFileSync(join(dir, 'out', '中文.bin')).equals(big))
})
