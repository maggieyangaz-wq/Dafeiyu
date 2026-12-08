import { create } from 'zustand'
import { getPlatform } from '../platform/index.js'

/** 新版本已下载、等待刷新生效 */
export const usePwaUpdate = create(() => ({
  supported: false,
  updateReady: false,
  checking: false,
}))

let registration: ServiceWorkerRegistration | null = null

const watchInstalling = (worker: ServiceWorker | null) => {
  worker?.addEventListener('statechange', () => {
    if (worker.state === 'installed' && navigator.serviceWorker.controller) {
      usePwaUpdate.setState({ updateReady: true })
    }
  })
}

/** 仅在 HTTPS 网页（含 iOS 主屏幕 Web App）注册；桌面端与安卓壳使用安装包内的资源 */
export const registerServiceWorker = () => {
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    location.protocol !== 'https:' ||
    getPlatform() === 'windows' ||
    getPlatform() === 'android'
  ) {
    return
  }
  usePwaUpdate.setState({ supported: true })
  let reloading = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!reloading) {
      reloading = true
      location.reload()
    }
  })
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        registration = reg
        if (reg.waiting && navigator.serviceWorker.controller) {
          usePwaUpdate.setState({ updateReady: true })
        }
        reg.addEventListener('updatefound', () => watchInstalling(reg.installing))
        // 回到前台时检查新版本（iOS 主屏幕 Web App 长时间驻留后台）
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            void reg.update().catch(() => undefined)
          }
        })
      })
      .catch(() => undefined)
  })
}

export const checkPwaUpdate = async () => {
  if (!registration) {
    return false
  }
  usePwaUpdate.setState({ checking: true })
  try {
    await registration.update()
    if (registration.installing) {
      await new Promise<void>((resolve) => {
        const worker = registration?.installing
        if (!worker) {
          resolve()
          return
        }
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' || worker.state === 'redundant') {
            resolve()
          }
        })
      })
    }
    const ready = Boolean(registration.waiting)
    usePwaUpdate.setState({ updateReady: ready })
    return ready
  } catch {
    return false
  } finally {
    usePwaUpdate.setState({ checking: false })
  }
}

/** 激活等待中的新版本并刷新页面 */
export const applyPwaUpdate = () => {
  const waiting = registration?.waiting
  if (waiting) {
    waiting.postMessage('SKIP_WAITING')
  } else {
    location.reload()
  }
}
