import { Capacitor } from '@capacitor/core'
import type { DesktopApi } from './desktopApi.js'

/** 运行平台：Windows 桌面端、Mac 桌面端、安卓 App、iOS（Safari / 主屏幕 Web App）、其他浏览器 */
export type PlatformKind = 'windows' | 'mac' | 'android' | 'ios' | 'web'

export const APP_VERSION = __APP_VERSION__
export const APP_VERSION_CODE = __APP_VERSION_CODE__
export const GIT_SHA = __GIT_SHA__
export const BUILD_TIME = __BUILD_TIME__
export const GITHUB_REPO = __GITHUB_REPO__
export const RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`

export const getDesktopApi = (): DesktopApi | undefined =>
  typeof window === 'undefined' ? undefined : window.dafeiyuDesktop

const isIos = () => {
  if (typeof navigator === 'undefined') {
    return false
  }
  const ua = navigator.userAgent
  // iPadOS 13+ 默认使用桌面版 UA，通过触控点区分
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
}

export const getPlatform = (): PlatformKind => {
  const desktop = getDesktopApi()
  if (desktop) {
    return desktop.platform === 'darwin' ? 'mac' : 'windows'
  }
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    return 'android'
  }
  return isIos() ? 'ios' : 'web'
}

/** 已添加到主屏幕、以独立窗口运行的 Web App */
export const isStandaloneWebApp = () =>
  typeof window !== 'undefined' &&
  ((navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true)

/** 桌面端（Windows / Mac，Electron）：本机 DSH、数据存放位置、托盘、上传更新包等 */
export const isDesktop = () => getDesktopApi() !== undefined

export const isNativeShell = () => isDesktop() || getPlatform() === 'android'

/** Mac 版大肥鱼（Electron 跑在 macOS 上） */
export const isMacDesktop = () => getDesktopApi()?.platform === 'darwin'

/** 写入模型「系统信息」里的平台名 */
export const platformLabel = (): string => {
  switch (getPlatform()) {
    case 'windows':
      return 'Windows'
    case 'mac':
      return 'macOS'
    case 'android':
      return 'Android'
    case 'ios':
      return 'iOS'
    default:
      return 'Web'
  }
}

/** 在系统浏览器中打开链接（桌面端、安卓壳内不在应用里跳转） */
export const openExternal = (url: string) => {
  const desktop = getDesktopApi()
  if (desktop) {
    void desktop.openExternal(url)
    return
  }
  if (getPlatform() === 'android') {
    // Capacitor 会把非本应用域名的顶层跳转交给系统浏览器处理
    window.location.href = url
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}
