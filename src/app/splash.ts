import { Capacitor, registerPlugin } from '@capacitor/core'

/** 开屏插画至少显示的时长（从页面开始加载算起；安卓由原生开屏层自己计时） */
const MIN_VISIBLE_MS = 1200
const FADE_MS = 300

/** 安卓 App 的原生开屏层（android/app/src/main/java/com/dafeiyu/app/SplashPlugin.java） */
const NativeSplash = registerPlugin<{ hide: () => Promise<void> }>('DafeiyuSplash')

let hidden = false

/**
 * 应用界面就绪后收起开屏层：
 * - 安卓 App：通知原生开屏层淡出；
 * - 主屏幕网页应用（iPhone 等）：淡出 index.html 里的开屏层；
 * - 其他情况（浏览器标签页、Windows 版）没有开屏层，直接移除节点。
 */
export const hideSplash = () => {
  if (hidden) {
    return
  }
  hidden = true
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    // 等界面真正画出来再通知，避免开屏层淡出时露出空白的 WebView
    requestAnimationFrame(() =>
      requestAnimationFrame(() => void NativeSplash.hide().catch(() => undefined))
    )
  }
  const element = document.getElementById('dfy-splash')
  if (!element) {
    return
  }
  if (!document.documentElement.classList.contains('dfy-splash')) {
    element.remove()
    return
  }
  const finish = () => {
    element.remove()
    document.documentElement.classList.remove('dfy-splash')
  }
  setTimeout(
    () => {
      element.classList.add('dfy-splash-out')
      setTimeout(finish, FADE_MS + 50)
    },
    Math.max(0, MIN_VISIBLE_MS - performance.now())
  )
}
