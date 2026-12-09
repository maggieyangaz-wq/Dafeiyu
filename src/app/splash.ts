import { Capacitor, registerPlugin } from '@capacitor/core'

/** 安卓 App 的原生开屏层（android/app/src/main/java/com/dafeiyu/app/SplashPlugin.java） */
const NativeSplash = registerPlugin<{ hide: () => Promise<void> }>('DafeiyuSplash')

declare global {
  interface Window {
    /** index.html 里的开屏动画；hide() 满最短显示时长后淡出，hide(true) 立即淡出 */
    __dafeiyuSplash?: { hide: (immediate?: boolean) => void }
  }
}

let hidden = false

/**
 * 应用界面就绪后收起开屏动画（index.html 的 #dfy-splash，至少显示 3 秒，点一下可提前跳过）。
 * 安卓 App 的原生开屏层通常在网页开屏层画出来时就已收起；这里再通知一次，以防网页开屏层没能显示。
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
  if (window.__dafeiyuSplash) {
    window.__dafeiyuSplash.hide()
    return
  }
  document.getElementById('dfy-splash')?.remove()
  document.documentElement.classList.remove('dfy-splash')
}
