import clsx from 'clsx'
import { useEffect, useState, type FormEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { getDesktopApi } from '../../platform/index.js'
import {
  describeQuotaEntry,
  isPlanProvider,
  quotaChoiceLabel,
  quotaFailureMessage,
} from '../../services/quota/format.js'
import { parseQuotaTargetId, QUOTA_CHOICES, quotaTargetId } from '../../services/quota/providers.js'
import {
  addManualQuota,
  canAddQuota,
  refreshQuotas,
  removeManualQuota,
  selectQuotaEntries,
  useQuota,
} from '../../services/quota/store.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { IconRefreshOutline16, IconTrashOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import css from './QuotaSettings.module.css'
import styles from './Settings.module.css'

/**
 * 数据管理里的「其他平台额度」：列出 DSH 里已加的（电脑端）和手动添加的平台，
 * 每项显示余额 / 套餐额度；手动添加的可以删除，DSH 里的在 DSH 里管理
 */
export const QuotaSettings = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const entries = useQuota(selectQuotaEntries)
  const results = useQuota((state) => state.results)
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    void refreshQuotas({ auto: true })
  }, [])
  const desktop = getDesktopApi()?.quota !== undefined
  const loading = entries.some((entry) => results[entry.id]?.status === 'loading')
  return (
    <div className={styles.cell} data-testid="quota-settings">
      <div className={styles.row}>
        <div className={styles.text}>
          <div className={styles.label}>{t('quotaSettingTitle')}</div>
          <div className={styles.description}>
            {t(desktop ? 'quotaSettingDescDesktop' : 'quotaSettingDesc')}
            {t('quotaSettingSupported')}
          </div>
        </div>
        <div className={styles.balanceActions}>
          {entries.length > 0 ? (
            <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('balanceRefresh')}
              disabled={loading}
              onClick={() => void refreshQuotas()}
            />
          ) : null}
          <Button
            variant="outlined"
            size="m"
            className={styles.cellButton}
            data-testid="quota-add"
            onClick={() => setAdding(true)}
          >
            {t('quotaAdd')}
          </Button>
        </div>
      </div>
      {entries.length > 0 ? (
        <ul className={css.list}>
          {entries.map((entry) => {
            const view = describeQuotaEntry(entry, results[entry.id], t, locale)
            return (
              <li
                key={entry.id}
                className={clsx(css.item, view.loading && css.loading)}
                data-testid="quota-entry"
              >
                <div className={css.itemText}>
                  <div className={css.itemTitle}>
                    <span>{view.title}</span>
                    <span className={css.source}>{view.source}</span>
                  </div>
                  <div className={clsx(css.itemDetail, view.warn && css.warn)}>{view.detail}</div>
                </div>
                {entry.source === 'manual' ? (
                  <IconButton
                    icon={<IconTrashOutline16 />}
                    tooltip={t('quotaRemove')}
                    data-testid="quota-remove"
                    onClick={() => removeManualQuota(entry.id)}
                  />
                ) : (
                  <span className={css.tag} title={t('quotaDshManaged')}>
                    DSH
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
      {adding ? <AddQuotaDialog onClose={() => setAdding(false)} /> : null}
    </div>
  )
}

/** 添加一个平台：选平台、填 Key，先查一次，查得到才保存 */
const AddQuotaDialog = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  const choices = QUOTA_CHOICES.filter(canAddQuota)
  // 国内的 Kimi 开放平台在哪个平台都能查，一定在列表里
  const [choice, setChoice] = useState(() =>
    quotaTargetId(choices[0] ?? { provider: 'moonshot', region: 'cn' })
  )
  const [key, setKey] = useState('')
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const target = parseQuotaTargetId(choice)

  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!target || !key.trim() || checking) {
      return
    }
    setChecking(true)
    setError('')
    const outcome = await addManualQuota(target, key)
    setChecking(false)
    if (outcome.ok) {
      onClose()
    } else {
      setError(
        outcome.reason === 'duplicate' ? t('quotaAddDuplicate') : quotaFailureMessage(outcome, t)
      )
    }
  }

  return (
    <Modal
      title={t('quotaAddTitle')}
      closable
      className={css.dialog}
      onClose={() => {
        if (!checking) {
          onClose()
        }
      }}
      footer={
        <>
          <Button variant="outlined" size="m" disabled={checking} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            size="m"
            disabled={!key.trim() || checking}
            data-testid="quota-save"
            onClick={() => void submit()}
          >
            {checking ? t('quotaAddChecking') : t('quotaAddSave')}
          </Button>
        </>
      }
    >
      <form className={css.form} onSubmit={(event) => void submit(event)}>
        <div className={css.field}>
          <span>{t('quotaAddPlatform')}</span>
          <Select
            ariaLabel={t('quotaAddPlatform')}
            className={css.select}
            value={choice}
            options={choices.map((item) => ({
              value: quotaTargetId(item),
              label: quotaChoiceLabel(item, t),
            }))}
            disabled={checking}
            onChange={(value) => {
              setChoice(value)
              setError('')
            }}
          />
        </div>
        <label className={css.field}>
          <span>{t('quotaAddKey')}</span>
          <input
            type="password"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={key}
            disabled={checking}
            placeholder={t('quotaAddKeyPlaceholder')}
            data-testid="quota-key"
            onChange={(event) => {
              setKey(event.target.value)
              setError('')
            }}
          />
        </label>
        {target && isPlanProvider(target.provider) ? (
          <div className={css.hint}>{t('quotaAddPlanHint')}</div>
        ) : null}
        {error ? (
          <div className={css.error} role="alert" data-testid="quota-add-error">
            {error}
          </div>
        ) : null}
      </form>
    </Modal>
  )
}
