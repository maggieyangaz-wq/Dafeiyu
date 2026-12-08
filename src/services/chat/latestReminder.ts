import type { Locale } from '../settings.js'
import { formatDate } from '../../utils/format.js'
import { translate } from '../../i18n/index.js'
import { platformLabel } from '../../platform/index.js'

/**
 * 模型约定的五项信息；日期与星期使用浏览器本地时区，避免 UTC 日期跨日。
 * 第三项原为用户选择的位置，已取消位置设置，固定留空（与未选择位置时相同）。
 */
export const createLatestReminder = ({ locale }: { locale: Locale }, now = new Date()): string => {
  return [
    formatDate(now),
    new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(now),
    '',
    platformLabel(),
    translate('latestReminderLanguage'),
  ].join(',')
}
