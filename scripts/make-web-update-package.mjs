#!/usr/bin/env node
// 生成电脑端（Windows / Mac 通用）只更新界面的小更新包：
//   Dafeiyu-X.Y.Z-Desktop-Web-Update.zip  = manifest.json + Dafeiyu-X.Y.Z-Desktop-Web.zip（界面文件）
//   Dafeiyu-X.Y.Z-Desktop-Web-Update.json = 同一份 manifest，应用检查更新时先读它（几百字节）
// manifest 里的 shell 是电脑端程序指纹（scripts/lib/shell-id.mjs）：只有指纹相同的已安装版本能直接换上这份界面，
// 其他版本照旧下载完整更新包。界面文件按 scripts/lib/desktop-web.mjs 的规则从网页产物里挑选，与安装包里的一致。
// 用法：node scripts/make-web-update-package.mjs [网页产物目录，默认 dist] [输出目录，默认当前目录]
// 版本号取自仓库根目录 package.json（或 DFY_VERSION），必须与网页产物里的版本一致。
// manifest.json 用 DFY_UPDATE_SIGNING_KEY 签名（scripts/lib/update-signing.mjs），签名放在包里的 manifest.sig。
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { desktopWebFiles } from './lib/desktop-web.mjs'
import { shellId } from './lib/shell-id.mjs'
import { SIGNATURE_ENTRY, signManifest, signingKey } from './lib/update-signing.mjs'
import { ROOT, artifactNames, readVersion, versionCode } from './lib/version.mjs'
import { writeZip } from './lib/zip-writer.mjs'

const [webArg, outDirArg] = process.argv.slice(2)
const webDist = resolve(webArg ?? join(ROOT, 'dist'))
const outDir = resolve(outDirArg ?? '.')
if (!existsSync(join(webDist, 'index.html'))) {
  console.error(`${webDist} 里没有 index.html，请先运行 pnpm build`)
  process.exit(1)
}

// 更新包必须签名（发版时密钥来自仓库的 Actions 密钥 DFY_UPDATE_SIGNING_KEY）
const key = signingKey({ required: true })
const version = readVersion()
const names = artifactNames(version)
// 网页产物的 version.json 记着构建时的版本号（rspack.config.ts），必须与小更新包的版本一致
const built = JSON.parse(readFileSync(join(webDist, 'version.json'), 'utf8')).version
if (built !== version) {
  console.error(
    `网页产物是 ${built} 版构建的，小更新包的版本是 ${version}：请用同一个版本号重新 pnpm build`
  )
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

await mkdir(outDir, { recursive: true })
const files = desktopWebFiles(webDist)
const inner = join(outDir, names.desktopWeb)
await writeZip(
  inner,
  files.map((name) => ({ name, data: readFileSync(join(webDist, name)) }))
)
const data = readFileSync(inner)
const manifest = {
  app: 'dafeiyu',
  kind: 'web-layer',
  platform: 'any',
  arch: 'any',
  version,
  versionCode: versionCode(version),
  shell: shellId(),
  file: names.desktopWeb,
  sha256: createHash('sha256').update(data).digest('hex'),
  size: data.length,
  files: files.length,
  createdAt: new Date().toISOString(),
  ...(commit ? { commit } : {}),
}
const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
const output = join(outDir, names.desktopWebUpdate)
const manifestBytes = Buffer.from(manifestText)
await writeZip(output, [
  { name: 'manifest.json', data: manifestBytes },
  { name: SIGNATURE_ENTRY, data: Buffer.from(signManifest(manifestBytes, key.privateKey)) },
  // 里面的界面文件已经压缩过，直接存储
  { name: names.desktopWeb, data, store: true },
])
writeFileSync(join(outDir, names.desktopWebManifest), manifestText)
rmSync(inner)
console.log(`✓ ${output}`)
console.log(`✓ ${join(outDir, names.desktopWebManifest)}`)
console.log(manifestText)
