import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type {
  DataDirInfo,
  DataDirPlan,
  DataDirRejectReason,
  DesktopApi,
} from '../../platform/desktopApi.js'
import { getDesktopApi, isMacDesktop } from '../../platform/index.js'
import { formatSize } from '../../services/attachments.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import styles from './Settings.module.css'
import css from './DataLocation.module.css'

const REASONS: Record<DataDirRejectReason, TranslationKey> = {
  same: 'dataDirReasonSame',
  'inside-current': 'dataDirReasonInsideCurrent',
  'inside-install': 'dataDirReasonInsideInstall',
  temp: 'dataDirReasonTemp',
  network: 'dataDirReasonNetwork',
  'not-empty': 'dataDirReasonNotEmpty',
  'not-writable': 'dataDirReasonNotWritable',
  'no-space': 'dataDirReasonNoSpace',
  busy: 'dataDirReasonBusy',
}

type OkPlan = Extract<DataDirPlan, { ok: true }>

/** Windows：数据存放位置（聊天记录、设置、DSH 引擎与 DSH 数据），可以改到别的文件夹或磁盘 */
export const DataLocationSetting = () => {
  const desktop = getDesktopApi()
  return desktop?.dataDir ? <DataLocation desktop={desktop} /> : null
}

const DataLocation = ({ desktop }: { desktop: DesktopApi }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const [info, setInfo] = useState<DataDirInfo | null>(null)
  const [busy, setBusy] = useState<'checking' | 'applying' | null>(null)
  const [plan, setPlan] = useState<OkPlan | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void desktop.dataDir.info().then(setInfo)
  }, [desktop])

  const check = async (task: () => Promise<DataDirPlan | null>) => {
    setBusy('checking')
    setError(null)
    try {
      const result = await task()
      if (!result) {
        return
      }
      if (result.ok) {
        setPlan(result)
      } else {
        setError(
          t(REASONS[result.reason], {
            target: result.target,
            need: formatSize(result.needBytes ?? 0),
            free: formatSize(result.freeBytes ?? 0),
            example: isMacDesktop() ? '/Volumes/外接硬盘/Dafeiyu' : 'D:\\Dafeiyu',
          })
        )
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(null)
    }
  }

  const apply = async (target: string) => {
    setBusy('applying')
    try {
      // 成功时应用会关闭并重新打开
      await desktop.dataDir.apply(target, locale)
    } catch (failure) {
      setPlan(null)
      setBusy(null)
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }

  return (
    <>
      <div className={clsx(styles.cell, styles.row, css.cell)} data-testid="data-dir">
        <div className={styles.text}>
          <div className={styles.label}>{t('dataDirLabel')}</div>
          <div className={styles.description}>
            {t(isMacDesktop() ? 'dataDirDescriptionMac' : 'dataDirDescription')}
          </div>
          {info ? (
            <div className={css.path} title={info.current} data-testid="data-dir-current">
              {info.current}
              {info.isDefault ? (
                <span className={css.tag}>{t('dataDirDefault')}</span>
              ) : (
                <button
                  type="button"
                  className={css.link}
                  disabled={busy !== null}
                  onClick={() => void check(() => desktop.dataDir.planDefault())}
                >
                  {t('dataDirRestore')}
                </button>
              )}
            </div>
          ) : null}
          {busy === 'checking' ? (
            <div className={styles.description}>{t('dataDirChecking')}</div>
          ) : null}
          {error ? <div className={styles.error}>{error}</div> : null}
        </div>
        <div className={css.actions}>
          <Button
            variant="outlined"
            size="m"
            className={styles.cellButton}
            onClick={() => void desktop.dataDir.open()}
          >
            {t('dataDirOpen')}
          </Button>
          <Button
            variant="outlined"
            size="m"
            className={styles.cellButton}
            disabled={busy !== null}
            data-testid="data-dir-change"
            onClick={() => void check(() => desktop.dataDir.pick())}
          >
            {t('dataDirChange')}
          </Button>
        </div>
      </div>
      {plan ? (
        <Modal
          title={t('dataDirConfirmTitle')}
          className={css.confirm}
          onClose={() => busy === null && setPlan(null)}
          footer={
            <>
              <Button
                variant="outlined"
                size="m"
                autoFocus
                disabled={busy !== null}
                onClick={() => setPlan(null)}
              >
                {t('cancel')}
              </Button>
              <Button
                size="m"
                disabled={busy !== null}
                data-testid="data-dir-apply"
                onClick={() => void apply(plan.target)}
              >
                {busy === 'applying'
                  ? t('dataDirRestarting')
                  : t(plan.mode === 'move' ? 'dataDirConfirmMoveButton' : 'dataDirConfirmUseButton')}
              </Button>
            </>
          }
        >
          <div className={css.confirmBody}>
            <div className={css.paths}>
              <div>{plan.current}</div>
              <div>→ {plan.target}</div>
            </div>
            {plan.mode === 'move' ? (
              <>
                <p>{t('dataDirConfirmMove', { size: formatSize(plan.sizeBytes) })}</p>
                <p>{t(plan.sameVolume ? 'dataDirConfirmFast' : 'dataDirConfirmSlow')}</p>
              </>
            ) : (
              <p>{t('dataDirConfirmExisting')}</p>
            )}
          </div>
        </Modal>
      ) : null}
    </>
  )
}
