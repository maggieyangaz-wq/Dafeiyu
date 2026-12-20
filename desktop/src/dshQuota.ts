/**
 * 其他平台额度（电脑端）：读 DSH 里已加的第三方模型（DSH 设置 → 模型），认出能查额度的几家、找到它们的 Key，
 * 在主进程里定时查询（不受网页跨域限制；Key 不交给页面），结果交给页面，也通过远程操控交给配对的手机。
 * 不依赖 Electron，单元测试用普通 Node.js 运行。
 *
 * DSH 0.3 把模型提供方写在 $DSH_HOME/profiles/<profile>/cordis.patch.yml（大肥鱼启动的是 dsh web，profile 是 web），
 * $DSH_HOME/cordis.patch.yml 在它之上：
 *
 *   - id: llm-pi-ai
 *     config:
 *       providers:
 *         moonshotai-cn: { apiKeyEnv: MOONSHOT_API_KEY }        # DSH 自带的提供方：地址来自目录
 *         my-gateway: { apiKeyEnv: GW_KEY, baseURL: https://…, api: openai-completions, models: […] }
 *
 * 后面的层写 providers 时整个替换前面的；@deepseek-ai/dsh-llm-pi-ai/provider 条目（config.provider 是路由名）是追加的。
 * Key 在 $DSH_HOME/.credentials.yaml：refs.<apiKeyEnv>，或登录得到的 records['llm-pi-ai/<路由名>'].key；
 * 没写 apiKeyEnv 的自带提供方按目录里的环境变量名找；存储之后是启动环境和 $DSH_HOME/.env（与 DSH 的顺序相同）。
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { load } from 'js-yaml'
import type { DshQuotaItem, DshQuotaSnapshot } from '../../src/platform/desktopApi.js'
import {
  detectQuotaTarget,
  DSH_CATALOG,
  fetchQuota,
  type QuotaTarget,
} from '../../src/services/quota/providers.js'

const PI_AI = '@deepseek-ai/dsh-llm-pi-ai'
const PI_AI_PROVIDER = '@deepseek-ai/dsh-llm-pi-ai/provider'
/** 大肥鱼用 dsh web 启动 DSH */
const PROFILE = 'web'

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

type Route = { route: string; displayName?: string; baseURL?: string; apiKeyEnv?: string }

/** 一个提供方：能查额度的那几家，带上找到的 Key（只在主进程里用） */
export type DshQuotaRoute = Route & { target: QuotaTarget; key: string }

const readYaml = async (file: string): Promise<unknown> => {
  let source: string
  try {
    source = await readFile(file, 'utf8')
  } catch {
    return undefined
  }
  try {
    return load(source)
  } catch {
    // 格式坏了的文件 DSH 自己也不会用；不报错，当作没有
    return undefined
  }
}

const toRoute = (route: string, profile: unknown): Route => {
  const fields = isObject(profile) ? profile : {}
  return {
    route,
    displayName: text(fields.displayName),
    baseURL: text(fields.baseURL),
    apiKeyEnv: text(fields.apiKeyEnv),
  }
}

/** 一层 patch 里的提供方：providers 字典（替换前面层的）和 provider 条目（追加） */
const collect = (
  node: unknown,
  found: { dict?: Map<string, Route>; entries: Map<string, Route> },
  depth = 0
) => {
  if (depth > 16) {
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collect(item, found, depth + 1)
    }
    return
  }
  if (!isObject(node)) {
    return
  }
  const config = isObject(node.config) ? node.config : undefined
  const id = typeof node.id === 'string' ? node.id : ''
  if (config && isObject(config.providers) && (node.name === PI_AI || id === 'llm-pi-ai')) {
    const dict = new Map<string, Route>()
    for (const [route, profile] of Object.entries(config.providers)) {
      dict.set(route, toRoute(route, profile))
    }
    found.dict = dict
  } else if (config && node.name === PI_AI_PROVIDER && text(config.provider)) {
    const route = text(config.provider) as string
    found.entries.set(route, toRoute(route, config))
  }
  for (const value of Object.values(node)) {
    collect(value, found, depth + 1)
  }
}

/** $DSH_HOME/.env：KEY=VALUE，可以带 export 和引号，# 开头是注释 */
export const parseDotenv = (source: string) => {
  const values: Record<string, string> = {}
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim()
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match || line.startsWith('#')) {
      continue
    }
    let value = match[2].trim()
    const quote = value[0]
    if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length >= 2) {
      value = value.slice(1, -1)
    } else {
      value = value.replace(/\s+#.*$/, '')
    }
    values[match[1]] = value
  }
  return values
}

/**
 * DSH 里已加的、能查额度的第三方模型提供方和它们的 Key。
 * 同一家、同一把 Key 只留一个（例如同一个 Kimi Key 用 OpenAI 和 Anthropic 两种协议各加了一次）；没找到 Key 的不列出。
 */
export const readDshQuotaRoutes = async (
  homeDir: string,
  env: Record<string, string | undefined> = process.env
): Promise<DshQuotaRoute[]> => {
  const found: { dict?: Map<string, Route>; entries: Map<string, Route> } = { entries: new Map() }
  for (const file of [
    join(homeDir, 'profiles', PROFILE, 'cordis.patch.yml'),
    join(homeDir, 'cordis.patch.yml'),
  ]) {
    collect(await readYaml(file), found)
  }
  const routes = new Map(found.dict ?? [])
  for (const [route, entry] of found.entries) {
    routes.set(route, entry)
  }
  if (!routes.size) {
    return []
  }
  const credentials = await readYaml(join(homeDir, '.credentials.yaml'))
  const refs = isObject(credentials) && isObject(credentials.refs) ? credentials.refs : {}
  const records = isObject(credentials) && isObject(credentials.records) ? credentials.records : {}
  const dotenv = parseDotenv(await readFile(join(homeDir, '.env'), 'utf8').catch(() => ''))
  const lookup = (name: string) => text(refs[name]) ?? text(env[name]) ?? text(dotenv[name])

  const result: DshQuotaRoute[] = []
  const seen = new Set<string>()
  for (const route of routes.values()) {
    const target = detectQuotaTarget(route.route, route.baseURL)
    if (!target) {
      continue
    }
    const record = records[`llm-pi-ai/${route.route}`]
    const key =
      (route.apiKeyEnv ? lookup(route.apiKeyEnv) : undefined) ??
      (isObject(record) && record.kind === 'api-key' ? text(record.key) : undefined) ??
      (route.apiKeyEnv
        ? undefined
        : (DSH_CATALOG[route.route]?.env ?? []).map(lookup).find(Boolean))
    if (!key) {
      continue
    }
    const fingerprint = `${target.provider}:${target.region}:${createHash('sha256').update(key).digest('hex')}`
    if (seen.has(fingerprint)) {
      continue
    }
    seen.add(fingerprint)
    result.push({ ...route, target, key })
  }
  return result
}

type FetchLike = Parameters<typeof fetchQuota>[2]

/** 查 DSH 里所有能查的提供方：每次重新读配置，用当时的 Key（DSH 里加了、删了、换了 Key 都会跟着变） */
export const queryDshQuotas = async (
  homeDir: string,
  fetchImpl: FetchLike,
  env?: Record<string, string | undefined>
): Promise<DshQuotaItem[]> =>
  Promise.all(
    (await readDshQuotaRoutes(homeDir, env)).map(
      async (route): Promise<DshQuotaItem> => ({
        route: route.route,
        ...(route.displayName ? { displayName: route.displayName } : {}),
        provider: route.target.provider,
        region: route.target.region,
        outcome: await fetchQuota(route.target, route.key, fetchImpl),
      })
    )
  )

/** 定时查询的间隔：额度在 DSH 里用掉，开着大肥鱼时（包括只在托盘里）每 5 分钟查一次 */
export const QUOTA_INTERVAL = 5 * 60_000

/**
 * 主进程里的额度：定时查，页面要时立刻查；查完交给页面和远程操控（手机从中转拿到电脑最近一次的结果）。
 * 同一时间只查一次，查询中再要就等这一次的结果
 */
const noop = () => {}

export class DshQuotaMonitor {
  private current: DshQuotaSnapshot | null = null
  private inflight: Promise<DshQuotaSnapshot> | null = null
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly options: {
      home(): string
      fetch: FetchLike
      changed(snapshot: DshQuotaSnapshot): void
      env?: Record<string, string | undefined>
      intervalMs?: number
      now?(): number
    }
  ) {}

  snapshot(): DshQuotaSnapshot | null {
    return this.current
  }

  refresh(): Promise<DshQuotaSnapshot> {
    this.inflight ??= (async () => {
      try {
        const items = await queryDshQuotas(
          this.options.home(),
          this.options.fetch,
          this.options.env
        )
        const snapshot = { updatedAt: this.options.now?.() ?? Date.now(), items }
        this.current = snapshot
        this.options.changed(snapshot)
        return snapshot
      } finally {
        this.inflight = null
      }
    })()
    return this.inflight
  }

  start() {
    void this.stop()
    void this.refresh().catch(() => {})
    this.timer = setInterval(
      () => void this.refresh().catch(() => {}),
      this.options.intervalMs ?? QUOTA_INTERVAL
    )
    this.timer.unref?.()
  }

  /** 停止定时查询。停止前已经开始的那次查询会照常查完并通知；返回的 Promise 等它结束 */
  stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    return this.inflight ? this.inflight.then(noop, noop) : Promise.resolve()
  }
}
