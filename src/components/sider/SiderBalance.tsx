import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { formatMoney, primaryBalance, refreshBalance, useBalance } from '../../services/balance.js'
import { useSettings } from '../../services/settings.js'
import { Tooltip } from '../base/Tooltip.js'
import styles from './Sider.module.css'

/** 侧边栏底部的账户余额：点击刷新；没有 API Key 时不显示 */
export const SiderBalance = () => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const balance = useBalance()
  if (!apiKey || balance.status === 'idle') {
    return null
  }
  const info = primaryBalance(balance.infos)
  const failed = balance.status === 'error' && !info
  const text = info
    ? formatMoney(info.total_balance, info.currency)
    : balance.status === 'error'
      ? t('balanceFailed')
      : '…'
  const detail =
    balance.status === 'error'
      ? t(balance.errorStatus === 401 ? 'balanceInvalidKey' : 'balanceFailed')
      : info
        ? `${t('balanceTitle')}：${text}（${t('balanceDetail', {
            topUp: formatMoney(info.topped_up_balance, info.currency),
            granted: formatMoney(info.granted_balance, info.currency),
          })}）`
        : t('balanceLoading')
  return (
    <Tooltip content={`${detail}。${t('balanceRefresh')}`}>
      <button
        type="button"
        className={clsx(
          styles.balance,
          (failed || !balance.available) && styles.balanceWarn,
          balance.status === 'loading' && styles.balanceLoading
        )}
        aria-label={`${t('balanceLabel')} ${text}`}
        data-testid="sider-balance"
        onClick={() => void refreshBalance()}
      >
        <span className={styles.balanceLabel}>{t('balanceLabel')}</span>
        <span className={styles.balanceValue}>{text}</span>
      </button>
    </Tooltip>
  )
}
