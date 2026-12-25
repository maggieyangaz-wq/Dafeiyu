// GitHub Release 说明：CHANGELOG.md 中当前版本的条目 + 下载说明。
// 每个平台各自发布（scripts/ci/sync-release.mjs），还没发布的平台在下载表里写明「还没有」。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, artifactNames, versionCode } from './version.mjs'

/** 各自独立发布的平台：名字和它在 Release 里的文件（全部上传完才算发布） */
export const PLATFORMS = {
  windows: { label: 'Windows', files: ['windowsSetup', 'windowsUpdate'] },
  mac: { label: 'Mac', files: ['macDmg', 'macUpdate'] },
  android: { label: '安卓', files: ['android'] },
}

/** 不属于某个平台的文件：网页版、电脑端界面小更新包、源码。共用的测试通过以后由 web 任务上传 */
export const SHARED_FILES = ['web', 'desktopWebUpdate', 'desktopWebManifest', 'source']

const changesOf = (version) => {
  const changelogPath = join(ROOT, 'CHANGELOG.md')
  if (!existsSync(changelogPath)) {
    return ''
  }
  const lines = readFileSync(changelogPath, 'utf8').split(/\r?\n/)
  const heading = new RegExp(`^##\\s+\\[?v?${version.replaceAll('.', '\\.')}\\]?(\\s|$)`)
  const start = lines.findIndex((line) => heading.test(line))
  if (start === -1) {
    return ''
  }
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line))
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join('\n')
    .trim()
}

/** missing：还没发布的平台（PLATFORMS 的键） */
export const releaseNotes = (version, { missing = [] } = {}) => {
  const names = artifactNames(version)
  // iPhone 网页版的地址不写进仓库和发布说明；设置了 DFY_WEB_URL 才写出来
  const webUrl = process.env.DFY_WEB_URL
  const rows = {
    windows: [
      `| Windows 10/11（64 位） | \`${names.windowsSetup}\` | 首次安装，可选择安装位置 |`,
      `| Windows 应用内升级 | \`${names.windowsUpdate}\` | 已安装旧版时：设置 → 关于与更新 → 检查更新（自动下载安装），或手动上传这个更新包 |`,
    ],
    mac: [
      `| Mac（Apple 芯片，macOS 12 及以上） | \`${names.macDmg}\` | 首次安装：打开后把 Dafeiyu 拖进「应用程序」。没有 Apple 开发者签名，第一次打开会被拦下（可能说「已损坏」，并没有坏）：打开「终端」运行 \`xattr -dr com.apple.quarantine /Applications/Dafeiyu.app\`，再双击打开。只需一次，磁盘映像里的「打不开请看这里.txt」有详细步骤 |`,
      `| Mac 应用内升级 | \`${names.macUpdate}\` | 已安装旧版时：设置 → 关于与更新 → 检查更新（自动下载并替换），或手动上传这个更新包 |`,
    ],
    android: [`| 安卓 11 及以上 | \`${names.android}\` | 直接安装；旧版可直接覆盖升级，数据保留 |`],
  }
  const platform = (key) => {
    const { label } = PLATFORMS[key]
    return missing.includes(key)
      ? [`| ${label} | 还没有 | ${label} 版通过测试后会单独补进这个版本，在那之前请继续用上一版 |`]
      : rows[key]
  }
  const table = [
    '| 平台 | 文件 | 说明 |',
    '| --- | --- | --- |',
    ...platform('windows'),
    ...platform('mac'),
    `| 电脑端界面小更新包 | \`${names.desktopWebUpdate}\` | Windows / Mac 通用，约 6MB。电脑端程序没变的版本，检查更新时会自动只下载这个；也可以手动上传。程序变了的版本请用上面的完整更新包 |`,
    ...platform('android'),
    webUrl
      ? `| iOS / iPadOS | [${webUrl}](${webUrl}) | 用 Safari 打开 → 分享 → 添加到主屏幕 |`
      : `| iOS / iPadOS | \`${names.web}\` | 部署到自己的网站后，用 Safari 打开 → 分享 → 添加到主屏幕 |`,
    `| 网页版离线包 | \`${names.web}\` | 自行部署用的静态文件 |`,
    `| 源码快照 | \`${names.source}\` | 本版本完整源码 |`,
  ]
  return `## 大肥鱼 v${version}

${changesOf(version) || '本版本的改进与修复。'}

## 下载

${table.join('\n')}

- 安卓 versionCode：${versionCode(version)}，所有版本使用同一签名证书，可直接覆盖升级。
- 校验文件：\`${names.checksums}\`（SHA-256）。
- 使用前请在设置中填写自己的 DeepSeek API Key（https://platform.deepseek.com/api_keys）。
`
}
