import clsx from 'clsx'
import { useState, type ReactNode } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  APP_VERSION,
  BUILD_TIME,
  GIT_SHA,
  GITHUB_REPO,
  RELEASES_URL,
  getDesktopApi,
  getPlatform,
  isStandaloneWebApp,
  openExternal,
  platformLabel,
} from '../../platform/index.js'
import type { UpdateInspection, UpdateRejectReason } from '../../platform/desktopApi.js'
import {
  fetchLatestRelease,
  findAsset,
  isNewerThanCurrent,
  type LatestRelease,
} from '../../platform/updates.js'
import { applyPwaUpdate, checkPwaUpdate, usePwaUpdate } from '../../pwa/register.js'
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
}

const Cell = ({ label, children, description }: { label: string; children?: ReactNode; description?: ReactNode }) => (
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

/** 从 GitHub Releases 检查新版本（安卓、Windows 共用） */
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
      return <>{t('aboutNewVersion', { version: state.release.version })}</>
    default:
      return null
  }
}

const AndroidUpdate = () => {
  const t = useTranslate()
  const { state, check } = useReleaseCheck()
  const apk = state.kind === 'newer' ? findAsset(state.release, '-Android.apk') : undefined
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

const WindowsUpdate = () => {
  const t = useTranslate()
  const desktop = getDesktopApi()
  const { state, check } = useReleaseCheck()
  const [inspection, setInspection] = useState<UpdateInspection | null>(null)
  const [busy, setBusy] = useState<'inspecting' | 'applying' | null>(null)
  const [dragging, setDragging] = useState(false)
  if (!desktop) {
    return null
  }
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
  const updateZip = state.kind === 'newer' ? findAsset(state.release, '-Windows-x64-Update.zip') : undefined
  const setup = state.kind === 'newer' ? findAsset(state.release, '-Windows-x64-Setup.exe') : undefined
  return (
    <>
      <Cell label={t('aboutCheckUpdate')} description={<ReleaseStatus state={state} />}>
        {updateZip ? (
          <Button size="m" onClick={() => openExternal(updateZip.url)}>
            {t('aboutDownloadUpdate')}
          </Button>
        ) : (
          <Button size="m" variant="outlined" disabled={state.kind === 'checking'} onClick={check}>
            {t('aboutCheckUpdate')}
          </Button>
        )}
      </Cell>
      {setup && !updateZip ? (
        <Cell label={setup.name}>
          <Button size="m" variant="outlined" onClick={() => openExternal(setup.url)}>
            {t('aboutDownloadSetup')}
          </Button>
        </Cell>
      ) : null}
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
        <div className={aboutStyles.description}>{t('aboutUploadUpdateDesc')}</div>
        <div className={aboutStyles.dropActions}>
          <Button size="m" variant="outlined" disabled={busy !== null} onClick={() => inspect(desktop.update.pick())}>
            {t('aboutUploadUpdate')}
          </Button>
          <span className={aboutStyles.description}>{t('aboutDropHere')}</span>
        </div>
        {busy === 'inspecting' ? <div className={aboutStyles.description}>{t('aboutUpdateInspecting')}</div> : null}
        {inspection && busy !== 'inspecting' ? (
          inspection.ok ? (
            <div className={aboutStyles.updateResult}>
              <span>{t('aboutUpdateReady', { from: inspection.currentVersion, to: inspection.manifest.version })}</span>
              <Button
                size="m"
                disabled={busy !== null}
                data-testid="apply-update"
                onClick={() => {
                  setBusy('applying')
                  void desktop.update.apply(inspection.path).catch(() => setBusy(null))
                }}
              >
                {busy === 'applying' ? t('aboutUpdateApplying') : t('aboutUpdateApply')}
              </Button>
            </div>
          ) : (
            <div className={clsx(aboutStyles.updateResult, aboutStyles.rejected)}>
              {t('aboutUpdateRejected', {
                reason: t(REASONS[inspection.reason], { version: inspection.manifest?.version ?? '' }),
              })}
              {inspection.detail ? ` (${inspection.detail})` : ''}
            </div>
          )
        ) : null}
      </div>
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
          updateReady ? t('aboutPwaUpdateReady') : standalone ? t('aboutPwaInstalled') : t('aboutWebAuto')
        }
      >
        {updateReady ? (
          <Button size="m" onClick={applyPwaUpdate}>
            {t('aboutPwaReload')}
          </Button>
        ) : supported ? (
          <Button size="m" variant="outlined" disabled={checking} onClick={() => void checkPwaUpdate()}>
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
      {platform === 'windows' ? <WindowsUpdate /> : platform === 'android' ? <AndroidUpdate /> : <WebUpdate />}
      <Cell label={t('aboutReleases')} description={t('aboutData')}>
        <Button size="m" variant="outlined" onClick={() => openExternal(RELEASES_URL)}>
          {t('aboutReleases')}
        </Button>
        <Button size="m" variant="outlined" onClick={() => openExternal(`https://github.com/${GITHUB_REPO}`)}>
          {t('aboutSource')}
        </Button>
      </Cell>
    </>
  )
}
