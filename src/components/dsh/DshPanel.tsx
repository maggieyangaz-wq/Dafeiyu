import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type { DshState, DshStatus } from '../../platform/desktopApi.js'
import { getDesktopApi } from '../../platform/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { MobileHeader } from '../session/MobileHeader.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { DshEngineSection } from './DshEngine.js'
import styles from './DshPanel.module.css'

const STATE_LABELS: Record<DshState, TranslationKey> = {
  'not-installed': 'dshStateNotInstalled',
  installing: 'dshStateInstalling',
  moving: 'dshStateMoving',
  installed: 'dshStateInstalled',
  starting: 'dshStateStarting',
  running: 'dshStateRunning',
  stopped: 'dshStateStopped',
  error: 'dshStateError',
}

const MIRRORS = {
  official: { registry: 'https://registry.npmjs.org', nodeMirror: 'https://nodejs.org/dist' },
  china: {
    registry: 'https://registry.npmmirror.com',
    nodeMirror: 'https://npmmirror.com/mirrors/node',
  },
} as const

type MirrorKey = keyof typeof MIRRORS

const MIRROR_KEY = 'dafeiyu:dsh-mirror'
const WORKSPACE_KEY = 'dafeiyu:dsh-workspace'

/** Windows 版：按需安装并运行官方 DeepSeek Harness（dsh web），在独立窗口中打开其工作台 */
export const DshPanel = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const desktop = getDesktopApi()
  const apiKey = useSettings((state) => state.apiKey)
  const [status, setStatus] = useState<DshStatus | null>(null)
  const [logs, setLogs] = useState<string[]>([])
  const [progress, setProgress] = useState('')
  const [busy, setBusy] = useState(false)
  const [mirror, setMirror] = useState<MirrorKey>(() =>
    localStorage.getItem(MIRROR_KEY) === 'china' ? 'china' : 'official'
  )
  const [workspace, setWorkspace] = useState(() => localStorage.getItem(WORKSPACE_KEY) ?? '')
  const logRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    if (!desktop) {
      return
    }
    void desktop.dsh.status().then(setStatus)
    return desktop.dsh.onEvent((event) => {
      if (event.type === 'status') {
        setStatus(event.status)
      } else if (event.type === 'log') {
        setLogs((current) => [...current.slice(-400), event.line])
      } else {
        const stage = event.stage === 'dsh-move' ? t('dshMoveProgress') : event.stage
        setProgress(event.percent === undefined ? stage : `${stage} ${event.percent}%`)
      }
    })
  }, [desktop, t])

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [logs])

  if (!desktop) {
    return (
      <div className={styles.view}>
        {isMobile ? <MobileHeader /> : null}
        <div className={styles.card}>{t('dshOnlyWindows')}</div>
      </div>
    )
  }

  const run = async (action: () => Promise<DshStatus | undefined>) => {
    setBusy(true)
    try {
      const next = await action()
      if (next) {
        setStatus(next)
      }
    } catch (error) {
      setLogs((current) => [...current, `✗ ${error instanceof Error ? error.message : String(error)}`])
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  const state = status?.state ?? 'not-installed'
  const installed = state !== 'not-installed' && state !== 'installing' && state !== 'moving'
  const running = state === 'running'
  /** 正在使用电脑上已有的 DSH：不能在这里安装、重新安装或卸载 */
  const usingExisting = Boolean(status?.existing)
  const working = busy || state === 'installing' || state === 'moving' || state === 'starting'

  return (
    <div className={styles.view}>
      {isMobile ? <MobileHeader /> : null}
      <div className={styles.scroll}>
        <div className={styles.card}>
          <h2>{t('dshTitle')}</h2>
          <p className={styles.desc}>{t('dshDesc')}</p>
          <p className={styles.safety}>{t('dshSafety')}</p>
          <div className={styles.row}>
            <span className={styles.label}>{t('aboutVersion')}</span>
            <span>
              <span className={styles[`state_${state.replace('-', '_')}`] ?? ''}>● </span>
              {t(STATE_LABELS[state])}
              {status?.dshVersion
                ? ` · ${t('dshVersion', { dsh: status.dshVersion, node: status.nodeVersion ?? '?' })}`
                : ''}
            </span>
          </div>
          {status?.error ? <div className={styles.error}>{status.error}</div> : null}
          {!apiKey ? (
            <div className={styles.warn}>
              {t('dshNeedsApiKey')}{' '}
              <Button size="s" variant="outlined" onClick={() => openSettings('data')}>
                {t('agentOpenSettings')}
              </Button>
            </div>
          ) : null}
          <DshEngineSection
            desktop={desktop}
            status={status}
            disabled={working || running}
            onStatus={setStatus}
          />
          {usingExisting ? null : (
            <div className={styles.row}>
              <span className={styles.label}>{t('dshMirror')}</span>
              <Select
                value={mirror}
                disabled={busy || running}
                options={[
                  { value: 'official', label: t('dshMirrorOfficial') },
                  { value: 'china', label: t('dshMirrorChina') },
                ]}
                onChange={(value) => {
                  setMirror(value)
                  localStorage.setItem(MIRROR_KEY, value)
                }}
              />
            </div>
          )}
          <div className={styles.row}>
            <span className={styles.label}>{t('dshWorkspace')}</span>
            <span className={styles.path}>{workspace || t('dshWorkspaceNone')}</span>
            <Button
              size="s"
              variant="outlined"
              disabled={busy || running}
              onClick={() => {
                void desktop.workspace.pick().then((path) => {
                  if (path) {
                    setWorkspace(path)
                    localStorage.setItem(WORKSPACE_KEY, path)
                  }
                })
              }}
            >
              {t('agentWorkspacePick')}
            </Button>
          </div>
          <div className={styles.actions}>
            {!installed ? (
              usingExisting ? null : (
                <Button disabled={working} onClick={() => run(() => desktop.dsh.install(MIRRORS[mirror]))}>
                  {t('dshInstall')}
                </Button>
              )
            ) : running ? (
              <>
                <Button onClick={() => run(async () => { await desktop.dsh.openWindow(); return undefined })}>{t('dshOpen')}</Button>
                <Button variant="outlined" onClick={() => run(async () => { await desktop.dsh.openInBrowser(); return undefined })}>
                  {t('dshOpenBrowser')}
                </Button>
                <Button variant="outlined" disabled={busy} onClick={() => run(() => desktop.dsh.stop())}>
                  {t('dshStop')}
                </Button>
              </>
            ) : (
              <>
                <Button
                  disabled={busy || !apiKey || state === 'starting'}
                  onClick={() =>
                    run(async () => {
                      const next = await desktop.dsh.start({ apiKey: apiKey ?? '', workspace: workspace || undefined })
                      if (next.state === 'running') {
                        await desktop.dsh.openWindow()
                      }
                      return next
                    })
                  }
                >
                  {t('dshStart')}
                </Button>
                {usingExisting ? null : (
                  <>
                    <Button variant="outlined" disabled={busy} onClick={() => run(() => desktop.dsh.install(MIRRORS[mirror]))}>
                      {t('dshReinstall')}
                    </Button>
                    <Button variant="dangerOutlined" disabled={busy} onClick={() => run(() => desktop.dsh.uninstall())}>
                      {t('dshUninstall')}
                    </Button>
                  </>
                )}
              </>
            )}
          </div>
          {state === 'installing' || state === 'starting' || state === 'moving' ? (
            <div className={styles.waiting} role="status">
              <img src="artwork/waiting.webp" alt="" draggable={false} />
              <span>{progress || t(STATE_LABELS[state])}</span>
            </div>
          ) : progress ? (
            <div className={styles.progress}>{progress}</div>
          ) : null}
          {logs.length > 0 ? (
            <>
              <div className={styles.label}>{t('dshLogs')}</div>
              <pre ref={logRef} className={styles.logs}>
                {logs.join('\n')}
              </pre>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
