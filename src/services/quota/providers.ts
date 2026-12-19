/**
 * 第三方模型平台的额度查询：拼请求、解析响应、按接口地址认出是哪一家。
 *
 * 不依赖其他文件：网页、电脑端主进程（读 DSH 里已加的第三方模型）和单元测试共用，Node 可以直接去掉类型后运行。
 * 各家接口见 README「第三方模型额度」：普通 API Key 查余额的有 Kimi 开放平台、硅基流动、阶跃星辰、OpenRouter；
 * 编程套餐查 5 小时 / 每周额度的有智谱 GLM Coding Plan、Kimi Code、MiniMax。后三家的接口不在公开 API 文档里
 * （官方插件和控制台用的），字段可能会变：解析不了时当作查询失败，不显示错误的数字。
 */

export type QuotaProviderId =
  | 'moonshot'
  | 'siliconflow'
  | 'stepfun'
  | 'openrouter'
  | 'zhipu'
  | 'kimi-code'
  | 'minimax'

/** 国内站 / 国际站：Key 不通用，接口域名不同 */
export type QuotaRegion = 'cn' | 'intl'

export type QuotaTarget = { provider: QuotaProviderId; region: QuotaRegion }

export type QuotaCurrency = 'CNY' | 'USD'

/** 余额的组成：现金 / 代金券（Kimi），充值 / 赠送（硅基流动） */
export type QuotaBalancePart = { kind: 'cash' | 'voucher' | 'topUp' | 'granted'; amount: number }

/**
 * 套餐的一个额度窗口：hour × count（例如 5 小时）、day、week、month；
 * cycle 是不知道长度的整个套餐周期（Kimi Code 的总额度）
 */
export type QuotaWindow = {
  unit: 'hour' | 'day' | 'week' | 'month' | 'cycle'
  count: number
  /** 剩余百分比，0–100 */
  remainingPercent: number
  /** 重置时间（毫秒时间戳） */
  resetAt?: number
}

export type QuotaResult =
  /** 账户余额 */
  | { type: 'balance'; currency: QuotaCurrency; available: number; parts?: QuotaBalancePart[] }
  /** OpenRouter：这把 Key 已花的钱和 Key 限额（没设限额时 limit / remaining 为 null） */
  | {
      type: 'spend'
      currency: QuotaCurrency
      used: number
      limit: number | null
      remaining: number | null
    }
  /** 编程套餐：各额度窗口的剩余百分比 */
  | { type: 'plan'; plan?: string; windows: QuotaWindow[] }

/**
 * 查不到的原因：
 *   invalid-key  Key 无效或过期
 *   no-plan      Key 有效，但这把 Key 没有可查的额度（例如按量付费的 Key 查编程套餐）
 *   unsupported  这家（这个站点）不再提供查询接口，或当前平台调不了（跨域）
 *   network      连不上
 *   error        其他错误、响应格式认不出
 */
export type QuotaFailure = 'invalid-key' | 'no-plan' | 'unsupported' | 'network' | 'error'

export type QuotaOutcome =
  | { ok: true; result: QuotaResult }
  | { ok: false; reason: QuotaFailure; detail?: string }

export type QuotaRequest = { url: string; headers: Record<string, string> }

const ORIGINS: Record<QuotaProviderId, Record<QuotaRegion, string>> = {
  moonshot: { cn: 'https://api.moonshot.cn', intl: 'https://api.moonshot.ai' },
  // 国际站 api.siliconflow.com 的 /v1/user/info 已经停用（返回 20092），只认国内站
  siliconflow: { cn: 'https://api.siliconflow.cn', intl: 'https://api.siliconflow.com' },
  stepfun: { cn: 'https://api.stepfun.com', intl: 'https://api.stepfun.ai' },
  openrouter: { cn: 'https://openrouter.ai', intl: 'https://openrouter.ai' },
  zhipu: { cn: 'https://open.bigmodel.cn', intl: 'https://api.z.ai' },
  'kimi-code': { cn: 'https://api.kimi.com', intl: 'https://api.kimi.ai' },
  minimax: { cn: 'https://api.minimaxi.com', intl: 'https://api.minimax.io' },
}

const PATHS: Record<QuotaProviderId, string> = {
  moonshot: '/v1/users/me/balance',
  siliconflow: '/v1/user/info',
  stepfun: '/v1/accounts',
  openrouter: '/api/v1/key',
  zhipu: '/api/monitor/usage/quota/limit',
  'kimi-code': '/coding/v1/usages',
  minimax: '/backend/account/token_plan/remains_percent',
}

/** 拿到的值是不是认识的平台 */
export const isQuotaTarget = (value: unknown): value is QuotaTarget =>
  typeof value === 'object' &&
  value !== null &&
  Object.hasOwn(ORIGINS, (value as QuotaTarget).provider) &&
  ((value as QuotaTarget).region === 'cn' || (value as QuotaTarget).region === 'intl')

const FAILURES: readonly QuotaFailure[] = [
  'invalid-key',
  'no-plan',
  'unsupported',
  'network',
  'error',
]
const WINDOW_UNITS: readonly QuotaWindow['unit'][] = ['hour', 'day', 'week', 'month', 'cycle']
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)
const isCurrency = (value: unknown): value is QuotaCurrency => value === 'CNY' || value === 'USD'

const isQuotaResult = (value: unknown): value is QuotaResult => {
  if (!isObject(value)) {
    return false
  }
  switch (value.type) {
    case 'balance':
      return isCurrency(value.currency) && isFiniteNumber(value.available)
    case 'spend':
      return isCurrency(value.currency) && isFiniteNumber(value.used)
    case 'plan':
      return (
        Array.isArray(value.windows) &&
        value.windows.every(
          (window) =>
            isObject(window) &&
            WINDOW_UNITS.includes(window.unit as QuotaWindow['unit']) &&
            isFiniteNumber(window.count) &&
            isFiniteNumber(window.remainingPercent)
        )
      )
    default:
      return false
  }
}

const isQuotaOutcome = (value: unknown): value is QuotaOutcome =>
  isObject(value) &&
  (value.ok === true
    ? isQuotaResult(value.result)
    : value.ok === false && FAILURES.includes(value.reason as QuotaFailure))

/** DSH 里一个提供方的额度（不带 Key）：电脑上查好，交给页面，也通过远程操控交给配对的手机 */
export type QuotaSnapshotItem = QuotaTarget & {
  /** DSH 里的提供方 ID（路由名） */
  route: string
  /** DSH 里写的显示名称 */
  displayName?: string
  outcome: QuotaOutcome
}

export type QuotaSnapshot = { updatedAt: number; items: QuotaSnapshotItem[] }

/**
 * 手机从中转拿到的电脑额度（中转原样转发，旧版电脑没有）：认得出的才用，认不出的项跳过。
 * 不是快照时返回 null
 */
export const parseQuotaSnapshot = (value: unknown): QuotaSnapshot | null => {
  if (!isObject(value) || !isFiniteNumber(value.updatedAt) || !Array.isArray(value.items)) {
    return null
  }
  const items = value.items.filter(
    (item): item is QuotaSnapshotItem =>
      isObject(item) &&
      typeof item.route === 'string' &&
      (item.displayName === undefined || typeof item.displayName === 'string') &&
      isQuotaOutcome(item.outcome) &&
      isQuotaTarget(item)
  )
  return { updatedAt: value.updatedAt, items }
}

export const quotaRequest = (target: QuotaTarget, key: string): QuotaRequest => {
  const url = `${ORIGINS[target.provider][target.region]}${PATHS[target.provider]}`
  // 智谱官方的 glm-plan-usage 插件直接把 Key 放在 Authorization 里，不带 Bearer
  const authorization = target.provider === 'zhipu' ? key : `Bearer ${key}`
  return {
    url,
    headers: {
      Authorization: authorization,
      Accept: 'application/json',
      ...(target.provider === 'zhipu' ? { 'Accept-Language': 'en-US,en' } : {}),
    },
  }
}

// ── 解析 ─────────────────────────────────────────────

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 数字或数字字符串（各家常把金额写成字符串）；其他返回 NaN */
const toNumber = (value: unknown) => {
  if (typeof value === 'number') {
    return value
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return Number(value)
  }
  return Number.NaN
}

const finite = (value: unknown) => {
  const number = toNumber(value)
  return Number.isFinite(number) ? number : undefined
}

const clampPercent = (value: number) => Math.min(100, Math.max(0, value))

/** 百分比：数字，或「8」「8%」这样的字符串（MiniMax 官方文档的例子带百分号） */
const finitePercent = (value: unknown) =>
  finite(typeof value === 'string' ? value.trim().replace(/%$/, '') : value)

const fail = (reason: QuotaFailure, detail?: string): QuotaOutcome => ({
  ok: false,
  reason,
  detail,
})

const unexpected = () => fail('error', 'unexpected response')

const regionCurrency = (region: QuotaRegion): QuotaCurrency => (region === 'cn' ? 'CNY' : 'USD')

const errorMessage = (body: unknown) => {
  if (!isObject(body)) {
    return undefined
  }
  const error = body.error
  if (isObject(error) && typeof error.message === 'string') {
    return error.message
  }
  for (const key of ['message', 'msg']) {
    if (typeof body[key] === 'string') {
      return body[key] as string
    }
  }
  return undefined
}

/** Kimi 开放平台：{ code: 0, data: { available_balance, voucher_balance, cash_balance } }，国内站人民币、国际站美元 */
const parseMoonshot = (region: QuotaRegion, body: unknown): QuotaOutcome => {
  const data = isObject(body) ? body.data : undefined
  const available = isObject(data) ? finite(data.available_balance) : undefined
  if (!isObject(data) || available === undefined) {
    return unexpected()
  }
  const parts: QuotaBalancePart[] = []
  const cash = finite(data.cash_balance)
  const voucher = finite(data.voucher_balance)
  if (cash !== undefined) {
    parts.push({ kind: 'cash', amount: cash })
  }
  if (voucher !== undefined) {
    parts.push({ kind: 'voucher', amount: voucher })
  }
  return {
    ok: true,
    result: { type: 'balance', currency: regionCurrency(region), available, parts },
  }
}

/** 硅基流动：{ code: 20000, data: { balance（赠送）, chargeBalance（充值）, totalBalance } }，金额是字符串 */
const parseSiliconflow = (region: QuotaRegion, body: unknown): QuotaOutcome => {
  if (isObject(body) && body.code === 20092) {
    // 「This endpoint is deprecated」：国际站已经停用这个接口
    return fail('unsupported', errorMessage(body))
  }
  const data = isObject(body) ? body.data : undefined
  const total = isObject(data) ? finite(data.totalBalance) : undefined
  if (!isObject(data) || total === undefined) {
    return unexpected()
  }
  const parts: QuotaBalancePart[] = []
  const topUp = finite(data.chargeBalance)
  const granted = finite(data.balance)
  if (topUp !== undefined) {
    parts.push({ kind: 'topUp', amount: topUp })
  }
  if (granted !== undefined) {
    parts.push({ kind: 'granted', amount: granted })
  }
  return {
    ok: true,
    result: { type: 'balance', currency: regionCurrency(region), available: total, parts },
  }
}

/** 阶跃星辰：{ object: 'account', balance, total_cash_balance, total_voucher_balance }（后两个是累计数，不显示） */
const parseStepfun = (region: QuotaRegion, body: unknown): QuotaOutcome => {
  const available = isObject(body) ? finite(body.balance) : undefined
  if (available === undefined) {
    return unexpected()
  }
  return { ok: true, result: { type: 'balance', currency: regionCurrency(region), available } }
}

/** OpenRouter GET /api/v1/key：{ data: { usage, limit, limit_remaining } }，美元；账户总余额要管理 Key，不查 */
const parseOpenrouter = (body: unknown): QuotaOutcome => {
  const data = isObject(body) ? body.data : undefined
  const used = isObject(data) ? finite(data.usage) : undefined
  if (!isObject(data) || used === undefined) {
    return unexpected()
  }
  return {
    ok: true,
    result: {
      type: 'spend',
      currency: 'USD',
      used,
      limit: finite(data.limit) ?? null,
      remaining: finite(data.limit_remaining) ?? null,
    },
  }
}

/**
 * 智谱 GLM Coding Plan：{ success, code, data: { level, limits: [{ type, unit, number, percentage, nextResetTime }] } }。
 * TOKENS_LIMIT 是模型额度（unit 3 = 小时，number 5 即 5 小时；unit 6 = 周），percentage 是已用百分比；
 * TIME_LIMIT 是联网搜索等 MCP 工具的每月次数，不算模型额度，不显示。
 * 出错时 HTTP 也是 200：{ success: false, code: 1001 / 401 }（Key 不对）、{ code: 500, msg: '当前用户不存在coding plan' }
 */
const ZHIPU_UNITS: Record<number, QuotaWindow['unit']> = {
  3: 'hour',
  4: 'day',
  5: 'month',
  6: 'week',
}

const parseZhipu = (body: unknown): QuotaOutcome => {
  if (!isObject(body)) {
    return unexpected()
  }
  if (body.success === false || (body.code !== undefined && body.code !== 200 && body.code !== 0)) {
    const message = errorMessage(body)
    if (body.code === 1001 || body.code === 1000 || body.code === 401) {
      return fail('invalid-key', message)
    }
    if (typeof message === 'string' && /coding\s*plan/i.test(message)) {
      return fail('no-plan', message)
    }
    return fail('error', message)
  }
  const data = body.data
  if (!isObject(data) || !Array.isArray(data.limits)) {
    return unexpected()
  }
  const windows: QuotaWindow[] = []
  for (const limit of data.limits) {
    if (!isObject(limit) || limit.type !== 'TOKENS_LIMIT') {
      continue
    }
    const unit = ZHIPU_UNITS[toNumber(limit.unit)]
    const used = finitePercent(limit.percentage)
    if (!unit || used === undefined) {
      continue
    }
    windows.push({
      unit,
      count: finite(limit.number) ?? 1,
      remainingPercent: clampPercent(100 - used),
      resetAt: finite(limit.nextResetTime),
    })
  }
  if (!windows.length) {
    return unexpected()
  }
  return {
    ok: true,
    result: {
      type: 'plan',
      plan: typeof data.level === 'string' ? data.level : undefined,
      windows: sortWindows(windows),
    },
  }
}

/**
 * Kimi Code：{ usage: { limit, used, remaining, resetTime }, limits: [{ window: { duration, timeUnit }, detail: {…} }] }。
 * limits 是滚动窗口（例如 300 分钟），usage 是整个套餐周期的总额度；数字常是字符串，resetTime 是 ISO 时间
 */
const KIMI_UNIT_MINUTES: Record<string, number> = {
  TIME_UNIT_MINUTE: 1,
  TIME_UNIT_HOUR: 60,
  TIME_UNIT_DAY: 1440,
}

const kimiRemaining = (detail: unknown) => {
  if (!isObject(detail)) {
    return undefined
  }
  const limit = finite(detail.limit)
  if (!limit || limit <= 0) {
    return undefined
  }
  const used = finite(detail.used)
  const remaining = finite(detail.remaining) ?? (used !== undefined ? limit - used : undefined)
  if (remaining === undefined) {
    return undefined
  }
  const reset = typeof detail.resetTime === 'string' ? Date.parse(detail.resetTime) : Number.NaN
  return {
    remainingPercent: clampPercent((remaining / limit) * 100),
    resetAt: Number.isFinite(reset) ? reset : undefined,
  }
}

const windowFromMinutes = (minutes: number): Pick<QuotaWindow, 'unit' | 'count'> | undefined => {
  if (!(minutes > 0)) {
    return undefined
  }
  if (minutes % 10080 === 0) {
    return { unit: 'week', count: minutes / 10080 }
  }
  if (minutes % 1440 === 0) {
    return { unit: 'day', count: minutes / 1440 }
  }
  return { unit: 'hour', count: Math.round((minutes / 60) * 10) / 10 }
}

const parseKimiCode = (body: unknown): QuotaOutcome => {
  if (!isObject(body)) {
    return unexpected()
  }
  const windows: QuotaWindow[] = []
  if (Array.isArray(body.limits)) {
    for (const item of body.limits) {
      if (!isObject(item) || !isObject(item.window)) {
        continue
      }
      const perUnit = KIMI_UNIT_MINUTES[String(item.window.timeUnit)]
      const duration = finite(item.window.duration)
      const length = perUnit && duration ? windowFromMinutes(duration * perUnit) : undefined
      const remaining = kimiRemaining(item.detail)
      if (length && remaining) {
        windows.push({ ...length, ...remaining })
      }
    }
  }
  const total = kimiRemaining(body.usage)
  if (total) {
    windows.push({ unit: 'cycle', count: 1, ...total })
  }
  if (!windows.length) {
    return unexpected()
  }
  return { ok: true, result: { type: 'plan', windows: sortWindows(windows) } }
}

/**
 * MiniMax Token Plan / M Plan：{ model_remains: [{ current_interval_used_percent, current_interval_total_percent, end_time,
 * current_weekly_used_percent, current_weekly_total_percent, weekly_end_time, current_interval_status,
 * current_weekly_status }], base_resp: { status_code } }。
 * 百分比是带百分号的字符串（"8%"、"100%"，国内站和国际站文档都是这样，见 platform.minimax.io/docs/m-plan/usage-rules）；
 * status 3 表示这个窗口不限量（例如只有每周额度的 Scale 套餐）；status_code 1016 Key 无效，1003 这把 Key 不能查（按量付费的 Key）
 */
const parseMinimax = (body: unknown): QuotaOutcome => {
  if (!isObject(body)) {
    return unexpected()
  }
  const base = isObject(body.base_resp) ? body.base_resp : undefined
  const code = base ? toNumber(base.status_code) : 0
  if (code !== 0) {
    const message = base && typeof base.status_msg === 'string' ? base.status_msg : undefined
    if (code === 1016 || code === 1004) {
      return fail('invalid-key', message)
    }
    if (code === 1003) {
      return fail('no-plan', message)
    }
    return fail('error', message)
  }
  const remains = Array.isArray(body.model_remains) ? body.model_remains.filter(isObject) : []
  const pool = remains.find((item) => item.model_name === 'general') ?? remains[0]
  if (!pool) {
    return fail('no-plan')
  }
  const windows: QuotaWindow[] = []
  const add = (
    unit: QuotaWindow['unit'],
    count: number,
    usedValue: unknown,
    totalValue: unknown,
    status: unknown,
    end: unknown
  ) => {
    const used = finitePercent(usedValue)
    if (used === undefined || toNumber(status) === 3) {
      return
    }
    // 总额度一般是 100%；不是时按总额度折算剩余
    const total = finitePercent(totalValue)
    const remaining = total !== undefined && total > 0 ? ((total - used) / total) * 100 : 100 - used
    windows.push({
      unit,
      count,
      remainingPercent: clampPercent(remaining),
      resetAt: finite(end),
    })
  }
  add(
    'hour',
    5,
    pool.current_interval_used_percent,
    pool.current_interval_total_percent,
    pool.current_interval_status,
    pool.end_time
  )
  add(
    'week',
    1,
    pool.current_weekly_used_percent,
    pool.current_weekly_total_percent,
    pool.current_weekly_status,
    pool.weekly_end_time
  )
  if (!windows.length) {
    return unexpected()
  }
  return { ok: true, result: { type: 'plan', windows } }
}

const WINDOW_ORDER: QuotaWindow['unit'][] = ['hour', 'day', 'week', 'month', 'cycle']

const windowMinutes = (window: QuotaWindow) =>
  window.unit === 'hour'
    ? window.count * 60
    : window.unit === 'day'
      ? window.count * 1440
      : window.unit === 'week'
        ? window.count * 10080
        : window.unit === 'month'
          ? window.count * 43200
          : Number.POSITIVE_INFINITY

/** 短的窗口在前：5 小时、本周、本月、整个周期 */
const sortWindows = (windows: QuotaWindow[]) =>
  [...windows].sort(
    (a, b) =>
      windowMinutes(a) - windowMinutes(b) ||
      WINDOW_ORDER.indexOf(a.unit) - WINDOW_ORDER.indexOf(b.unit)
  )

/**
 * 解析一次查询的结果。status 是 HTTP 状态码，body 是解析好的 JSON（不是 JSON 时传原文字符串）
 */
export const parseQuota = (target: QuotaTarget, status: number, body: unknown): QuotaOutcome => {
  if (status === 401 || status === 403) {
    return fail('invalid-key', errorMessage(body))
  }
  if (status === 404 && target.provider === 'siliconflow') {
    return fail('unsupported', errorMessage(body))
  }
  if (status < 200 || status >= 300) {
    return fail('error', errorMessage(body) ?? `HTTP ${status}`)
  }
  switch (target.provider) {
    case 'moonshot':
      return parseMoonshot(target.region, body)
    case 'siliconflow':
      return parseSiliconflow(target.region, body)
    case 'stepfun':
      return parseStepfun(target.region, body)
    case 'openrouter':
      return parseOpenrouter(body)
    case 'zhipu':
      return parseZhipu(body)
    case 'kimi-code':
      return parseKimiCode(body)
    case 'minimax':
      return parseMinimax(body)
  }
}

/** 响应原文转成 parseQuota 要的 body：是 JSON 就解析，不是就原样返回 */
export const parseBody = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** 拼请求、发请求、解析：fetch 由调用方给（网页的 fetch、电脑端主进程的 net.fetch） */
export const fetchQuota = async (
  target: QuotaTarget,
  key: string,
  fetchImpl: (
    url: string,
    init: { headers: Record<string, string>; signal?: AbortSignal }
  ) => Promise<{
    status: number
    text(): Promise<string>
  }>,
  timeoutMs = 15_000
): Promise<QuotaOutcome> => {
  const { url, headers } = quotaRequest(target, key)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, { headers, signal: controller.signal })
    return parseQuota(target, response.status, parseBody(await response.text()))
  } catch (error) {
    return fail('network', error instanceof Error ? error.message : String(error))
  } finally {
    clearTimeout(timer)
  }
}

// ── 认出 DSH 里的第三方模型是哪一家 ─────────────────────

/**
 * DSH（pi-ai 目录）自带的提供方：路由名 → 默认接口地址和找 Key 用的环境变量名。
 * 只列能查额度的几家；来自 @deepseek-ai/dsh-llm-pi-ai 的 provider-data.generated.ts（0.3.0-rc.4）
 */
export const DSH_CATALOG: Readonly<Record<string, { baseURL: string; env: readonly string[] }>> = {
  moonshotai: { baseURL: 'https://api.moonshot.ai/v1', env: ['MOONSHOT_API_KEY'] },
  'moonshotai-cn': { baseURL: 'https://api.moonshot.cn/v1', env: ['MOONSHOT_API_KEY'] },
  'kimi-coding': { baseURL: 'https://api.kimi.com/coding/v1', env: ['KIMI_API_KEY'] },
  minimax: { baseURL: 'https://api.minimax.io/anthropic', env: ['MINIMAX_API_KEY'] },
  'minimax-cn': { baseURL: 'https://api.minimaxi.com/anthropic', env: ['MINIMAX_CN_API_KEY'] },
  openrouter: { baseURL: 'https://openrouter.ai/api/v1', env: ['OPENROUTER_API_KEY'] },
  zai: { baseURL: 'https://api.z.ai/api/coding/paas/v4', env: ['ZAI_API_KEY'] },
  'zai-coding-cn': {
    baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4',
    env: ['ZAI_CODING_CN_API_KEY'],
  },
}

const HOSTS: Record<string, QuotaTarget> = {
  'api.moonshot.cn': { provider: 'moonshot', region: 'cn' },
  'api.moonshot.ai': { provider: 'moonshot', region: 'intl' },
  'api.siliconflow.cn': { provider: 'siliconflow', region: 'cn' },
  'api.stepfun.com': { provider: 'stepfun', region: 'cn' },
  'api.stepfun.ai': { provider: 'stepfun', region: 'intl' },
  'openrouter.ai': { provider: 'openrouter', region: 'intl' },
  'open.bigmodel.cn': { provider: 'zhipu', region: 'cn' },
  'dev.bigmodel.cn': { provider: 'zhipu', region: 'cn' },
  'api.z.ai': { provider: 'zhipu', region: 'intl' },
  'api.kimi.com': { provider: 'kimi-code', region: 'cn' },
  'api.kimi.ai': { provider: 'kimi-code', region: 'intl' },
  'api.minimaxi.com': { provider: 'minimax', region: 'cn' },
  'api.minimax.cn': { provider: 'minimax', region: 'cn' },
  'api.minimax.io': { provider: 'minimax', region: 'intl' },
}

/**
 * DSH 里一个模型提供方（路由名 + 可能改过的接口地址）对应哪一家的额度查询；认不出时返回 undefined。
 * 接口地址没写时用 DSH 自带目录里的默认地址
 */
export const detectQuotaTarget = (route: string, baseURL?: string): QuotaTarget | undefined => {
  const address = baseURL?.trim() || DSH_CATALOG[route]?.baseURL
  if (!address) {
    return undefined
  }
  let host: string
  try {
    host = new URL(address).hostname.toLowerCase()
  } catch {
    return undefined
  }
  const target = HOSTS[host]
  return target ? { ...target } : undefined
}
