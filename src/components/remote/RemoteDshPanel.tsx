import { useCallback, useEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type { RemoteDshState } from '../../../remote/src/protocol.js'
import {
  dismissRemoved,
  refreshRemote,
  remoteDsh,
  useRemote,
  workbenchUrl,
} from '../../services/remote.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconMenuOutline20, IconRefreshOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { REMOTE_ERRORS, remoteErrorCode } from './errors.js'
import { PairDialog } from './PairDialog.js'
import styles from './Remote.module.css'

const STATE_LABELS: Record<RemoteDshState, TranslationKey> = {
  'not-installed': 'dshStateNotInstalled',
  installing: 'dshStateInstalling',
  moving: 'dshStateMoving',
  installed: 'dshStateInstalled',
  starting: 'dshStateStarting',
  running: 'dshStateRunning',
  stopped: 'dshStateStopped',
  error: 'dshStateError',
}

/** 状态多久查一次：正在启动时查得勤一些，打开工作台后只确认电脑还在线 */
const POLL_STARTING = 2000
const POLL_IDLE = 15_000
const POLL_WORKBENCH = 60_000

const formatTime = (time: number | undefined) =>
  time ? new Date(time).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : ''

/**
 * 手机（iPhone 网页版、安卓 App）上的「DSH 引擎」：配对后查看电脑和 DSH 的状态，
 * 启动 DSH，把电脑上的 DSH 工作台嵌在页面里使用
 */
export const RemoteDshPanel = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const pairing = useRemote((state) => state.pairing)
  const status = useRemote((state) => state.status)
  const statusError = useRemote((state) => state.error)
  const removed = useRemote((state) => state.removed)
  const [pairOpen, setPairOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [frameUrl, setFrameUrl] = useState<string | null>(null)
  const [confirmStop, setConfirmStop] = useState(false)
  /** 用户点了「返回」：不自动再打开工作台 */
  const closedByUser = useRef(false)

  const running = status?.online === true && status.dsh?.state === 'running'
  const starting = status?.online === true && status.dsh?.state === 'starting'

  const openWorkbench = useCallback(async () => {
    setError(null)
    try {
      setFrameUrl(await workbenchUrl())
    } catch (failure) {
      setError(t(REMOTE_ERRORS[remoteErrorCode(failure)], { origin: location.origin }))
    }
  }, [t])

  // 查状态：进入页面时、回到前台时，以及定时
  useEffect(() => {
    if (!pairing) {
      return
    }
    void refreshRemote()
    const delay = frameUrl ? POLL_WORKBENCH : starting ? POLL_STARTING : POLL_IDLE
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshRemote()
      }
    }, delay)
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshRemote()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [pairing, frameUrl, starting])

  // DSH 在运行就直接打开工作台；电脑离线或 DSH 停了就回到状态页
  useEffect(() => {
    if (running && !frameUrl && !closedByUser.current) {
      void openWorkbench()
    } else if (!running && frameUrl && status) {
      setFrameUrl(null)
    }
  }, [running, frameUrl, status, openWorkbench])

  const act = async (task: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await task()
    } catch (failure) {
      setError(t(REMOTE_ERRORS[remoteErrorCode(failure)], { origin: location.origin }))
    } finally {
      setBusy(false)
    }
  }

  const menuButton = isMobile ? (
    <IconButton
      size="xl"
      tone="primary"
      icon={<IconMenuOutline20 />}
      aria-label={t('expandSiderbarButton')}
      onClick={openMobileSider}
    />
  ) : null

  if (pairing && frameUrl) {
    return (
      <div className={styles.view} data-testid="remote-workbench">
        <div className={styles.bar}>
          {menuButton}
          <div className={styles.barTitle}>
            <span className={`${styles.statusDot} ${styles.dotOnline}`} />
            {status?.pcName ?? pairing.pcName}
          </div>
          <IconButton
            icon={<IconRefreshOutline16 />}
            tooltip={t('remoteReload')}
            onClick={() => void openWorkbench()}
          />
          <Button size="s" variant="outlined" onClick={() => setConfirmStop(true)}>
            {t('remoteDshStop')}
          </Button>
        </div>
        <iframe
          key={frameUrl}
          className={styles.frame}
          src={frameUrl}
          title="DSH"
          allow="clipboard-read; clipboard-write"
          referrerPolicy="no-referrer"
        />
        {confirmStop ? (
          <Modal
            title={t('remoteDshStop')}
            onClose={() => setConfirmStop(false)}
            footer={
              <>
                <Button variant="outlined" size="m" onClick={() => setConfirmStop(false)}>
                  {t('cancel')}
                </Button>
                <Button
                  variant="danger"
                  size="m"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await remoteDsh('stop')
                      setConfirmStop(false)
                      setFrameUrl(null)
                    })
                  }
                >
                  {t('remoteDshStop')}
                </Button>
              </>
            }
          >
            {t('remoteDshStopConfirm')}
          </Modal>
        ) : null}
      </div>
    )
  }

  return (
    <div className={styles.view} data-testid="remote-dsh">
      {menuButton ? <div className={styles.bar}>{menuButton}</div> : null}
      <div className={styles.scroll}>
        <div className={styles.card}>
          <h2>{t('remotePhoneTitle')}</h2>
          {!pairing ? (
            <>
              <p className={styles.muted}>{t('remotePhoneDesc')}</p>
              {removed ? <p className={styles.error}>{t('remoteRemoved')}</p> : null}
              <p className={styles.steps}>{t('remotePairSteps')}</p>
              <div className={styles.actions}>
                <Button
                  data-testid="remote-pair-open"
                  onClick={() => {
                    dismissRemoved()
                    setPairOpen(true)
                  }}
                >
                  {t('remotePairWithQr')}
                </Button>
              </div>
            </>
          ) : !status ? (
            statusError ? (
              <>
                <p className={styles.error}>
                  {t(REMOTE_ERRORS[statusError], { origin: location.origin })}
                </p>
                <div className={styles.actions}>
                  <Button variant="outlined" onClick={() => void refreshRemote()}>
                    {t('retry')}
                  </Button>
                </div>
              </>
            ) : (
              <div className={styles.loading} role="status">
                <img src="artwork/waiting.webp" alt="" draggable={false} />
                <span>{t('remoteChecking')}</span>
              </div>
            )
          ) : (
            <>
              <p>
                <span
                  className={`${styles.statusDot} ${status.online ? styles.dotOnline : styles.dotError}`}
                />
                {status.pcName} · {t(status.online ? 'remotePcOnline' : 'remotePcOffline')}
              </p>
              {!status.online ? (
                <>
                  <p className={styles.muted}>{t('remotePcOfflineDesc')}</p>
                  {status.lastSeen ? (
                    <p className={styles.muted}>
                      {t('remotePcLastSeen', { time: formatTime(status.lastSeen) })}
                    </p>
                  ) : null}
                  <div className={styles.actions}>
                    <Button variant="outlined" onClick={() => void refreshRemote()}>
                      {t('retry')}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p className={styles.muted}>
                    DSH · {t(STATE_LABELS[status.dsh?.state ?? 'installed'])}
                    {status.dsh?.dshVersion ? ` · ${status.dsh.dshVersion}` : ''}
                  </p>
                  {status.dsh?.error ? <p className={styles.error}>{status.dsh.error}</p> : null}
                  {starting ? (
                    <div className={styles.waiting} role="status">
                      <img src="artwork/waiting.webp" alt="" draggable={false} />
                      <span>{t('remoteDshStarting')}</span>
                    </div>
                  ) : running ? (
                    <div className={styles.actions}>
                      <Button
                        onClick={() => {
                          closedByUser.current = false
                          void openWorkbench()
                        }}
                      >
                        {t('dshOpen')}
                      </Button>
                      <Button variant="outlined" onClick={() => setConfirmStop(true)}>
                        {t('remoteDshStop')}
                      </Button>
                    </div>
                  ) : (
                    <>
                      <p>{t('remoteDshNotRunning')}</p>
                      {status.dsh?.canStart === false ? (
                        <p className={styles.muted}>{t('remoteErrorNeverStarted')}</p>
                      ) : null}
                      <div className={styles.actions}>
                        <Button
                          disabled={busy || status.dsh?.canStart === false}
                          data-testid="remote-dsh-start"
                          onClick={() =>
                            void act(async () => {
                              closedByUser.current = false
                              await remoteDsh('start')
                            })
                          }
                        >
                          {t('remoteDshStart')}
                        </Button>
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          )}
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
          {pairing ? (
            <p className={styles.muted}>
              <button type="button" className={styles.link} onClick={() => openSettings('remote')}>
                {t('remoteSettings')}
              </button>
            </p>
          ) : null}
        </div>
      </div>
      {pairOpen ? <PairDialog onClose={() => setPairOpen(false)} /> : null}
      {confirmStop ? (
        <Modal
          title={t('remoteDshStop')}
          onClose={() => setConfirmStop(false)}
          footer={
            <>
              <Button variant="outlined" size="m" onClick={() => setConfirmStop(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                size="m"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    closedByUser.current = true
                    await remoteDsh('stop')
                    setConfirmStop(false)
                  })
                }
              >
                {t('remoteDshStop')}
              </Button>
            </>
          }
        >
          {t('remoteDshStopConfirm')}
        </Modal>
      ) : null}
    </div>
  )
}
