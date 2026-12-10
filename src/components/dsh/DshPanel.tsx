import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type { DesktopApi, DshState, DshStatus } from '../../platform/desktopApi.js'
import { getDesktopApi } from '../../platform/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import {
  IconMenuOutline20,
  IconRefreshOutline16,
  IconOpenExternalOutline16,
  IconSettingsOutline16,
} from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { MobileHeader } from '../session/MobileHeader.js'
import { RemoteDshPanel } from '../remote/RemoteDshPanel.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { DshEngineSection } from './DshEngine.js'
import { DshWorkbench } from './DshWorkbench.js'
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
export const DSH_WORKSPACE_KEY = 'dafeiyu:dsh-workspace'
/** 这次打开大肥鱼已经自动启动过 DSH（页面刷新不再重复启动；关掉大肥鱼后清除） */
const AUTO_STARTED_KEY = 'dafeiyu:dsh-auto-started'

/** 能直接启动的状态：引擎在、没有在运行、没有在安装或搬移 */
export const canStartDsh = (state: DshState | undefined) =>
  state === 'installed' || state === 'stopped' || state === 'error'

/**
 * 设置里打开了「打开大肥鱼时自动启动 DSH」：每次打开大肥鱼只自动启动一次，
 * 用 DSH 页面选的工作文件夹和设置里的 API Key；引擎没装好、没有 API Key 时什么都不做。
 * 启动失败的原因写进 DSH 页面的日志。
 */
const autoStartDsh = async (desktop: DesktopApi, log: (line: string) => void) => {
  const { dshAutoStart, apiKey } = useSettings.getState()
  if (!dshAutoStart || !apiKey) {
    return
  }
  try {
    if (sessionStorage.getItem(AUTO_STARTED_KEY)) {
      return
    }
    sessionStorage.setItem(AUTO_STARTED_KEY, '1')
  } catch {
    // sessionStorage 不可用时照常启动（主进程不会重复启动正在运行的 DSH）
  }
  try {
    const status = await desktop.dsh.status()
    if (!canStartDsh(status.state)) {
      return
    }
    await desktop.dsh.start({
      apiKey,
      workspace: localStorage.getItem(DSH_WORKSPACE_KEY) || undefined,
    })
  } catch (error) {
    log(`✗ ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * DSH 引擎页面。
 * Windows 版：按需安装并运行官方 DeepSeek Harness（dsh web）；运行时页面就是内嵌的 DSH 工作台，
 * 顶栏可以刷新、在浏览器中打开、查看引擎与日志、停止。这个页面在 Windows 上一直挂着（hidden 时看不见），
 * 切到对话、智能体再回来，工作台不会重新加载。
 * 手机和网页版：通过远程操控使用电脑上的 DSH。
 */
export const DshPanel = ({ hidden = false }: { hidden?: boolean }) => {
  const desktop = getDesktopApi()
  return desktop ? (
    <DesktopDshPanel desktop={desktop} hidden={hidden} />
  ) : hidden ? null : (
    <RemoteDshPanel />
  )
}

const DesktopDshPanel = ({ desktop, hidden }: { desktop: DesktopApi; hidden: boolean }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const apiKey = useSettings((state) => state.apiKey)
  const [status, setStatus] = useState<DshStatus | null>(null)
  const [logs, setLogs] = useState<string[]>([])
  const [progress, setProgress] = useState('')
  const [busy, setBusy] = useState(false)
  const [mirror, setMirror] = useState<MirrorKey>(() =>
    localStorage.getItem(MIRROR_KEY) === 'china' ? 'china' : 'official'
  )
  const [workspace, setWorkspace] = useState(() => localStorage.getItem(DSH_WORKSPACE_KEY) ?? '')
  /** 运行中时改看「引擎与日志」（工作台留在后面，不重新加载） */
  const [showDetails, setShowDetails] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const logRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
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
    void autoStartDsh(desktop, (line) => setLogs((current) => [...current, line]))
  }, [desktop])

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [logs, showDetails])

  const run = async (action: () => Promise<DshStatus | undefined>) => {
    setBusy(true)
    try {
      const next = await action()
      if (next) {
        setStatus(next)
      }
    } catch (error) {
      setLogs((current) => [
        ...current,
        `✗ ${error instanceof Error ? error.message : String(error)}`,
      ])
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
  const workbenchUrl = running ? status?.url : undefined
  const showWorkbench = Boolean(workbenchUrl) && !showDetails
  // 顶栏显示工作文件夹的名字；在 DSH 默认工作区里时显示「默认工作区」
  const workspaceName =
    status?.workspace && status.workspace === status.defaultWorkspace
      ? t('dshWorkspaceDefaultName')
      : status?.workspace?.split(/[\\/]/).filter(Boolean).at(-1)

  const menuButton = isMobile ? (
    <IconButton
      size="xl"
      tone="primary"
      icon={<IconMenuOutline20 />}
      aria-label={t('expandSiderbarButton')}
      onClick={openMobileSider}
    />
  ) : null

  return (
    <div
      className={clsx(styles.view, hidden && styles.hiddenView)}
      aria-hidden={hidden || undefined}
      data-testid="dsh-panel"
    >
      {workbenchUrl ? (
        // 运行中：顶栏 + 内嵌工作台；看「引擎与日志」时工作台藏在后面，不重新加载
        <div
          className={clsx(styles.workbench, !showWorkbench && styles.hiddenView)}
          data-testid="dsh-workbench"
        >
          <div className={styles.bar}>
            {menuButton}
            <div className={styles.barTitle} title={status?.workspace}>
              <span className={styles.state_running}>● </span>
              {t('dshStateRunning')}
              {status?.dshVersion ? ` · dsh ${status.dshVersion}` : ''}
              {workspaceName ? ` · ${workspaceName}` : ''}
            </div>
            <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('remoteReload')}
              data-testid="dsh-reload"
              onClick={() => setReloadToken((value) => value + 1)}
            />
            <IconButton
              icon={<IconOpenExternalOutline16 />}
              tooltip={t('dshOpenBrowser')}
              onClick={() => void desktop.dsh.openInBrowser()}
            />
            <IconButton
              icon={<IconSettingsOutline16 />}
              tooltip={t('dshDetails')}
              data-testid="dsh-details"
              onClick={() => setShowDetails(true)}
            />
            <Button
              size="s"
              variant="dangerOutlined"
              data-testid="dsh-stop"
              onClick={() => setConfirmStop(true)}
            >
              {t('dshStop')}
            </Button>
          </div>
          <DshWorkbench url={workbenchUrl} reloadToken={reloadToken} />
        </div>
      ) : null}
      {/* 切到别的模式时只留着运行中的工作台；引擎卡片（会查找电脑上的 DSH）等回到这个页面再显示 */}
      {showWorkbench || hidden ? null : (
        <>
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
                <span className={styles.path} data-testid="dsh-workspace">
                  {workspace || status?.defaultWorkspace || t('dshWorkspaceNone')}
                  {!workspace && status?.defaultWorkspace ? (
                    <span className={styles.tag}>{t('dshWorkspaceDefault')}</span>
                  ) : null}
                </span>
                {workspace && status?.defaultWorkspace ? (
                  <Button
                    size="s"
                    variant="outlined"
                    disabled={busy || running}
                    data-testid="dsh-workspace-default"
                    onClick={() => {
                      setWorkspace('')
                      localStorage.removeItem(DSH_WORKSPACE_KEY)
                    }}
                  >
                    {t('dshWorkspaceUseDefault')}
                  </Button>
                ) : null}
                <Button
                  size="s"
                  variant="outlined"
                  disabled={busy || running}
                  onClick={() => {
                    void desktop.workspace.pick().then((path) => {
                      if (path) {
                        setWorkspace(path)
                        localStorage.setItem(DSH_WORKSPACE_KEY, path)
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
                    <Button
                      disabled={working}
                      onClick={() => run(() => desktop.dsh.install(MIRRORS[mirror]))}
                    >
                      {t('dshInstall')}
                    </Button>
                  )
                ) : running ? (
                  <>
                    <Button data-testid="dsh-back" onClick={() => setShowDetails(false)}>
                      {t('dshBackToWorkbench')}
                    </Button>
                    <Button
                      variant="outlined"
                      onClick={() =>
                        run(async () => {
                          await desktop.dsh.openInBrowser()
                          return undefined
                        })
                      }
                    >
                      {t('dshOpenBrowser')}
                    </Button>
                    <Button
                      variant="dangerOutlined"
                      disabled={busy}
                      onClick={() => setConfirmStop(true)}
                    >
                      {t('dshStop')}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      disabled={busy || !apiKey || state === 'starting'}
                      data-testid="dsh-start"
                      onClick={() =>
                        run(async () => {
                          // 启动好后页面直接换成内嵌的工作台
                          setShowDetails(false)
                          return desktop.dsh.start({
                            apiKey: apiKey ?? '',
                            workspace: workspace || undefined,
                          })
                        })
                      }
                    >
                      {t('dshStart')}
                    </Button>
                    {usingExisting ? null : (
                      <>
                        <Button
                          variant="outlined"
                          disabled={busy}
                          onClick={() => run(() => desktop.dsh.install(MIRRORS[mirror]))}
                        >
                          {t('dshReinstall')}
                        </Button>
                        <Button
                          variant="dangerOutlined"
                          disabled={busy}
                          onClick={() => run(() => desktop.dsh.uninstall())}
                        >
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
        </>
      )}
      {confirmStop ? (
        <Modal
          title={t('dshStopTitle')}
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
                data-testid="dsh-stop-confirm"
                onClick={() =>
                  void run(async () => {
                    setConfirmStop(false)
                    setShowDetails(false)
                    return desktop.dsh.stop()
                  })
                }
              >
                {t('dshStop')}
              </Button>
            </>
          }
        >
          {t('dshStopConfirm')}
        </Modal>
      ) : null}
    </div>
  )
}
