import type { CapacitorConfig } from '@capacitor/cli'

/** 安卓壳配置：加载 dist/ 中的 Web 产物（与 iOS Web App、Windows 版同一套代码） */
const config: CapacitorConfig = {
  appId: 'com.dafeiyu.app',
  appName: '大肥鱼',
  webDir: 'dist',
  android: {
    // 用户可在 WebView 中长按选择、复制文本
    allowMixedContent: false,
    captureInput: false,
    // 只有 CI 里的「下一版本测试包」打开 WebView 调试，供模拟器测试操作界面；正式包始终关闭
    webContentsDebuggingEnabled: process.env.DFY_WEBVIEW_DEBUG === '1',
  },
  server: {
    androidScheme: 'https',
  },
}

export default config
