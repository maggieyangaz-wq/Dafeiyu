import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import styles from './DshPanel.module.css'

/** Electron 的 <webview> 元素上用到的方法和事件 */
type WebviewElement = HTMLElement & {
  reload(): void
}

type FailLoadEvent = Event & { errorCode: number; errorDescription: string; isMainFrame: boolean }

/** 页面被重新导航打断（例如 303 登录跳转）时的错误码，不算打开失败 */
const ERR_ABORTED = -3

/**
 * Windows 版：把正在运行的 DSH 工作台（dsh web）内嵌在页面里。
 * 用 Electron 的 <webview>：它是独立的顶层页面，DSH 的登录 Cookie（SameSite=Strict）和同源检查都照常工作；
 * 主进程只允许它打开正在运行的 DSH 地址，并固定使用 DSH 的会话（persist:dsh）。
 * reloadToken 变化时刷新工作台。
 */
export const DshWorkbench = ({ url, reloadToken }: { url: string; reloadToken: number }) => {
  const t = useTranslate()
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<WebviewElement | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) {
      return
    }
    setLoaded(false)
    setFailed(null)
    // 用 DOM 创建：partition 必须在 src 之前设好，React 也不认识 webview 的属性
    const view = document.createElement('webview') as WebviewElement
    view.className = styles.webview
    view.setAttribute('partition', 'persist:dsh')
    view.setAttribute('src', url)
    view.setAttribute('title', 'DSH')
    view.setAttribute('data-testid', 'dsh-webview')
    view.addEventListener('dom-ready', () => setLoaded(true))
    view.addEventListener('did-start-loading', () => setFailed(null))
    view.addEventListener('did-fail-load', (event) => {
      const { errorCode, errorDescription, isMainFrame } = event as FailLoadEvent
      if (isMainFrame && errorCode !== ERR_ABORTED) {
        setFailed(`${errorDescription || 'error'} (${errorCode})`)
      }
    })
    host.appendChild(view)
    viewRef.current = view
    return () => {
      viewRef.current = null
      view.remove()
    }
  }, [url])

  const firstReload = useRef(reloadToken)
  useEffect(() => {
    if (reloadToken !== firstReload.current) {
      setFailed(null)
      viewRef.current?.reload()
    }
  }, [reloadToken])

  return (
    <div ref={hostRef} className={styles.webviewHost}>
      {failed ? (
        <div className={styles.webviewCover} role="alert">
          <span>{t('dshWorkbenchFailed', { error: failed })}</span>
          <Button
            size="s"
            variant="outlined"
            onClick={() => {
              setFailed(null)
              viewRef.current?.reload()
            }}
          >
            {t('retry')}
          </Button>
        </div>
      ) : !loaded ? (
        <div className={styles.webviewCover} role="status">
          <img src="artwork/waiting.webp" alt="" draggable={false} />
          <span>{t('dshWorkbenchLoading')}</span>
        </div>
      ) : null}
    </div>
  )
}
