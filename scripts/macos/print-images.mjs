// 把文件夹里的截图压成 JPEG 后以 base64 打印到日志（CI 调试用，不保存为构建产物）。
// 每张图一段：===IMG <相对路径>=== … ===END===
// 用法：node scripts/macos/print-images.mjs <文件夹>
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

const dir = process.argv[2]
const walk = (path) =>
  statSync(path).isDirectory()
    ? readdirSync(path).flatMap((name) => walk(join(path, name)))
    : [path]
for (const file of walk(dir).filter((path) => path.endsWith('.png'))) {
  const jpg = join(tmpdir(), `print-${Date.now()}.jpg`)
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '75', file, '--out', jpg], {
    stdio: 'ignore',
  })
  const data = readFileSync(jpg).toString('base64')
  console.log(`===IMG ${relative(dir, file).replace(/\.png$/, '.jpg')}===`)
  for (let i = 0; i < data.length; i += 4000) {
    console.log(data.slice(i, i + 4000))
  }
  console.log('===END===')
}
