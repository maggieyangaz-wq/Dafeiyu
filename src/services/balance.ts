import { create } from 'zustand'
import { API_ORIGIN, ApiError, request } from './api/client.js'
import { useSettings } from './settings.js'
import type { BalanceInfo } from './balanceFormat.js'

export { formatBalances, type BalanceInfo } from './balanceFormat.js'

type BalanceResponse = { is_available: boolean; balance_infos: BalanceInfo[] }

type BalanceState = {
  status: 'idle' | 'loading' | 'ok' | 'error'
  /** 当前账户是否有余额可供 API 调用 */
  available: boolean
  infos: BalanceInfo[]
  /** 失败时的 HTTP 状态码（401 表示 API Key 无效），网络失败时缺省 */
  errorStatus?: number
  updatedAt: number
}

export const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

export const useBalance = create<BalanceState>(() => ({
  status: 'idle',
  available: true,
  infos: [],
  updatedAt: 0,
}))

/** 两次自动刷新的最短间隔；手动刷新不受限制 */
const AUTO_REFRESH_INTERVAL = 5_000
let inflight: { key: string; promise: Promise<void> } | null = null

const isBalanceResponse = (value: unknown): value is BalanceResponse =>
  typeof value === 'object' &&
  value !== null &&
  Array.isArray((value as BalanceResponse).balance_infos)

/** 查询 DeepSeek 账户余额（与对话使用同一个 API Key，请求不产生费用） */
export const refreshBalance = (options: { auto?: boolean } = {}): Promise<void> => {
  const apiKey = useSettings.getState().apiKey
  if (!apiKey) {
    useBalance.setState({ status: 'idle', infos: [], available: true, errorStatus: undefined })
    return Promise.resolve()
  }
  if (inflight?.key === apiKey) {
    return inflight.promise
  }
  const { updatedAt, status } = useBalance.getState()
  if (options.auto && status === 'ok' && Date.now() - updatedAt < AUTO_REFRESH_INTERVAL) {
    return Promise.resolve()
  }
  useBalance.setState({ status: 'loading' })
  const promise = (async () => {
    try {
      const response = await request(`${API_ORIGIN}/user/balance`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      })
      const body: unknown = await response.json()
      if (useSettings.getState().apiKey !== apiKey) {
        return
      }
      if (!isBalanceResponse(body)) {
        throw new ApiError('protocol', 'unexpected balance response')
      }
      useBalance.setState({
        status: 'ok',
        available: body.is_available !== false,
        infos: body.balance_infos,
        errorStatus: undefined,
        updatedAt: Date.now(),
      })
    } catch (error) {
      if (useSettings.getState().apiKey !== apiKey) {
        return
      }
      useBalance.setState({
        status: 'error',
        errorStatus: error instanceof ApiError ? error.status : undefined,
        updatedAt: Date.now(),
      })
    } finally {
      if (inflight?.key === apiKey) {
        inflight = null
      }
    }
  })()
  inflight = { key: apiKey, promise }
  return promise
}

/**
 * 自动刷新：启动时、API Key 变化时、回到前台（距上次超过一分钟）时。
 * 对话和智能体任务结束后由调用方触发。返回取消订阅的函数。
 */
export const bindBalanceRefresh = () => {
  void refreshBalance()
  const unsubscribe = useSettings.subscribe((state, previous) => {
    if (state.apiKey !== previous.apiKey) {
      void refreshBalance()
    }
  })
  const onVisibilityChange = () => {
    if (
      document.visibilityState === 'visible' &&
      Date.now() - useBalance.getState().updatedAt > 60_000
    ) {
      void refreshBalance({ auto: true })
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  return () => {
    unsubscribe()
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
