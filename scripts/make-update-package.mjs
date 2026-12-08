#!/usr/bin/env node
// 生成 Windows 应用内升级用的更新包：
//   Dafeiyu-X.Y.Z-Windows-x64-Update.zip = manifest.json + Dafeiyu-X.Y.Z-Windows-x64-Setup.exe
// 用法：node scripts/make-update-package.mjs <Setup.exe> [输出目录]
// 版本号取自仓库根目录 package.json（或 DFY_VERSION），与安装程序文件名保持一致。
import { createHash } from 'node:crypto'
import { readFile, mkdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { artifactNames, readVersion, versionCode } from './lib/version.mjs'
import { writeZip } from './lib/zip-writer.mjs'

const [installerArg, outDirArg] = process.argv.slice(2)
if (!installerArg) {
  console.error('用法: node scripts/make-update-package.mjs <Setup.exe> [输出目录]')
  process.exit(2)
}

const version = readVersion()
const names = artifactNames(version)
const installer = resolve(installerArg)
const outDir = resolve(outDirArg ?? dirname(installer))
const file = basename(installer)
if (file !== names.windowsSetup) {
  console.error(`安装程序文件名应为 ${names.windowsSetup}，实际为 ${file}`)
  process.exit(1)
}

const commit = (() => {
  if (process.env.GITHUB_SHA) {
    return process.env.GITHUB_SHA
  }
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    return undefined
  }
})()

const data = await readFile(installer)
const manifest = {
  app: 'dafeiyu',
  kind: 'windows-installer',
  platform: process.env.DFY_UPDATE_PLATFORM || 'win32',
  arch: process.env.DFY_UPDATE_ARCH || 'x64',
  version,
  versionCode: versionCode(version),
  file,
  sha256: createHash('sha256').update(data).digest('hex'),
  size: data.length,
  createdAt: new Date().toISOString(),
  ...(commit ? { commit } : {}),
}

await mkdir(outDir, { recursive: true })
const target = join(outDir, names.windowsUpdate)
await writeZip(target, [
  { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) },
  // 安装程序本身已压缩，直接存储即可
  { name: file, data, store: true },
])
console.log(`✓ ${target}`)
console.log(JSON.stringify(manifest, null, 2))
