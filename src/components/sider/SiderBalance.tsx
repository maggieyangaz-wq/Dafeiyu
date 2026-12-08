import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { formatBalances, refreshBalance, useBalance } from '../../services/balance.js'
import { useSettings } from '../../services/settings.js'
import { Tooltip } from '../base/Tooltip.js'
import styles from './Sider.module.css'

/**
 * 侧边栏底部的账户余额：美元和人民币都有余额时一行显示「$0.33 + ¥9.16」，只有一种时只显示一个数字。
 * 点击刷新；没有 API Key 时不显示
 */
export const SiderBalance = () => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const balance = useBalance()
  if (!apiKey || balance.status === 'idle') {
    return null
  }
  const loaded = balance.infos.length > 0
  const failed = balance.status === 'error' && !loaded
  const text = loaded
    ? formatBalances(balance.infos)
    : balance.status === 'error'
      ? t('balanceFailed')
      : '…'
  const detail =
    balance.status === 'error'
      ? t(balance.errorStatus === 401 ? 'balanceInvalidKey' : 'balanceFailed')
      : loaded
        ? `${t('balanceTitle')}：${text}（${t('balanceDetail', {
            topUp: formatBalances(balance.infos, 'topped_up_balance'),
            granted: formatBalances(balance.infos, 'granted_balance'),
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
