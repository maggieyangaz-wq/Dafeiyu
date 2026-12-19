import clsx from 'clsx'
import { useEffect } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { describeQuotaItem, formatResetTime } from '../../services/quota/format.js'
import { refreshQuotas, useQuotaView } from '../../services/quota/store.js'
import { useSettings } from '../../services/settings.js'
import { IconRefreshOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import css from './QuotaSettings.module.css'
import styles from './Settings.module.css'

/**
 * 数据管理里的「其他平台额度」（只读）：DSH 里已添加的第三方模型和它们的额度。
 * 电脑端是自己查的；手机 / 网页版是配对的电脑同步来的，没配对时提示去配对
 */
export const QuotaSettings = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const { snapshot, loading, pc, unpaired, canRefresh } = useQuotaView()
  useEffect(() => {
    void refreshQuotas()
  }, [])
  const description = unpaired
    ? t('quotaSettingDescUnpaired')
    : pc
      ? t('quotaSettingDescRemote', { pc })
      : t('quotaSettingDescDesktop')
  const items = snapshot?.items ?? []
  const time = snapshot ? formatResetTime(snapshot.updatedAt, locale) : ''
  return (
    <div className={styles.cell} data-testid="quota-settings">
      <div className={styles.row}>
        <div className={styles.text}>
          <div className={styles.label}>{t('quotaSettingTitle')}</div>
          <div className={styles.description}>
            {description}
            {t('quotaSettingSupported')}
          </div>
        </div>
        {canRefresh ? (
          <IconButton
            icon={<IconRefreshOutline16 />}
            tooltip={t('balanceRefresh')}
            disabled={loading}
            data-testid="quota-refresh"
            onClick={() => void refreshQuotas()}
          />
        ) : null}
      </div>
      {items.length > 0 ? (
        <ul className={clsx(css.list, loading && css.loading)}>
          {items.map((item) => {
            const view = describeQuotaItem(item, t, locale)
            return (
              <li key={item.route} className={css.item} data-testid="quota-entry">
                <div className={css.itemTitle}>
                  <span>{view.title}</span>
                  <span className={css.source}>{view.source}</span>
                </div>
                <div className={clsx(css.itemDetail, view.warn && css.warn)}>{view.detail}</div>
              </li>
            )
          })}
        </ul>
      ) : null}
      {snapshot && items.length === 0 ? (
        <div className={css.note}>{t('quotaSettingEmpty')}</div>
      ) : null}
      {!snapshot && pc ? <div className={css.note}>{t('quotaSettingEmptyRemote')}</div> : null}
      {snapshot && items.length > 0 ? (
        <div className={css.note} data-testid="quota-updated">
          {pc ? t('quotaUpdatedPc', { pc, time }) : t('quotaUpdated', { time })}
        </div>
      ) : null}
    </div>
  )
}
