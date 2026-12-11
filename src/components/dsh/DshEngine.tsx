import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type {
  DesktopApi,
  DshEngineInfo,
  DshFolderPlan,
  DshFolderRejectReason,
  DshStatus,
  ExistingDsh,
  ExistingDshCheck,
  ExistingDshKind,
} from '../../platform/desktopApi.js'
import { isMacDesktop } from '../../platform/index.js'
import { formatSize } from '../../services/attachments.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import styles from './DshPanel.module.css'

const KIND_LABELS: Record<ExistingDshKind, TranslationKey> = {
  desktop: 'dshKindDesktop',
  npm: 'dshKindNpm',
  dafeiyu: 'dshKindDafeiyu',
}

const FOLDER_REASONS: Record<DshFolderRejectReason, TranslationKey> = {
  same: 'dataDirReasonSame',
  'inside-current': 'dshFolderReasonInsideCurrent',
  'inside-data': 'dshFolderReasonInsideData',
  'inside-install': 'dataDirReasonInsideInstall',
  temp: 'dataDirReasonTemp',
  network: 'dataDirReasonNetwork',
  'not-empty': 'dataDirReasonNotEmpty',
  'not-writable': 'dataDirReasonNotWritable',
  'no-space': 'dataDirReasonNoSpace',
  busy: 'dshFolderReasonBusy',
}

type OkFolderPlan = Extract<DshFolderPlan, { ok: true }>

const sameRoot = (a: ExistingDsh, b: ExistingDsh) => a.root.toLowerCase() === b.root.toLowerCase()

/**
 * DSH 面板里的「引擎」：用大肥鱼下载的引擎（可以单独指定下载文件夹），
 * 或者直接用电脑上已有的 DSH（DSH 桌面版、npm 安装的 dsh），不再重复下载。
 */
export const DshEngineSection = ({
  desktop,
  status,
  disabled,
  onStatus,
}: {
  desktop: DesktopApi
  status: DshStatus | null
  /** 正在安装、运行或搬移时不能更改 */
  disabled: boolean
  onStatus: (status: DshStatus) => void
}) => {
  const t = useTranslate()
  const [engine, setEngine] = useState<DshEngineInfo | null>(null)
  const [detected, setDetected] = useState<ExistingDsh[] | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [folderPlan, setFolderPlan] = useState<OkFolderPlan | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 安装、卸载、搬移、换引擎后重新读取
  const statusKey = `${status?.state}|${status?.installDir}|${status?.existing?.available}`
  useEffect(() => {
    void desktop.dsh.engine().then(setEngine)
  }, [desktop, statusKey])

  // 还没有可用的引擎时，看看电脑上是不是已经装了 DSH
  const wantsDetect = engine !== null && engine.use === 'downloaded' && !engine.downloaded
  useEffect(() => {
    if (wantsDetect && detected === null) {
      void desktop.dsh.detect().then(setDetected, () => setDetected([]))
    }
  }, [desktop, wantsDetect, detected])

  if (!engine) {
    return null
  }

  const apply = async (task: () => Promise<DshStatus>) => {
    setError(null)
    try {
      onStatus(await task())
      setEngine(await desktop.dsh.engine())
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }

  const checkFolder = async (task: () => Promise<DshFolderPlan | null>) => {
    setChecking(true)
    setError(null)
    try {
      const plan = await task()
      if (!plan) {
        return
      }
      if (plan.ok) {
        setFolderPlan(plan)
      } else {
        setError(
          t(FOLDER_REASONS[plan.reason], {
            target: plan.target,
            need: formatSize(plan.needBytes ?? 0),
            free: formatSize(plan.freeBytes ?? 0),
          })
        )
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setChecking(false)
    }
  }

  const usingExisting = engine.use === 'existing'
  const existing = usingExisting ? (status?.existing ?? engine.existing) : undefined
  const existingMissing =
    usingExisting && (status?.existing ? !status.existing.available : engine.existingAvailable === false)
  const suggestion = wantsDetect ? detected?.[0] : undefined

  return (
    <div className={styles.engine} data-testid="dsh-engine">
      <div className={styles.row}>
        <span className={styles.label}>{t('dshEngineLabel')}</span>
        <div className={styles.segmented} role="radiogroup" aria-label={t('dshEngineLabel')}>
          <button
            type="button"
            role="radio"
            aria-checked={!usingExisting}
            className={clsx(!usingExisting && styles.segmentActive)}
            disabled={disabled}
            onClick={() => usingExisting && void apply(() => desktop.dsh.useDownloaded())}
          >
            {t('dshEngineDownloaded')}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={usingExisting}
            className={clsx(usingExisting && styles.segmentActive)}
            disabled={disabled}
            onClick={() => setChoosing(true)}
          >
            {t('dshEngineExisting')}
          </button>
        </div>
      </div>
      {usingExisting && existing ? (
        <div className={styles.row}>
          <span className={styles.label}>{t('dshExistingDir')}</span>
          <span className={styles.path} title={existing.root} data-testid="dsh-existing-root">
            {existing.root}
            <span className={styles.tag}>{t(KIND_LABELS[existing.kind])}</span>
          </span>
          <Button size="s" variant="outlined" disabled={disabled} onClick={() => setChoosing(true)}>
            {t('dshExistingChange')}
          </Button>
        </div>
      ) : (
        <div className={styles.row}>
          <span className={styles.label}>{t('dshDownloadDir')}</span>
          <span className={styles.path} title={engine.downloadDir} data-testid="dsh-download-dir">
            {engine.downloadDir}
            {engine.downloadDirIsDefault ? (
              <span className={styles.tag}>{t('dshDownloadDirDefault')}</span>
            ) : null}
          </span>
          {engine.downloadDirIsDefault ? null : (
            <Button
              size="s"
              variant="outlined"
              disabled={disabled || checking}
              onClick={() => void checkFolder(() => desktop.dsh.planDefaultFolder())}
            >
              {t('dshDownloadDirRestore')}
            </Button>
          )}
          <Button
            size="s"
            variant="outlined"
            disabled={disabled || checking}
            data-testid="dsh-folder-change"
            onClick={() => void checkFolder(() => desktop.dsh.pickFolder())}
          >
            {t('dshDownloadDirChange')}
          </Button>
        </div>
      )}
      {existingMissing && existing ? (
        <div className={styles.warn}>{t('dshExistingMissing', { path: existing.root })}</div>
      ) : null}
      {suggestion ? (
        <div className={styles.hint} data-testid="dsh-detected">
          <span>
            {t('dshDetected', {
              name: t(KIND_LABELS[suggestion.kind]),
              version: suggestion.dshVersion ?? '',
            })}
          </span>
          <Button size="s" disabled={disabled} onClick={() => setChoosing(true)}>
            {t('dshUseDetected')}
          </Button>
        </div>
      ) : null}
      {checking ? <div className={styles.progress}>{t('dataDirChecking')}</div> : null}
      {error ? <div className={styles.error}>{error}</div> : null}
      {choosing ? (
        <ExistingDshDialog
          desktop={desktop}
          engine={engine}
          detected={detected}
          onDetected={setDetected}
          onClose={() => setChoosing(false)}
          onUse={async (dsh, removeDownloaded) => {
            setChoosing(false)
            await apply(() => desktop.dsh.useExisting(dsh.root, removeDownloaded))
          }}
        />
      ) : null}
      {folderPlan ? (
        <FolderDialog
          plan={folderPlan}
          onClose={() => setFolderPlan(null)}
          onConfirm={async (removeOld) => {
            const target = folderPlan.target
            setFolderPlan(null)
            await apply(() => desktop.dsh.setFolder(target, removeOld))
          }}
        />
      ) : null}
    </div>
  )
}

/** 选择电脑上已有的 DSH：自动找到的、上次用过的，或者自己浏览选择文件夹 */
const ExistingDshDialog = ({
  desktop,
  engine,
  detected,
  onDetected,
  onClose,
  onUse,
}: {
  desktop: DesktopApi
  engine: DshEngineInfo
  detected: ExistingDsh[] | null
  onDetected: (list: ExistingDsh[]) => void
  onClose: () => void
  onUse: (dsh: ExistingDsh, removeDownloaded: boolean) => Promise<void>
}) => {
  const t = useTranslate()
  const [picked, setPicked] = useState<ExistingDsh[]>([])
  const [selected, setSelected] = useState<ExistingDsh | null>(engine.existing ?? detected?.[0] ?? null)
  const [removeDownloaded, setRemoveDownloaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [browsing, setBrowsing] = useState(false)

  useEffect(() => {
    if (detected === null) {
      void desktop.dsh.detect().then(onDetected, () => onDetected([]))
    }
  }, [desktop, detected, onDetected])
  useEffect(() => {
    if (!selected && detected?.[0]) {
      setSelected(detected[0])
    }
  }, [detected, selected])

  const options: ExistingDsh[] = []
  for (const item of [...picked, ...(engine.existing ? [engine.existing] : []), ...(detected ?? [])]) {
    if (!options.some((option) => sameRoot(option, item))) {
      options.push(item)
    }
  }

  const describe = (check: Extract<ExistingDshCheck, { ok: false }>) => {
    switch (check.reason) {
      case 'no-node':
        return t('dshExistingReasonNoNode', { version: check.dshVersion ?? '' })
      case 'old-node':
        return t('dshExistingReasonOldNode', { version: check.dshVersion ?? '', node: check.nodeVersion ?? '' })
      case 'is-current':
        return t('dshExistingReasonIsCurrent')
      default:
        return t(isMacDesktop() ? 'dshExistingReasonNotFoundMac' : 'dshExistingReasonNotFound', {
          path: check.path,
        })
    }
  }

  const browse = async () => {
    setBrowsing(true)
    setError(null)
    try {
      const check = await desktop.dsh.pickExisting()
      if (!check) {
        return
      }
      if (check.ok) {
        setPicked((current) => [check.dsh, ...current.filter((item) => !sameRoot(item, check.dsh))])
        setSelected(check.dsh)
      } else {
        setError(describe(check))
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBrowsing(false)
    }
  }

  return (
    <Modal
      title={t('dshExistingTitle')}
      className={styles.dialog}
      onClose={onClose}
      footer={
        <>
          <Button variant="outlined" size="m" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            size="m"
            disabled={!selected}
            data-testid="dsh-existing-use"
            onClick={() => selected && void onUse(selected, engine.downloaded && removeDownloaded)}
          >
            {t('dshExistingUse')}
          </Button>
        </>
      }
    >
      <div className={styles.dialogBody}>
        <p>{t('dshExistingIntro')}</p>
        {detected === null && options.length === 0 ? (
          <p className={styles.muted}>{t('dshExistingSearching')}</p>
        ) : null}
        {detected !== null && options.length === 0 ? <p className={styles.muted}>{t(isMacDesktop() ? 'dshExistingNoneMac' : 'dshExistingNone')}</p> : null}
        {options.length > 0 ? (
          <div className={styles.choices} role="radiogroup">
            {options.map((option) => {
              const active = selected !== null && sameRoot(selected, option)
              return (
                <button
                  key={option.root}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={clsx(styles.choice, active && styles.choiceActive)}
                  onClick={() => setSelected(option)}
                >
                  <span className={styles.choiceTitle}>
                    {t(KIND_LABELS[option.kind])}
                    {option.dshVersion ? ` · dsh ${option.dshVersion}` : ''}
                    {option.nodeVersion ? ` · Node.js ${option.nodeVersion}` : ''}
                  </span>
                  <span className={styles.choicePath}>{option.root}</span>
                </button>
              )
            })}
          </div>
        ) : null}
        <div>
          <Button size="s" variant="outlined" disabled={browsing} onClick={() => void browse()}>
            {t('dshExistingBrowse')}
          </Button>
        </div>
        {error ? <div className={styles.error}>{error}</div> : null}
        {engine.downloaded ? (
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={removeDownloaded}
              onChange={(event) => setRemoveDownloaded(event.target.checked)}
            />
            {t('dshRemoveDownloaded')}
          </label>
        ) : null}
      </div>
    </Modal>
  )
}

/** 确认更改下载文件夹 */
const FolderDialog = ({
  plan,
  onClose,
  onConfirm,
}: {
  plan: OkFolderPlan
  onClose: () => void
  onConfirm: (removeOld: boolean) => Promise<void>
}) => {
  const t = useTranslate()
  const [removeOld, setRemoveOld] = useState(false)
  const text =
    plan.mode === 'move'
      ? t('dshFolderMove', { size: formatSize(plan.sizeBytes) })
      : plan.mode === 'use-existing'
        ? t('dshFolderUseExisting')
        : t('dshFolderEmpty')
  return (
    <Modal
      title={t('dshFolderTitle')}
      className={styles.dialog}
      onClose={onClose}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            size="m"
            data-testid="dsh-folder-apply"
            onClick={() => void onConfirm(plan.mode === 'use-existing' && plan.currentInstalled && removeOld)}
          >
            {t(plan.mode === 'move' ? 'dshFolderMoveButton' : 'dshFolderConfirmButton')}
          </Button>
        </>
      }
    >
      <div className={styles.dialogBody}>
        <div className={styles.paths}>
          <div>{plan.current}</div>
          <div>→ {plan.target}</div>
        </div>
        <p>{text}</p>
        {plan.mode === 'move' ? (
          <p>{t(plan.sameVolume ? 'dataDirConfirmFast' : 'dataDirConfirmSlow')}</p>
        ) : null}
        <p className={styles.muted}>{t(plan.targetIsDefault ? 'dshFolderDefaultNote' : 'dshFolderCustomNote')}</p>
        {plan.mode === 'use-existing' && plan.currentInstalled ? (
          <label className={styles.check}>
            <input type="checkbox" checked={removeOld} onChange={(event) => setRemoveOld(event.target.checked)} />
            {t('dshFolderRemoveOld')}
          </label>
        ) : null}
      </div>
    </Modal>
  )
}
