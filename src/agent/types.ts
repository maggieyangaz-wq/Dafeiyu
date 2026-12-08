/** 智能体模式（参考 DeepSeek Harness 的工具式 agent 设计）的数据结构 */

export type AgentModel = 'deepseek-flash' | 'deepseek-v4-pro'
export type ReasoningEffort = 'off' | 'low' | 'high' | 'max'

export type TodoStatus = 'pending' | 'in_progress' | 'completed'
export type TodoItem = { content: string; status: TodoStatus }

export type AgentThinkingBlock = {
  type: 'thinking'
  thinking: string
  signature?: string
  startedAt?: number
  endedAt?: number
}
export type AgentTextBlock = { type: 'text'; text: string }
export type AgentToolUseBlock = {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
  /** 流式接收中的参数 JSON */
  partialJson?: string
}
export type AgentBlock = AgentThinkingBlock | AgentTextBlock | AgentToolUseBlock

export type ToolResultStatus = 'running' | 'awaiting-approval' | 'done' | 'error' | 'denied'

export type AgentToolResult = {
  toolUseId: string
  name: string
  status: ToolResultStatus
  output: string
  isError: boolean
  startedAt: number
  endedAt?: number
}

/** 一次模型请求的回复 */
export type AgentStep = {
  id: string
  blocks: AgentBlock[]
  stopReason?: string
  inputTokens?: number
  outputTokens?: number
}

export type AgentTurnStatus = 'running' | 'done' | 'stopped' | 'error'

/** 用户的一条任务及智能体为它执行的多步回复 */
export type AgentTurn = {
  id: string
  userText: string
  createdAt: number
  steps: AgentStep[]
  results: Record<string, AgentToolResult>
  status: AgentTurnStatus
  error?: string
  /** 401 等需要用户处理 API Key 的错误 */
  errorStatus?: number
}

export type WorkspaceRef = { kind: 'virtual' } | { kind: 'local'; path: string }

export type AgentSession = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  turns: AgentTurn[]
  todos: TodoItem[]
}

export type AgentSessionSummary = Pick<AgentSession, 'id' | 'title' | 'createdAt' | 'updatedAt'>

/** 需要用户批准的工具调用 */
export type PendingApproval = {
  sessionId: string
  toolUseId: string
  name: string
  summary: string
  detail: string
}
