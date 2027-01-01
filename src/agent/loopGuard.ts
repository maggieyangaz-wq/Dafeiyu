import type { AgentBlock, AgentToolResult } from './types.js'

/** 同样的操作连着重复这么多遍才算卡住：宁可多花几次请求，也不误停正常的任务 */
export const LOOP_REPEATS = 10
/** 一遍最多包含几步，例如「读文件 → 改文件」来回重复是 2 步 */
const MAX_CYCLE = 4

/** 一步做了什么：每个工具调用的名字、参数和结果。只要有一处不同就算有进展。 */
const fingerprint = (blocks: AgentBlock[], results: Record<string, AgentToolResult>) =>
  JSON.stringify(
    blocks.flatMap((block) => {
      if (block.type === 'tool_use') {
        const result = results[block.id]
        return [[block.name, block.input, result?.isError ?? true, result?.output ?? '']]
      }
      return block.type === 'server_tool_use' ? [[block.name, block.input]] : []
    })
  )

/**
 * 智能体任务没有步数上限，只在原地打转时停下，避免一直消耗余额：
 * 最近的步骤是同样的 1～4 步连着重复了 LOOP_REPEATS 遍，参数和结果都一模一样。
 * 每个任务用一个新的；每做完一步调用一次，返回 true 表示卡住了。
 */
export const createLoopGuard = () => {
  const recent: string[] = []
  return (blocks: AgentBlock[], results: Record<string, AgentToolResult>): boolean => {
    recent.push(fingerprint(blocks, results))
    if (recent.length > MAX_CYCLE * LOOP_REPEATS) {
      recent.shift()
    }
    for (let cycle = 1; cycle <= MAX_CYCLE; cycle++) {
      const tail = recent.slice(-cycle * LOOP_REPEATS)
      if (
        tail.length === cycle * LOOP_REPEATS &&
        tail.every((step, index) => step === tail[index % cycle])
      ) {
        return true
      }
    }
    return false
  }
}
