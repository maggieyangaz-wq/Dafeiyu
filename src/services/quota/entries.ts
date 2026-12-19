/**
 * 其他平台额度的列表：DSH 里已加的（电脑端）和手动添加的。
 * 只引用类型，Node 可以直接去掉类型后运行（单元测试用）
 */
import type { DshQuotaSource } from '../../platform/desktopApi.js'
import type { QuotaOutcome, QuotaTarget } from './providers.js'

/** 手动添加的一项：Key 只存在本机（localStorage） */
export type ManualQuota = QuotaTarget & { id: string; key: string }

export type QuotaEntry = {
  /** dsh:<路由名> 或 manual:<id> */
  id: string
  source: 'dsh' | 'manual'
  target: QuotaTarget
  /** DSH 里的提供方 ID 和显示名称 */
  route?: string
  displayName?: string
}

export type QuotaEntryState = {
  status: 'loading' | 'done'
  /** 最近一次的结果；刷新中保留上一次的结果 */
  outcome?: QuotaOutcome
  updatedAt: number
}

/** DSH 里的在前（按 DSH 设置里的顺序），手动添加的在后 */
export const quotaEntries = (
  dsh: readonly DshQuotaSource[],
  manual: readonly ManualQuota[]
): QuotaEntry[] => [
  ...dsh.map(
    (source): QuotaEntry => ({
      id: `dsh:${source.route}`,
      source: 'dsh',
      target: { provider: source.provider, region: source.region },
      route: source.route,
      displayName: source.displayName,
    })
  ),
  ...manual.map(
    (item): QuotaEntry => ({
      id: `manual:${item.id}`,
      source: 'manual',
      target: { provider: item.provider, region: item.region },
    })
  ),
]
