import { useMemo } from 'react'
import { create } from 'zustand'
import type { DshQuotaSnapshot } from '../../platform/desktopApi.js'
import { getDesktopApi } from '../../platform/index.js'
import { refreshRemote, useRemote } from '../remote.js'
import { parseQuotaSnapshot } from './providers.js'

/**
 * 其他平台额度：只显示 DSH 里已添加的第三方模型。
 *   - Windows / Mac：电脑端主进程读 DSH 的设置和 Key、每 5 分钟查一次（Key 不交给页面），页面拿结果
 *   - 手机 / 网页版：电脑把结果随 DSH 状态发给中转，手机从当前配对的电脑那里拿（中转保存最近一次的）
 */

// 1.11.0 可以手动添加 Key（存在这里）；现在只显示 DSH 里的模型，旧的 Key 删掉
try {
  localStorage.removeItem('dafeiyu:quota-keys')
} catch {
  // 存储不可用时没什么可删的
}

type QuotaState = {
  /** 电脑端：主进程最近一次的结果 */
  snapshot: DshQuotaSnapshot | null
  loading: boolean
}

export const useQuota = create<QuotaState>(() => ({ snapshot: null, loading: false }))

const desktopQuota = () => getDesktopApi()?.quota

export type QuotaView = {
  snapshot: DshQuotaSnapshot | null
  loading: boolean
  /** 手机 / 网页版：额度来自哪台配对的电脑；电脑端为 undefined */
  pc?: string
  /** 手机 / 网页版：还没和电脑配对 */
  unpaired: boolean
  /** 能不能刷新 */
  canRefresh: boolean
}

/** 页面上显示的额度：电脑端是自己的，手机 / 网页版是当前配对的电脑同步来的 */
export const useQuotaView = (): QuotaView => {
  const own = useQuota()
  const pairing = useRemote((state) => state.pairing)
  const remoteQuotas = useRemote((state) => state.status?.dsh?.quotas)
  const pcName = useRemote((state) => state.status?.pcName)
  const remoteLoading = useRemote((state) => state.loading)
  const remoteSnapshot = useMemo(() => parseQuotaSnapshot(remoteQuotas), [remoteQuotas])
  if (desktopQuota()) {
    return { snapshot: own.snapshot, loading: own.loading, unpaired: false, canRefresh: true }
  }
  if (getDesktopApi()) {
    // 老版本的电脑端程序没有额度接口
    return { snapshot: null, loading: false, unpaired: false, canRefresh: false }
  }
  return {
    snapshot: pairing ? remoteSnapshot : null,
    loading: remoteLoading,
    pc: pairing ? (pcName ?? pairing.pcName) : undefined,
    unpaired: !pairing,
    canRefresh: Boolean(pairing),
  }
}

let inflight: Promise<void> | null = null

/**
 * 刷新：电脑端让主进程立刻重新读 DSH 的设置并查询；手机 / 网页版重新向中转要当前电脑最近一次的结果
 * （电脑每 5 分钟查一次，手机这边不会让电脑马上去查）
 */
export const refreshQuotas = (): Promise<void> => {
  inflight ??= (async () => {
    try {
      const api = desktopQuota()
      if (api) {
        useQuota.setState({ loading: true })
        try {
          useQuota.setState({ snapshot: await api.refresh() })
        } catch {
          // 查不了时保留上一次的结果
        } finally {
          useQuota.setState({ loading: false })
        }
        return
      }
      if (!getDesktopApi() && useRemote.getState().pairing) {
        await refreshRemote()
      }
    } finally {
      inflight = null
    }
  })()
  return inflight
}

/** 上次刷新的时间：回到前台时距上次超过一分钟才刷新 */
let lastRefresh = 0
const refreshIfStale = () => {
  if (Date.now() - lastRefresh > 60_000) {
    lastRefresh = Date.now()
    void refreshQuotas()
  }
}

/** 手机 / 网页版开着时，多久向中转要一次电脑的最新结果 */
const REMOTE_POLL = 5 * 60_000

/**
 * 自动刷新，返回取消订阅的函数：
 *   - 电脑端：先拿主进程已有的结果，之后主进程每次查完都会通知；回到前台时（距上次超过一分钟）让它再查一次
 *   - 手机 / 网页版：启动时、回到前台时、开着时每 5 分钟向中转要一次
 */
export const bindQuotaRefresh = () => {
  const api = desktopQuota()
  const unsubscribe = api?.onChange((snapshot) => useQuota.setState({ snapshot }))
  if (api) {
    void api
      .snapshot()
      .then((snapshot) => {
        if (snapshot && !useQuota.getState().snapshot) {
          useQuota.setState({ snapshot })
        }
      })
      .catch(() => {})
  } else {
    refreshIfStale()
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      refreshIfStale()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  const timer = api
    ? null
    : setInterval(() => {
        if (document.visibilityState === 'visible') {
          lastRefresh = Date.now()
          void refreshQuotas()
        }
      }, REMOTE_POLL)
  return () => {
    unsubscribe?.()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    if (timer) {
      clearInterval(timer)
    }
  }
}
