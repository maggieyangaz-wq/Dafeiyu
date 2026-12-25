import clsx from 'clsx'
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  APP_VERSION,
  BUILD_TIME,
  GIT_SHA,
  GITHUB_REPO,
  RELEASES_URL,
  getDesktopApi,
  getPlatform,
  isDesktop,
  isMacDesktop,
  isStandaloneWebApp,
  openExternal,
  platformLabel,
} from '../../platform/index.js'
import type {
  DesktopApi,
  OnlineRelease,
  UpdateDownloadProgress,
  UpdateInspection,
  UpdateRejectReason,
} from '../../platform/desktopApi.js'
import {
  fetchLatestRelease,
  findAsset,
  isNewerThanCurrent,
  type LatestRelease,
} from '../../platform/updates.js'
import { applyPwaUpdate, checkPwaUpdate, usePwaUpdate } from '../../pwa/register.js'
import { formatSize } from '../../services/attachments.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'
import aboutStyles from './About.module.css'

const REASONS: Record<UpdateRejectReason, TranslationKey> = {
  unreadable: 'updateReasonUnreadable',
  'bad-manifest': 'updateReasonBadManifest',
  'wrong-app': 'updateReasonWrongApp',
  'wrong-platform': 'updateReasonWrongPlatform',
  older: 'updateReasonOlder',
  same: 'updateReasonSame',
  checksum: 'updateReasonChecksum',
  download: 'updateReasonDownload',
  cancelled: 'updateReasonCancelled',
  'release-incomplete': 'updateReasonReleaseIncomplete',
  'app-location': 'updateReasonAppLocation',
  'needs-full-update': 'updateReasonNeedsFullUpdate',
  'bad-signature': 'updateReasonBadSignature',
}

/** 本平台的更新包：错误提示和“上传更新包”的说明里用 */
const updatePlatform = () =>
  isMacDesktop()
    ? { platform: 'macOS arm64', file: 'Dafeiyu-X.Y.Z-macOS-arm64-Update.zip' }
    : { platform: 'Windows x64', file: 'Dafeiyu-X.Y.Z-Windows-x64-Update.zip' }

const Cell = ({
  label,
  children,
  description,
}: {
  label: string
  children?: ReactNode
  description?: ReactNode
}) => (
  <div className={clsx(styles.cell, styles.row)}>
    <div className={styles.text}>
      <div className={styles.label}>{label}</div>
      {description ? <div className={aboutStyles.description}>{description}</div> : null}
    </div>
    {children}
  </div>
)

type CheckState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'latest' }
  | { kind: 'failed' }
  | { kind: 'newer'; release: LatestRelease }

/** 从 GitHub Releases 检查新版本（安卓；Windows 在主进程中检查并直接下载） */
const useReleaseCheck = () => {
  const [state, setState] = useState<CheckState>({ kind: 'idle' })
  const check = async () => {
    setState({ kind: 'checking' })
    try {
      const release = await fetchLatestRelease()
      setState(isNewerThanCurrent(release) ? { kind: 'newer', release } : { kind: 'latest' })
    } catch {
      setState({ kind: 'failed' })
    }
  }
  return { state, check }
}

/** 安卓：新版本的安装包；各平台各自发布，安卓的可能还没补上 */
const findApk = (release: LatestRelease) => findAsset(release, '-Android.apk')

const ReleaseStatus = ({ state }: { state: CheckState }) => {
  const t = useTranslate()
  switch (state.kind) {
    case 'checking':
      return <>{t('aboutChecking')}</>
    case 'latest':
      return <>{t('aboutUpToDate')}</>
    case 'failed':
      return <>{t('aboutCheckFailed')}</>
    case 'newer':
      return (
        <>
          {t(findApk(state.release) ? 'aboutNewVersion' : 'aboutAndroidPreparing', {
            version: state.release.version,
          })}
        </>
      )
    default:
      return null
  }
}

const AndroidUpdate = () => {
  const t = useTranslate()
  const { state, check } = useReleaseCheck()
  const apk = state.kind === 'newer' ? findApk(state.release) : undefined
  return (
    <Cell label={t('aboutCheckUpdate')} description={<ReleaseStatus state={state} />}>
      {apk ? (
        <Button size="m" onClick={() => openExternal(apk.url)}>
          {t('aboutDownloadApk')}
        </Button>
      ) : (
        <Button size="m" variant="outlined" disabled={state.kind === 'checking'} onClick={check}>
          {t('aboutCheckUpdate')}
        </Button>
      )}
    </Cell>
  )
}

type OnlineState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'latest'; version: string }
  | { kind: 'preparing'; version: string }
  | { kind: 'check-failed'; message: string }
  | { kind: 'available'; release: OnlineRelease }
  | { kind: 'downloading'; release: OnlineRelease; progress?: UpdateDownloadProgress }
  | { kind: 'download-failed'; release: OnlineRelease; reason: UpdateRejectReason; detail?: string }
  | { kind: 'ready'; release: OnlineRelease; path: string }
  | { kind: 'applying'; release: OnlineRelease }

const percentOf = ({ received, total }: UpdateDownloadProgress) =>
  total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : 0

/** Windows：检查更新 → 从 GitHub 发布页下载更新包 → 校验 → 升级并重启 */
const OnlineUpdate = ({ desktop }: { desktop: DesktopApi }) => {
  const t = useTranslate()
  const [state, setState] = useState<OnlineState>({ kind: 'idle' })

  useEffect(
    () =>
      desktop.update.onProgress((progress) =>
        setState((current) =>
          current.kind === 'downloading' && current.release.version === progress.version
            ? { ...current, progress }
            : current
        )
      ),
    [desktop]
  )

  const check = async () => {
    setState({ kind: 'checking' })
    try {
      const result = await desktop.update.check()
      setState(
        result.status === 'available'
          ? { kind: 'available', release: result.release }
          : result.status === 'latest'
            ? { kind: 'latest', version: result.latestVersion }
            : result.status === 'preparing'
              ? { kind: 'preparing', version: result.latestVersion }
              : { kind: 'check-failed', message: result.message }
      )
    } catch (error) {
      setState({
        kind: 'check-failed',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const download = async (release: OnlineRelease) => {
    setState({ kind: 'downloading', release })
    try {
      const result = await desktop.update.download()
      setState(
        result.ok
          ? { kind: 'ready', release, path: result.path }
          : { kind: 'download-failed', release, reason: result.reason, detail: result.detail }
      )
    } catch (error) {
      setState({
        kind: 'download-failed',
        release,
        reason: 'download',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const apply = (release: OnlineRelease, path: string) => {
    setState({ kind: 'applying', release })
    void desktop.update.apply(path).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error)
      setState({
        kind: 'download-failed',
        release,
        // Mac：大肥鱼不在能写入的位置，换不了新版
        reason: /\bapp-location\b/.test(detail) ? 'app-location' : 'unreadable',
        detail,
      })
    })
  }

  let description: ReactNode = t('aboutOnlineUpdateDesc')
  let action: ReactNode = (
    <Button size="m" variant="outlined" data-testid="check-update" onClick={check}>
      {t('aboutCheckUpdate')}
    </Button>
  )
  switch (state.kind) {
    case 'checking':
      description = t('aboutChecking')
      action = (
        <Button size="m" variant="outlined" disabled>
          {t('aboutCheckUpdate')}
        </Button>
      )
      break
    case 'latest':
      description = t('aboutUpToDate')
      break
    case 'preparing':
      description = t('aboutPreparing', {
        version: state.version,
        platform: isMacDesktop() ? 'Mac' : 'Windows',
      })
      break
    case 'check-failed':
      description = <span title={state.message}>{t('aboutCheckFailed')}</span>
      break
    case 'available':
      description = t('aboutNewVersion', { version: state.release.version })
      if (state.release.size > 0) {
        description = `${description} · ${formatSize(state.release.size)}`
      }
      // 电脑端程序没变：只下载约 6MB 的界面更新包
      if (state.release.kind === 'web-layer') {
        description = `${description} · ${t('aboutWebLayerUpdate')}`
      }
      action = (
        <Button size="m" data-testid="download-update" onClick={() => download(state.release)}>
          {t('aboutDownloadInstall')}
        </Button>
      )
      break
    case 'downloading': {
      const progress = state.progress
      description =
        progress && progress.total > 0
          ? t('aboutDownloading', {
              version: state.release.version,
              percent: String(percentOf(progress)),
              received: formatSize(progress.received),
              total: formatSize(progress.total),
            })
          : t('aboutDownloadingUnknown', {
              version: state.release.version,
              received: formatSize(progress?.received ?? 0),
            })
      action = (
        <Button size="m" variant="outlined" onClick={() => void desktop.update.cancelDownload()}>
          {t('cancel')}
        </Button>
      )
      break
    }
    case 'download-failed':
      description = (
        <span
          className={state.reason === 'cancelled' ? undefined : aboutStyles.error}
          title={state.detail}
        >
          {t('aboutDownloadFailed', {
            reason: t(REASONS[state.reason], {
              version: state.release.version,
              platform: updatePlatform().platform,
              file: updatePlatform().file,
            }),
          })}
        </span>
      )
      action = (
        <Button size="m" variant="outlined" onClick={() => download(state.release)}>
          {t('retry')}
        </Button>
      )
      break
    case 'ready':
      description = t('aboutDownloadReady', { version: state.release.version })
      action = (
        <Button
          size="m"
          data-testid="apply-online-update"
          onClick={() => apply(state.release, state.path)}
        >
          {t('aboutUpdateApply')}
        </Button>
      )
      break
    case 'applying':
      description =
        state.release.kind === 'web-layer' ? t('aboutWebLayerApplying') : t('aboutUpdateApplying')
      action = (
        <Button size="m" disabled>
          {t('aboutUpdateApply')}
        </Button>
      )
      break
  }

  const release = 'release' in state ? state.release : undefined
  return (
    <>
      <Cell
        label={t('aboutCheckUpdate')}
        description={<span data-testid="online-update-status">{description}</span>}
      >
        {action}
      </Cell>
      {state.kind === 'downloading' ? (
        <div
          className={aboutStyles.progress}
          role="progressbar"
          aria-valuenow={state.progress ? percentOf(state.progress) : 0}
        >
          <div style={{ width: `${state.progress ? percentOf(state.progress) : 0}%` }} />
        </div>
      ) : null}
      {release?.notes.trim() ? (
        <details className={aboutStyles.notes}>
          <summary>{t('aboutReleaseNotes', { version: release.version })}</summary>
          <div className={aboutStyles.notesBody}>{release.notes.trim()}</div>
        </details>
      ) : null}
    </>
  )
}

/** Windows：上传（选择或拖入）更新包升级，适合离线或从别处拿到更新包时使用 */
const UploadUpdate = ({ desktop }: { desktop: DesktopApi }) => {
  const t = useTranslate()
  const [inspection, setInspection] = useState<UpdateInspection | null>(null)
  const [busy, setBusy] = useState<'inspecting' | 'applying' | null>(null)
  const [dragging, setDragging] = useState(false)
  const inspect = async (task: Promise<UpdateInspection | null>) => {
    setBusy('inspecting')
    try {
      const result = await task
      if (result) {
        setInspection(result)
      }
    } finally {
      setBusy(null)
    }
  }
  return (
    <div
      className={clsx(aboutStyles.dropzone, dragging && aboutStyles.dragging)}
      onDragOver={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        const file = event.dataTransfer.files[0]
        if (file) {
          void inspect(desktop.update.inspect(desktop.update.pathForFile(file)))
        }
      }}
    >
      <div className={aboutStyles.dropTitle}>{t('aboutUploadUpdate')}</div>
      <div className={aboutStyles.description}>
        {t('aboutUploadUpdateDesc', { file: updatePlatform().file })}
      </div>
      <div className={aboutStyles.dropActions}>
        <Button
          size="m"
          variant="outlined"
          disabled={busy !== null}
          onClick={() => inspect(desktop.update.pick())}
        >
          {t('aboutUploadUpdate')}
        </Button>
        <span className={aboutStyles.description}>{t('aboutDropHere')}</span>
      </div>
      {busy === 'inspecting' ? (
        <div className={aboutStyles.description}>{t('aboutUpdateInspecting')}</div>
      ) : null}
      {inspection && busy !== 'inspecting' ? (
        inspection.ok ? (
          <div className={aboutStyles.updateResult}>
            <span>
              {t('aboutUpdateReady', {
                from: inspection.currentVersion,
                to: inspection.manifest.version,
              })}
            </span>
            <Button
              size="m"
              disabled={busy !== null}
              data-testid="apply-update"
              onClick={() => {
                setBusy('applying')
                void desktop.update.apply(inspection.path).catch(() => setBusy(null))
              }}
            >
              {busy !== 'applying'
                ? t('aboutUpdateApply')
                : inspection.manifest.kind === 'web-layer'
                  ? t('aboutWebLayerApplying')
                  : t('aboutUpdateApplying')}
            </Button>
          </div>
        ) : (
          <div className={clsx(aboutStyles.updateResult, aboutStyles.rejected)}>
            {t('aboutUpdateRejected', {
              reason: t(REASONS[inspection.reason], {
                version: inspection.manifest?.version ?? '',
                platform: updatePlatform().platform,
                file: updatePlatform().file,
              }),
            })}
            {inspection.detail ? ` (${inspection.detail})` : ''}
          </div>
        )
      ) : null}
    </div>
  )
}

/** Windows / Mac 两种升级方式并存：在线检查更新，或上传更新包 */
const DesktopUpdate = () => {
  const desktop = getDesktopApi()
  if (!desktop) {
    return null
  }
  return (
    <>
      <OnlineUpdate desktop={desktop} />
      <UploadUpdate desktop={desktop} />
    </>
  )
}

const WebUpdate = () => {
  const t = useTranslate()
  const supported = usePwaUpdate((state) => state.supported)
  const updateReady = usePwaUpdate((state) => state.updateReady)
  const checking = usePwaUpdate((state) => state.checking)
  const ios = getPlatform() === 'ios'
  const standalone = isStandaloneWebApp()
  return (
    <>
      {ios && !standalone ? <Cell label={t('aboutPwaInstallIos')} /> : null}
      <Cell
        label={t('aboutCheckUpdate')}
        description={
          updateReady
            ? t('aboutPwaUpdateReady')
            : standalone
              ? t('aboutPwaInstalled')
              : t('aboutWebAuto')
        }
      >
        {updateReady ? (
          <Button size="m" onClick={applyPwaUpdate}>
            {t('aboutPwaReload')}
          </Button>
        ) : supported ? (
          <Button
            size="m"
            variant="outlined"
            disabled={checking}
            onClick={() => void checkPwaUpdate()}
          >
            {checking ? t('aboutChecking') : t('aboutCheckUpdate')}
          </Button>
        ) : null}
      </Cell>
    </>
  )
}

/** 设置 → 关于与更新：版本信息与各平台的升级方式 */
export const AboutSection = () => {
  const t = useTranslate()
  const platform = getPlatform()
  return (
    <>
      <div className={aboutStyles.hero}>
        <img className={aboutStyles.avatar} src="artwork/avatar.webp" alt="" draggable={false} />
        <div className={aboutStyles.appName}>{t('appName')}</div>
      </div>
      <Cell
        label={t('aboutVersion')}
        description={`${t('aboutBuild')} ${GIT_SHA} · ${BUILD_TIME.slice(0, 10)}`}
      >
        <span className={aboutStyles.version} data-testid="app-version">
          {APP_VERSION}
        </span>
      </Cell>
      <Cell label={t('aboutPlatform')}>
        <span className={aboutStyles.version}>{platformLabel()}</span>
      </Cell>
      {isDesktop() ? (
        <DesktopUpdate />
      ) : platform === 'android' ? (
        <AndroidUpdate />
      ) : (
        <WebUpdate />
      )}
      <Cell label={t('aboutReleases')} description={t('aboutData')}>
        <Button size="m" variant="outlined" onClick={() => openExternal(RELEASES_URL)}>
          {t('aboutReleases')}
        </Button>
        <Button
          size="m"
          variant="outlined"
          onClick={() => openExternal(`https://github.com/${GITHUB_REPO}`)}
        >
          {t('aboutSource')}
        </Button>
      </Cell>
    </>
  )
}
