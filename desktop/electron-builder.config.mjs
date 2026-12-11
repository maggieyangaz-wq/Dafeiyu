// electron-builder 配置：版本号来自仓库根目录 package.json（scripts/lib/version.mjs 的统一规则）
import { fileURLToPath } from 'node:url'
import { artifactNames, readVersion } from '../scripts/lib/version.mjs'

const version = readVersion()

/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'com.dafeiyu.app',
  productName: 'Dafeiyu',
  copyright: 'Copyright © 2026 Dafeiyu',
  // 默认安装目录 %LOCALAPPDATA%\Programs\dafeiyu（安装时可更改）；应用内 app.getVersion() 使用统一版本号
  extraMetadata: { name: 'dafeiyu', version },
  // DFY_BUILDER_OUTPUT：CI 生成“下一版本”升级测试包时输出到单独目录
  directories: { output: process.env.DFY_BUILDER_OUTPUT || 'release', buildResources: 'resources' },
  files: ['dist/**/*', 'package.json'],
  asar: true,
  compression: 'normal',
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    // 多尺寸图标（16–256px，小尺寸是脸部特写），由 scripts/render-icons.mjs 生成；安装包也使用它
    icon: 'resources/icon.ico',
    artifactName: artifactNames(version).windowsSetup,
    executableName: 'Dafeiyu',
    legalTrademarks: '大肥鱼',
    signAndEditExecutable: true,
  },
  // 安装向导：可选择安装位置（只为当前用户安装，不需要管理员权限）；细节见 resources/installer.nsh。
  // 静默安装 /S 与应用内升级（/S --updated --force-run）会沿用已安装的位置。
  nsis: {
    oneClick: false,
    perMachine: false,
    allowElevation: false,
    allowToChangeInstallationDirectory: true,
    include: 'resources/installer.nsh',
    installerLanguages: ['zh_CN', 'en_US'],
    language: '2052',
    deleteAppDataOnUninstall: false,
    shortcutName: '大肥鱼',
    uninstallDisplayName: '大肥鱼 ${version}',
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    runAfterFinish: true,
  },
  // Mac（Apple 芯片）：.dmg 磁盘映像，打开后把大肥鱼拖进「应用程序」。
  // 没有 Apple 开发者账号，用免费的本机签名（ad-hoc，identity '-'）：Apple 芯片要求程序都有签名。
  // 浏览器下载的 App 带隔离属性，第一次打开会被拦（新系统常说「已损坏」，只能移到废纸篓）：
  // 在终端运行 xattr -dr com.apple.quarantine /Applications/Dafeiyu.app 放行一次，
  // 磁盘映像里的「打不开请看这里.txt」写了步骤。不做公证，不开启强化运行时。
  // 应用内升级用的 App.zip 由 CI 用 ditto 压缩 release/mac-arm64/Dafeiyu.app 得到（见 build.yml）。
  mac: {
    target: [{ target: 'dmg', arch: ['arm64'] }],
    icon: 'resources/icon.icns',
    artifactName: artifactNames(version).macDmg,
    category: 'public.app-category.productivity',
    identity: '-',
    hardenedRuntime: false,
    gatekeeperAssess: false,
    notarize: false,
    minimumSystemVersion: '12.0',
    darkModeSupport: true,
    extendInfo: {
      // 显示用的中文名（应用包仍叫 Dafeiyu.app，数据文件夹仍是 Dafeiyu）。
      // 不能改 CFBundleName：Electron 按它找「<名字> Helper.app」，改了就打不开
      CFBundleDisplayName: '大肥鱼',
      NSHumanReadableCopyright: 'Copyright © 2026 Dafeiyu',
    },
  },
  dmg: {
    title: '大肥鱼 ${version}',
    writeUpdateInfo: false,
    contents: [
      { x: 140, y: 170, type: 'file' },
      { x: 400, y: 170, type: 'link', path: '/Applications' },
      // 第一次打开被拦时的说明（dmg-builder 要求绝对路径，且在 desktop/ 里）
      {
        x: 270,
        y: 330,
        type: 'file',
        path: fileURLToPath(new URL('./resources/mac/打不开请看这里.txt', import.meta.url)),
      },
    ],
    window: { width: 540, height: 440 },
  },
  linux: {
    target: ['dir'],
    icon: 'resources/icon.png',
    executableName: 'dafeiyu',
    category: 'Utility',
  },
  publish: null,
}
