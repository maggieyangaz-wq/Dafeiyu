/**
 * 余额的显示格式（不依赖其他文件，单元测试可以直接运行）。
 *
 * 和 DSH 桌面版一致：美元、人民币都有余额时一行显示「$0.33 + ¥9.16」，
 * 只有一种有余额时只显示那一个数字，都没有余额时显示人民币（没有人民币时显示第一个币种）的 0。
 */

/** GET /user/balance 的单个币种余额；金额为字符串 */
export type BalanceInfo = {
  currency: 'CNY' | 'USD' | string
  total_balance: string
  granted_balance: string
  topped_up_balance: string
}

export type BalanceField = 'total_balance' | 'topped_up_balance' | 'granted_balance'

const SYMBOLS: Record<string, string> = { CNY: '¥', USD: '$' }
/** 显示顺序：美元在前、人民币在后（与 DSH 桌面版相同），其余币种按接口返回的顺序排在后面 */
const ORDER = ['USD', 'CNY']

/** 金额显示：人民币 ¥、美元 $，其余币种在后面写币种代码 */
export const formatMoney = (amount: string, currency: string) => {
  const value = Number(amount)
  const text = Number.isFinite(value) ? value.toFixed(2) : amount
  return SYMBOLS[currency] ? `${SYMBOLS[currency]}${text}` : `${text} ${currency}`
}

const rank = (currency: string) => {
  const index = ORDER.indexOf(currency)
  return index === -1 ? ORDER.length : index
}

/** 显示到分以后不是 0 */
const isNonZero = (amount: string) => {
  const value = Number(amount)
  return Number.isFinite(value) && Math.abs(value) >= 0.005
}

export const sortBalances = (infos: BalanceInfo[]) =>
  infos
    .map((info, index) => ({ info, index }))
    .sort((a, b) => rank(a.info.currency) - rank(b.info.currency) || a.index - b.index)
    .map(({ info }) => info)

/**
 * 一行显示余额：有余额的币种用「 + 」连起来；都没有时显示人民币（或第一个币种）的 0。
 * 没有任何币种信息时返回空字符串。
 */
export const formatBalances = (infos: BalanceInfo[], field: BalanceField = 'total_balance') => {
  const sorted = sortBalances(infos)
  const nonZero = sorted.filter((info) => isNonZero(info[field]))
  if (nonZero.length > 0) {
    return nonZero.map((info) => formatMoney(info[field], info.currency)).join(' + ')
  }
  const fallback = sorted.find((info) => info.currency === 'CNY') ?? sorted[0]
  return fallback ? formatMoney(fallback[field], fallback.currency) : ''
}
