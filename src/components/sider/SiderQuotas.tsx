import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { describeQuotaItem, formatResetTime } from '../../services/quota/format.js'
import { refreshQuotas, useQuotaView } from '../../services/quota/store.js'
import { useSettings } from '../../services/settings.js'
import { Tooltip } from '../base/Tooltip.js'
import styles from './Sider.module.css'

/**
 * 侧边栏底部、「设置」上面：DSH 里第三方模型的余额 / 套餐额度，每个平台一行
 * （例如「Kimi ¥49.59」「智谱 GLM 5 小时 62% · 本周 80%」）。
 * 电脑端是自己查的，手机 / 网页版是配对的电脑同步来的。点一下刷新；一项都没有时不显示
 */
export const SiderQuotas = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const { snapshot, loading, pc } = useQuotaView()
  if (!snapshot) {
    return null
  }
  const rows = snapshot.items
    .map((item) => ({ item, view: describeQuotaItem(item, t, locale) }))
    .filter((row) => !row.view.hidden)
  if (rows.length === 0) {
    return null
  }
  const time = formatResetTime(snapshot.updatedAt, locale)
  const updated = pc ? t('quotaUpdatedPc', { pc, time }) : t('quotaUpdated', { time })
  return (
    <div
      className={styles.quotas}
      data-testid="sider-quotas"
      aria-label={t('quotaSiderLabel')}
      role="group"
    >
      {rows.map(({ item, view }) => (
        <Tooltip
          key={item.route}
          content={`${view.title}（${view.source}）：${view.detail}。${updated}。${t('quotaRefresh')}`}
        >
          <button
            type="button"
            className={clsx(
              styles.quota,
              view.warn && styles.quotaWarn,
              loading && styles.quotaLoading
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
