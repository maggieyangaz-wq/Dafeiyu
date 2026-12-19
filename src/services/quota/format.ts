/**
 * 其他平台额度的显示格式：侧边栏一行的短文字、鼠标悬停和设置里的详细说明。
 * 只引用类型，Node 可以直接去掉类型后运行（单元测试用 i18n/quota.ts 里的文案）
 */
import type { QuotaTranslationKey } from '../../i18n/quota.js'
import type { QuotaEntry, QuotaEntryState } from './entries.js'
import type {
  QuotaCurrency,
  QuotaFailure,
  QuotaOutcome,
  QuotaResult,
  QuotaTarget,
  QuotaWindow,
} from './providers.js'

export type QuotaTranslate = (
  key: QuotaTranslationKey,
  params?: Record<string, string | number>
) => string

const SYMBOLS: Record<QuotaCurrency, string> = { CNY: '¥', USD: '$' }

export const formatQuotaMoney = (amount: number, currency: QuotaCurrency) =>
  `${amount < 0 ? '-' : ''}${SYMBOLS[currency]}${Math.abs(amount).toFixed(2)}`

const PROVIDER_LABELS: Record<QuotaTarget['provider'], QuotaTranslationKey> = {
  moonshot: 'quotaProviderMoonshot',
  siliconflow: 'quotaProviderSiliconflow',
  stepfun: 'quotaProviderStepfun',
  openrouter: 'quotaProviderOpenrouter',
  zhipu: 'quotaProviderZhipu',
  'kimi-code': 'quotaProviderKimiCode',
  minimax: 'quotaProviderMinimax',
}

/** 侧边栏用的短名字：Kimi、硅基流动、智谱 GLM… */
export const quotaProviderLabel = (target: QuotaTarget, t: QuotaTranslate) =>
  t(
    target.provider === 'zhipu' && target.region === 'intl'
      ? 'quotaProviderZhipuIntl'
      : PROVIDER_LABELS[target.provider]
  )

const CHOICE_LABELS: Record<string, QuotaTranslationKey> = {
  'moonshot:cn': 'quotaChoiceMoonshotCn',
  'moonshot:intl': 'quotaChoiceMoonshotIntl',
  'siliconflow:cn': 'quotaChoiceSiliconflowCn',
  'stepfun:cn': 'quotaChoiceStepfunCn',
  'stepfun:intl': 'quotaChoiceStepfunIntl',
  'openrouter:cn': 'quotaChoiceOpenrouter',
  'openrouter:intl': 'quotaChoiceOpenrouter',
  'zhipu:cn': 'quotaChoiceZhipuCn',
  'zhipu:intl': 'quotaChoiceZhipuIntl',
  'kimi-code:cn': 'quotaChoiceKimiCodeCn',
  'kimi-code:intl': 'quotaChoiceKimiCodeIntl',
  'minimax:cn': 'quotaChoiceMinimaxCn',
  'minimax:intl': 'quotaChoiceMinimaxIntl',
}

/** 设置里用的全名：Kimi 开放平台（国内站）、智谱 GLM Coding Plan（国内站）… */
export const quotaChoiceLabel = (target: QuotaTarget, t: QuotaTranslate) =>
  t(CHOICE_LABELS[`${target.provider}:${target.region}`] ?? PROVIDER_LABELS[target.provider])

/** 编程套餐：Key 要填套餐专用的那把 */
export const isPlanProvider = (provider: QuotaTarget['provider']) =>
  provider === 'zhipu' || provider === 'kimi-code' || provider === 'minimax'

export const formatWindowLabel = (window: QuotaWindow, t: QuotaTranslate) => {
  const count = window.count
  switch (window.unit) {
    case 'hour':
      return t('quotaWindowHours', { count })
    case 'day':
      return t('quotaWindowDays', { count })
    case 'week':
      return count === 1 ? t('quotaWindowWeek') : t('quotaWindowWeeks', { count })
    case 'month':
      return count === 1 ? t('quotaWindowMonth') : t('quotaWindowMonths', { count })
    case 'cycle':
      return t('quotaWindowCycle')
  }
}

const percent = (window: QuotaWindow) => Math.round(window.remainingPercent)

/** 重置时间：今天的只写时分，其他写月日和时分 */
export const formatResetTime = (at: number, locale: string, now = Date.now()) => {
  const date = new Date(at)
  const sameDay = new Date(now).toDateString() === date.toDateString()
  return new Intl.DateTimeFormat(locale, {
    ...(sameDay ? {} : { month: 'numeric', day: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

/** 侧边栏一行：「¥49.59」「剩 $6.80」「5 小时 62% · 本周 80%」 */
export const formatQuotaShort = (result: QuotaResult, t: QuotaTranslate) => {
  switch (result.type) {
    case 'balance':
      return formatQuotaMoney(result.available, result.currency)
    case 'spend':
      return result.remaining === null
        ? t('quotaSpendUsed', { amount: formatQuotaMoney(result.used, result.currency) })
        : t('quotaSpendRemaining', { amount: formatQuotaMoney(result.remaining, result.currency) })
    case 'plan':
      return result.windows
        .map((window) =>
          t('quotaWindowShort', { window: formatWindowLabel(window, t), percent: percent(window) })
        )
        .join(' · ')
  }
}

const PART_LABELS = {
  cash: 'quotaPartCash',
  voucher: 'quotaPartVoucher',
  topUp: 'quotaPartTopUp',
  granted: 'quotaPartGranted',
} as const

/** 详细说明：余额加上组成、每个窗口的剩余和重置时间 */
export const formatQuotaDetail = (
  result: QuotaResult,
  t: QuotaTranslate,
  locale: string,
  now = Date.now()
) => {
  const separator = locale.startsWith('zh') ? '，' : ', '
  switch (result.type) {
    case 'balance': {
      const money = formatQuotaMoney(result.available, result.currency)
      const parts = (result.parts ?? []).map((part) =>
        t(PART_LABELS[part.kind], { amount: formatQuotaMoney(part.amount, result.currency) })
      )
      return parts.length
        ? `${money}${locale.startsWith('zh') ? `（${parts.join(separator)}）` : ` (${parts.join(separator)})`}`
        : money
    }
    case 'spend': {
      const used = formatQuotaMoney(result.used, result.currency)
      return result.limit === null || result.remaining === null
        ? t('quotaSpendDetailNoLimit', { used })
        : t('quotaSpendDetailLimit', {
            used,
            limit: formatQuotaMoney(result.limit, result.currency),
            remaining: formatQuotaMoney(result.remaining, result.currency),
          })
    }
    case 'plan': {
      const windows = result.windows.map((window) => {
        const params = { window: formatWindowLabel(window, t), percent: percent(window) }
        return window.resetAt
          ? t('quotaWindowReset', { ...params, time: formatResetTime(window.resetAt, locale, now) })
          : t('quotaWindowDetail', params)
      })
      const text = windows.join(locale.startsWith('zh') ? '；' : '; ')
      return result.plan ? `${t('quotaPlanLevel', { plan: result.plan })}${separator}${text}` : text
    }
  }
}

/** 剩余最少的窗口（套餐）或余额 ≤ 0：侧边栏用红色提醒 */
export const isQuotaLow = (result: QuotaResult) => {
  switch (result.type) {
    case 'balance':
      return result.available <= 0
    case 'spend':
      return result.remaining !== null && result.remaining <= 0
    case 'plan':
      return result.windows.some((window) => window.remainingPercent < 10)
  }
}

const FAILURE_MESSAGES: Record<Exclude<QuotaFailure, 'error'>, QuotaTranslationKey> = {
  'invalid-key': 'quotaInvalidKey',
  'no-plan': 'quotaNoPlan',
  unsupported: 'quotaUnsupported',
  network: 'quotaNetwork',
}

/** 查询失败的说明 */
export const quotaFailureMessage = (
  outcome: Extract<QuotaOutcome, { ok: false }>,
  t: QuotaTranslate
) =>
  outcome.reason === 'error'
    ? t('quotaFailed', { message: outcome.detail ?? 'unknown' })
    : t(FAILURE_MESSAGES[outcome.reason])

/** 网页里查不了（平台不允许网页直接访问）：查询结果的 detail */
export const CORS_BLOCKED = 'cors'

export type QuotaEntryView = {
  /** 侧边栏的短名字 */
  label: string
  /** 设置里的全名 */
  title: string
  /** 来自 DSH 里的哪个提供方 / 手动添加 */
  source: string
  /** 侧边栏右侧的短文字 */
  value: string
  /** 详细说明（悬停提示、设置里的说明） */
  detail: string
  /** 余额用完、额度快用完或查询失败：红色（查不了的平台不算） */
  warn: boolean
  loading: boolean
  /**
   * 侧边栏不显示：DSH 里的这把 Key 查不了额度（例如按量付费的 MiniMax Key），或这个平台网页里查不了。
   * 设置里照样列出，写明原因
   */
  hidden: boolean
}

export const describeQuotaEntry = (
  entry: QuotaEntry,
  state: QuotaEntryState | undefined,
  t: QuotaTranslate,
  locale: string,
  now = Date.now()
): QuotaEntryView => {
  const base = {
    label: quotaProviderLabel(entry.target, t),
    title: quotaChoiceLabel(entry.target, t),
    source:
      entry.source === 'dsh'
        ? t('quotaFromDsh', { name: entry.displayName ?? entry.route ?? '' })
        : t('quotaManual'),
    loading: state?.status === 'loading',
  }
  const outcome = state?.outcome
  if (!outcome) {
    return { ...base, value: '…', detail: t('quotaLoading'), warn: false, hidden: false }
  }
  if (outcome.ok) {
    return {
      ...base,
      value: formatQuotaShort(outcome.result, t),
      detail: formatQuotaDetail(outcome.result, t, locale, now),
      warn: isQuotaLow(outcome.result),
      hidden: false,
    }
  }
  const blocked = outcome.reason === 'unsupported' && outcome.detail === CORS_BLOCKED
  // 查不了不算出错（不标红）：这个平台网页里查不了，或 DSH 里的这把 Key 本来就没有可查的额度
  const hidden =
    blocked ||
    (entry.source === 'dsh' && (outcome.reason === 'no-plan' || outcome.reason === 'unsupported'))
  return {
    ...base,
    value: t(outcome.reason === 'invalid-key' ? 'quotaInvalidKeyShort' : 'quotaFailedShort'),
    detail: blocked ? t('quotaNeedsNative') : quotaFailureMessage(outcome, t),
    warn: !hidden,
    hidden,
  }
}
