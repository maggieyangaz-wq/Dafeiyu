#!/usr/bin/env node
// 生成应用内升级用的更新包（“上传更新包”和“检查更新”共用）：
//   Windows  Dafeiyu-X.Y.Z-Windows-x64-Update.zip = manifest.json + Dafeiyu-X.Y.Z-Windows-x64-Setup.exe
//   Mac      Dafeiyu-X.Y.Z-macOS-arm64-Update.zip = manifest.json + Dafeiyu-X.Y.Z-macOS-arm64-App.zip
//            （App.zip 是用 ditto -c -k --keepParent 压缩的 Dafeiyu.app，保留应用包里的符号链接和签名）
// 用法：node scripts/make-update-package.mjs <Setup.exe 或 App.zip> [输出目录]
// 按文件名判断平台；版本号取自仓库根目录 package.json（或 DFY_VERSION），与文件名保持一致。
// manifest.json 用 DFY_UPDATE_SIGNING_KEY 签名（scripts/lib/update-signing.mjs），签名放在包里的 manifest.sig。
import { createHash } from 'node:crypto'
import { readFile, mkdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { SIGNATURE_ENTRY, signManifest, signingKey } from './lib/update-signing.mjs'
import { artifactNames, readVersion, versionCode } from './lib/version.mjs'
import { writeZip } from './lib/zip-writer.mjs'

const [installerArg, outDirArg] = process.argv.slice(2)
if (!installerArg) {
  console.error('用法: node scripts/make-update-package.mjs <Setup.exe 或 App.zip> [输出目录]')
  process.exit(2)
}

// 更新包必须签名（发版时密钥来自仓库的 Actions 密钥 DFY_UPDATE_SIGNING_KEY）
const key = signingKey({ required: true })
const version = readVersion()
const names = artifactNames(version)
const installer = resolve(installerArg)
const outDir = resolve(outDirArg ?? dirname(installer))
const file = basename(installer)
const targets = {
  [names.windowsSetup]: {
    kind: 'windows-installer',
    platform: 'win32',
    arch: 'x64',
    output: names.windowsUpdate,
  },
  [names.macApp]: { kind: 'macos-app', platform: 'darwin', arch: 'arm64', output: names.macUpdate },
}
const target = targets[file]
if (!target) {
  console.error(`文件名应为 ${names.windowsSetup} 或 ${names.macApp}，实际为 ${file}`)
  process.exit(1)
}

const commit = (() => {
  // DFY_COMMIT：Mac 任务在单独的运行里，GITHUB_SHA 不一定是要构建的提交（.github/workflows/mac-jobs.yml）
  if (process.env.DFY_COMMIT || process.env.GITHUB_SHA) {
    return process.env.DFY_COMMIT || process.env.GITHUB_SHA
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
  kind: target.kind,
  platform: process.env.DFY_UPDATE_PLATFORM || target.platform,
  arch: process.env.DFY_UPDATE_ARCH || target.arch,
  version,
  versionCode: versionCode(version),
  file,
  sha256: createHash('sha256').update(data).digest('hex'),
  size: data.length,
  createdAt: new Date().toISOString(),
  ...(commit ? { commit } : {}),
}

await mkdir(outDir, { recursive: true })
const output = join(outDir, target.output)
const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)
await writeZip(output, [
  { name: 'manifest.json', data: manifestBytes },
  // 发布密钥对 manifest.json 的签名：应用只装签名对得上的包（desktop/src/updateSignature.ts）
  { name: SIGNATURE_ENTRY, data: Buffer.from(signManifest(manifestBytes, key.privateKey)) },
  // 安装程序和应用压缩包本身已压缩，直接存储即可
  { name: file, data, store: true },
])
console.log(`✓ ${output}`)
console.log(JSON.stringify(manifest, null, 2))
