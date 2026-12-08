// electron-builder 配置：版本号来自仓库根目录 package.json（scripts/lib/version.mjs 的统一规则）
import { artifactNames, readVersion } from '../scripts/lib/version.mjs'

const version = readVersion()

/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'com.dafeiyu.app',
  productName: 'Dafeiyu',
  copyright: 'Copyright © 2026 Dafeiyu',
  // 安装目录 %LOCALAPPDATA%\Programs\dafeiyu；应用内 app.getVersion() 使用统一版本号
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
  nsis: {
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    deleteAppDataOnUninstall: false,
    shortcutName: '大肥鱼',
    uninstallDisplayName: '大肥鱼 ${version}',
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    runAfterFinish: true,
    language: '2052',
  },
  linux: {
    target: ['dir'],
    icon: 'resources/icon.png',
    executableName: 'dafeiyu',
    category: 'Utility',
  },
  publish: null,
}
