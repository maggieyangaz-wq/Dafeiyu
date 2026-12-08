// electron-builder 配置：版本号来自仓库根目录 package.json（scripts/lib/version.mjs 的统一规则）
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
  linux: {
    target: ['dir'],
    icon: 'resources/icon.png',
    executableName: 'dafeiyu',
    category: 'Utility',
  },
  publish: null,
}
