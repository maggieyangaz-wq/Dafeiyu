// 大肥鱼统一版本号规则（单一来源：根目录 package.json 的 version 字段）
//
// - 版本号格式：MAJOR.MINOR.PATCH（语义化版本，不带前缀和预发布后缀）
// - Git 标签：v{MAJOR}.{MINOR}.{PATCH}
// - 安卓 versionCode：MAJOR * 1000000 + MINOR * 1000 + PATCH（单调递增，保证覆盖升级）
// - Windows 文件版本：MAJOR.MINOR.PATCH.0；Mac 的 CFBundleShortVersionString / CFBundleVersion：MAJOR.MINOR.PATCH
// - MINOR、PATCH 取值 0–999，MAJOR 取值 1–2099（versionCode 不超过安卓上限 2100000000）
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('../../', import.meta.url))
export const PACKAGE_JSON = new URL('../../package.json', import.meta.url)

const PATTERN = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/

/** 解析并校验版本号，返回 { major, minor, patch } */
export const parseVersion = (version) => {
  const match = PATTERN.exec(String(version).trim())
  if (!match) {
    throw new Error(`版本号 "${version}" 不符合 MAJOR.MINOR.PATCH 规则（各段为不带前导零的整数）`)
  }
  const [major, minor, patch] = match.slice(1).map(Number)
  if (major > 2099) {
    throw new Error(`MAJOR 不能超过 2099：${version}`)
  }
  return { major, minor, patch }
}

/** 安卓 versionCode，随版本号严格递增 */
export const versionCode = (version) => {
  const { major, minor, patch } = parseVersion(version)
  return major * 1_000_000 + minor * 1_000 + patch
}

/** 比较两个版本号：a > b 返回正数，相等返回 0 */
export const compareVersions = (a, b) => versionCode(a) - versionCode(b)

export const bumpVersion = (version, part) => {
  const { major, minor, patch } = parseVersion(version)
  switch (part) {
    case 'major':
      return `${major + 1}.0.0`
    case 'minor':
      return `${major}.${minor + 1}.0`
    case 'patch':
      return `${major}.${minor}.${patch + 1}`
    default:
      parseVersion(part)
      if (compareVersions(part, version) <= 0) {
        throw new Error(`新版本 ${part} 必须大于当前版本 ${version}`)
      }
      return part
  }
}

/** 读取当前版本；设置 DFY_VERSION 环境变量可覆盖（仅用于 CI 生成升级测试包） */
export const readVersion = () => {
  const override = process.env.DFY_VERSION?.trim()
  if (override) {
    parseVersion(override)
    return override
  }
  const { version } = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8'))
  parseVersion(version)
  return version
}

export const tagName = (version) => `v${version}`

/** 发布产物命名规则 */
export const artifactNames = (version) => ({
  windowsSetup: `Dafeiyu-${version}-Windows-x64-Setup.exe`,
  windowsUpdate: `Dafeiyu-${version}-Windows-x64-Update.zip`,
  /** Mac（Apple 芯片）：首次安装用的磁盘映像 */
  macDmg: `Dafeiyu-${version}-macOS-arm64.dmg`,
  /** Mac 应用内升级用的更新包（manifest.json + 用 ditto 压缩的 Dafeiyu.app） */
  macUpdate: `Dafeiyu-${version}-macOS-arm64-Update.zip`,
  /** Mac 更新包里的应用压缩包 */
  macApp: `Dafeiyu-${version}-macOS-arm64-App.zip`,
  /** 电脑端（Windows / Mac 通用）只更新界面的小更新包：manifest.json + 界面文件压缩包 */
  desktopWebUpdate: `Dafeiyu-${version}-Desktop-Web-Update.zip`,
  /** 小更新包的说明（与包内 manifest.json 相同），应用检查更新时先读它判断能不能用小更新包 */
  desktopWebManifest: `Dafeiyu-${version}-Desktop-Web-Update.json`,
  /** 小更新包里的界面文件压缩包 */
  desktopWeb: `Dafeiyu-${version}-Desktop-Web.zip`,
  android: `Dafeiyu-${version}-Android.apk`,
  web: `Dafeiyu-${version}-Web.zip`,
  source: `Dafeiyu-${version}-Source.zip`,
  checksums: 'SHA256SUMS.txt',
})
