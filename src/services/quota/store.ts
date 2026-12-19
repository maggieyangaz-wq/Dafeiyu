import { CapacitorHttp } from '@capacitor/core'
import { create } from 'zustand'
import type { DshQuotaSource } from '../../platform/desktopApi.js'
import { getDesktopApi, getPlatform } from '../../platform/index.js'
import { createId } from '../../utils/id.js'
import { quotaEntries, type ManualQuota, type QuotaEntry, type QuotaEntryState } from './entries.js'
import { CORS_BLOCKED } from './format.js'
import {
  fetchQuota,
  isQuotaTarget,
  needsNativeRequest,
  parseBody,
  parseQuota,
  quotaRequest,
  type QuotaOutcome,
  type QuotaTarget,
} from './providers.js'

/**
 * 其他平台额度：DSH 里已加的第三方模型（Windows / Mac，主进程读 DSH 的设置，Key 不经过页面）
 * 和设置里手动添加的 Key（存 localStorage，只在本机）。
 *
 * 查询：电脑端都交给主进程（不受跨域限制）；安卓用原生请求；iOS / 网页用 fetch，
 * 不允许网页直连的平台（Kimi Code、阶跃星辰国际站）在网页里不查。
 */
const STORAGE_KEY = 'dafeiyu:quota-keys'

type QuotaState = {
  manual: ManualQuota[]
  dsh: DshQuotaSource[]
  results: Record<string, QuotaEntryState>
  /** 上一次刷新完成的时间 */
  updatedAt: number
}

const readManual = (): ManualQuota[] => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(saved)
      ? saved.filter(
          (item): item is ManualQuota =>
            isQuotaTarget(item) &&
            typeof (item as ManualQuota).id === 'string' &&
            typeof (item as ManualQuota).key === 'string'
        )
      : []
  } catch {
    return []
  }
}

const writeManual = (manual: ManualQuota[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(manual))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

export const useQuota = create<QuotaState>(() => ({
  manual: readManual(),
  dsh: [],
  results: {},
  updatedAt: 0,
}))

export const selectQuotaEntries = (state: QuotaState) => quotaEntries(state.dsh, state.manual)

/** 安卓：用原生请求，不受跨域限制 */
const nativeQuota = async (target: QuotaTarget, key: string): Promise<QuotaOutcome> => {
  const { url, headers } = quotaRequest(target, key)
  try {
    const response = await CapacitorHttp.get({
      url,
      headers,
      responseType: 'text',
      connectTimeout: 15_000,
      readTimeout: 15_000,
    })
    const body: unknown =
      typeof response.data === 'string' ? parseBody(response.data) : response.data
    return parseQuota(target, response.status, body)
  } catch (error) {
    return {
      ok: false,
      reason: 'network',
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}

const queryTarget = (target: QuotaTarget, key: string): Promise<QuotaOutcome> => {
  const desktop = getDesktopApi()?.quota
  if (desktop) {
    return desktop.query({ target, key })
  }
  if (getPlatform() === 'android') {
    return nativeQuota(target, key)
  }
  if (needsNativeRequest(target)) {
    return Promise.resolve({ ok: false, reason: 'unsupported', detail: CORS_BLOCKED })
  }
  return fetchQuota(target, key, (url, init) =>
    fetch(url, { headers: init.headers, signal: init.signal, cache: 'no-store' })
  )
}

const queryEntry = (entry: QuotaEntry): Promise<QuotaOutcome> => {
  if (entry.source === 'dsh') {
    const desktop = getDesktopApi()?.quota
    return desktop && entry.route
      ? desktop.query({ route: entry.route })
      : Promise.resolve({ ok: false, reason: 'error' })
  }
  const manual = useQuota.getState().manual.find((item) => `manual:${item.id}` === entry.id)
  return manual ? queryTarget(manual, manual.key) : Promise.resolve({ ok: false, reason: 'error' })
}

/** 电脑端：重新读 DSH 里已加的第三方模型；读不了时保留上一次的列表 */
const loadDshSources = async () => {
  const desktop = getDesktopApi()?.quota
  if (!desktop) {
    return []
  }
  try {
    return await desktop.dshSources()
  } catch {
    return useQuota.getState().dsh
  }
}

/** 两次自动刷新的最短间隔；手动刷新不受限制 */
const AUTO_REFRESH_INTERVAL = 5_000
let inflight: Promise<void> | null = null

const setResult = (id: string, outcome: QuotaOutcome) =>
  useQuota.setState((state) => ({
    results: { ...state.results, [id]: { status: 'done', outcome, updatedAt: Date.now() } },
  }))

/** 刷新全部：电脑端先重新读 DSH 的设置（DSH 里加了、删了、换了 Key 都会跟着变），再逐个查询 */
export const refreshQuotas = (options: { auto?: boolean } = {}): Promise<void> => {
  if (inflight) {
    return inflight
  }
  if (options.auto && Date.now() - useQuota.getState().updatedAt < AUTO_REFRESH_INTERVAL) {
    return Promise.resolve()
  }
  inflight = (async () => {
    try {
      const dsh = await loadDshSources()
      const entries = quotaEntries(dsh, useQuota.getState().manual)
      useQuota.setState((state) => ({
        dsh,
        // 只留现在还在的；刷新中保留上一次的结果
        results: Object.fromEntries(
          entries.map((entry) => [
            entry.id,
            { ...(state.results[entry.id] ?? { updatedAt: 0 }), status: 'loading' as const },
          ])
        ),
      }))
      await Promise.all(
        entries.map(async (entry) => {
          const outcome = await queryEntry(entry).catch(
            (error: unknown): QuotaOutcome => ({
              ok: false,
              reason: 'error',
              detail: error instanceof Error ? error.message : String(error),
            })
          )
          if (useQuota.getState().results[entry.id]) {
            setResult(entry.id, outcome)
          }
        })
      )
    } finally {
      useQuota.setState({ updatedAt: Date.now() })
      inflight = null
    }
  })()
  return inflight
}

/** 这个平台在当前设备上能不能手动添加（网页里不能直连的平台不能加） */
export const canAddQuota = (target: QuotaTarget) =>
  getDesktopApi()?.quota !== undefined || getPlatform() === 'android' || !needsNativeRequest(target)

/**
 * 手动添加：先查一次，查得到才保存（Key 不对、这把 Key 没有可查的额度时不保存，返回原因）。
 * 同一个平台的同一把 Key 不重复添加
 */
export const addManualQuota = async (
  target: QuotaTarget,
  rawKey: string
): Promise<QuotaOutcome | { ok: false; reason: 'duplicate' }> => {
  const key = rawKey.trim()
  const exists = useQuota
    .getState()
    .manual.some(
      (item) =>
        item.provider === target.provider && item.region === target.region && item.key === key
    )
  if (exists) {
    return { ok: false, reason: 'duplicate' }
  }
  const outcome = await queryTarget(target, key)
  if (outcome.ok) {
    const item: ManualQuota = {
      id: createId(),
      provider: target.provider,
      region: target.region,
      key,
    }
    const manual = [...useQuota.getState().manual, item]
    writeManual(manual)
    useQuota.setState({ manual })
    setResult(`manual:${item.id}`, outcome)
  }
  return outcome
}

export const removeManualQuota = (entryId: string) => {
  const manual = useQuota.getState().manual.filter((item) => `manual:${item.id}` !== entryId)
  writeManual(manual)
  useQuota.setState((state) => ({
    manual,
    results: Object.fromEntries(Object.entries(state.results).filter(([id]) => id !== entryId)),
  }))
}

/** 刷新周期：额度在别处（DSH、其他工具）用掉，页面开着时每 5 分钟查一次 */
const PERIODIC_REFRESH = 5 * 60_000

/**
 * 自动刷新：启动时、回到前台（距上次超过一分钟）时、页面开着时每 5 分钟。返回取消订阅的函数
 */
export const bindQuotaRefresh = () => {
  void refreshQuotas()
  const onVisibilityChange = () => {
    if (
      document.visibilityState === 'visible' &&
      Date.now() - useQuota.getState().updatedAt > 60_000
    ) {
      void refreshQuotas({ auto: true })
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  const timer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      void refreshQuotas({ auto: true })
    }
  }, PERIODIC_REFRESH)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    clearInterval(timer)
  }
}
