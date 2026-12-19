import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { describeQuotaEntry } from '../../services/quota/format.js'
import { refreshQuotas, selectQuotaEntries, useQuota } from '../../services/quota/store.js'
import { useSettings } from '../../services/settings.js'
import { Tooltip } from '../base/Tooltip.js'
import styles from './Sider.module.css'

/**
 * 侧边栏底部、「设置」上面：其他平台的余额 / 套餐额度，每个平台一行（例如「Kimi ¥49.59」「GLM 编程 5 小时 62% · 本周 80%」）。
 * 点一下全部刷新；一项都没有（或都查不了）时不显示
 */
export const SiderQuotas = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const entries = useQuota(selectQuotaEntries)
  const results = useQuota((state) => state.results)
  const rows = entries
    .map((entry) => ({ entry, view: describeQuotaEntry(entry, results[entry.id], t, locale) }))
    .filter((row) => !row.view.hidden)
  if (rows.length === 0) {
    return null
  }
  return (
    <div
      className={styles.quotas}
      data-testid="sider-quotas"
      aria-label={t('quotaSiderLabel')}
      role="group"
    >
      {rows.map(({ entry, view }) => (
        <Tooltip
          key={entry.id}
          content={`${view.title}（${view.source}）：${view.detail}。${t('quotaRefresh')}`}
        >
          <button
            type="button"
            className={clsx(
              styles.quota,
              view.warn && styles.quotaWarn,
              view.loading && styles.quotaLoading
            )}
            aria-label={`${view.title} ${view.value}`}
            data-testid="sider-quota"
            onClick={() => void refreshQuotas()}
          >
            <span className={styles.quotaLabel}>{view.label}</span>
            <span className={styles.quotaValue}>{view.value}</span>
          </button>
        </Tooltip>
      ))}
    </div>
  )
}
