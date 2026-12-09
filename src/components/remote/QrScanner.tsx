import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { loadJsQr } from './qrScan.js'
import styles from './Remote.module.css'

export type ScannerFailure = 'denied' | 'unavailable'

/** 能不能在页面里直接打开摄像头（需要 HTTPS 或本机地址） */
export const canScanLive = () =>
  typeof window !== 'undefined' &&
  window.isSecureContext &&
  typeof navigator.mediaDevices?.getUserMedia === 'function'

/** 每隔多久识别一次画面 */
const SCAN_INTERVAL = 120
/** 识别前把画面缩到最长边这么多像素：够清楚，也够快 */
const SCAN_SIZE = 720

/**
 * 内置扫码：在页面里打开后置摄像头实时取景，用 jsQR 识别二维码。
 * onCode 返回 true 表示收下了这个结果，停止识别；返回 false 继续扫（例如不是大肥鱼的二维码）。
 * 组件卸载时关掉摄像头。
 */
export const QrScanner = ({
  onCode,
  onFailure,
}: {
  onCode: (text: string) => boolean
  onFailure: (reason: ScannerFailure) => void
}) => {
  const t = useTranslate()
  const video = useRef<HTMLVideoElement>(null)
  const [ready, setReady] = useState(false)
  // 回调放进 ref：父组件每次渲染传进新函数时不重新打开摄像头
  const handlers = useRef({ onCode, onFailure })
  handlers.current = { onCode, onFailure }

  useEffect(() => {
    let stopped = false
    let stream: MediaStream | null = null
    let timer = 0
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { willReadFrequently: true })
    let last = ''

    const start = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        })
      } catch (error) {
        if (!stopped) {
          const name = error instanceof DOMException ? error.name : ''
          handlers.current.onFailure(
            name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable'
          )
        }
        return
      }
      const element = video.current
      if (stopped || !element || !context) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      element.srcObject = stream
      await element.play().catch(() => {})
      const jsQR = await loadJsQr()
      const tick = () => {
        if (stopped) {
          return
        }
        if (element.readyState >= 2 && element.videoWidth) {
          setReady(true)
          const scale = Math.min(1, SCAN_SIZE / Math.max(element.videoWidth, element.videoHeight))
          const width = Math.round(element.videoWidth * scale)
          const height = Math.round(element.videoHeight * scale)
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width
            canvas.height = height
          }
          context.drawImage(element, 0, 0, width, height)
          const found = jsQR(context.getImageData(0, 0, width, height).data, width, height, {
            inversionAttempts: 'attemptBoth',
          })
          // 同一个不认识的二维码一直对着时只提示一次
          if (found?.data && found.data !== last) {
            last = found.data
            if (handlers.current.onCode(found.data)) {
              return
            }
          }
        }
        timer = window.setTimeout(tick, SCAN_INTERVAL)
      }
      tick()
    }
    void start()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      stream?.getTracks().forEach((track) => track.stop())
    }
  }, [])

  return (
    <div className={styles.scanner} data-testid="remote-scanner">
      <video ref={video} className={styles.scannerVideo} playsInline muted autoPlay />
      <div className={styles.scannerFrame} aria-hidden />
      {ready ? null : <span className={styles.scannerStarting}>{t('remoteScanStarting')}</span>}
    </div>
  )
}
