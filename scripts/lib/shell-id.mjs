// 电脑端程序（Electron 主进程、preload、打包配置）的指纹，用来判断「只更新界面」的小更新包能不能用。
//
// 指纹只看会影响电脑端程序的源码：两个版本的指纹相同，说明电脑端程序没变，只有网页界面变了，
// 已经装好的电脑端就能直接换上新版界面（Dafeiyu-X.Y.Z-Desktop-Web-Update.zip，约 8MB）；
// 指纹不同就必须用完整更新包。指纹会写进电脑端程序（desktop/scripts/build.mjs），也写进界面更新包。
//
// 规则：
//   - 包含 desktop/ 下电脑端程序的源码、打包脚本与配置、依赖锁文件、图标等资源，
//     以及电脑端和网页共用的接口定义（src/platform/desktopApi.ts）、远程操控协议（remote/src/protocol.ts）
//   - 不含版本号：package.json / package-lock.json 里的 version 字段会去掉，否则每次发版指纹都会变
//   - 文本文件统一换行符（Windows 运行器检出时可能是 CRLF），保证三个平台算出的指纹一致
//   - 不含电脑端的测试脚本（desktop/scripts/test-*.mjs、mock-*.mjs）
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT } from './version.mjs'

/** 指纹算法的版本：改了下面的规则就加一，让新旧指纹一定不同 */
const ALGORITHM = 'dafeiyu-shell-v1'

/** 整个目录都算进指纹（跳过构建输出和依赖目录） */
const DIRECTORIES = ['desktop/src', 'desktop/resources']
/** 单个文件 */
const FILES = [
  'desktop/scripts/build.mjs',
  'desktop/electron-builder.config.mjs',
  'desktop/package.json',
  'desktop/package-lock.json',
  'desktop/tsconfig.json',
  'src/platform/desktopApi.ts',
  'remote/src/protocol.ts',
  'scripts/lib/version.mjs',
  'scripts/lib/shell-id.mjs',
  'scripts/lib/desktop-web.mjs',
]
const SKIP_DIRS = new Set(['node_modules', 'dist', 'test-dist', 'release', 'release-next'])

const walk = (root, dir, out) => {
  for (const name of readdirSync(join(root, dir)).sort()) {
    if (name.startsWith('.') || SKIP_DIRS.has(name)) {
      continue
    }
    const path = `${dir}/${name}`
    if (statSync(join(root, path)).isDirectory()) {
      walk(root, path, out)
    } else {
      out.push(path)
    }
  }
}

/** 去掉 package.json / package-lock.json 里的版本号 */
const withoutVersion = (text) => {
  const json = JSON.parse(text)
  delete json.version
  if (json.packages?.['']) {
    delete json.packages[''].version
  }
  return JSON.stringify(json)
}

const normalized = (path, data) => {
  if (data.includes(0)) {
    return data
  }
  const text = data.toString('utf8').replace(/\r\n/g, '\n')
  if (path === 'desktop/package.json' || path === 'desktop/package-lock.json') {
    return Buffer.from(withoutVersion(text))
  }
  return Buffer.from(text)
}

/** 参与指纹的文件（相对仓库根目录，用 / 分隔，已排序） */
export const shellFiles = (root = ROOT) => {
  const files = []
  for (const dir of DIRECTORIES) {
    if (existsSync(join(root, dir))) {
      walk(root, dir, files)
    }
  }
  for (const file of FILES) {
    if (existsSync(join(root, file))) {
      files.push(file)
    }
  }
  return [...new Set(files)].map((file) => file.split(sep).join('/')).sort()
}

/** 电脑端程序指纹（64 位十六进制） */
export const shellId = (root = ROOT) => {
  const hash = createHash('sha256').update(`${ALGORITHM}\n`)
  for (const file of shellFiles(root)) {
    const data = normalized(file, readFileSync(join(root, file)))
    hash.update(`${file}\n${data.length}\n`)
    hash.update(data)
    hash.update('\n')
  }
  return hash.digest('hex')
}

// 命令行：node scripts/lib/shell-id.mjs 输出当前源码的指纹
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(shellId())
}
