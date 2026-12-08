/** 智能体模式（参考 DeepSeek Harness 的工具式 agent 设计）的数据结构 */
import type { ServerToolBlock, TextCitation } from '../services/api/types.js'
import type { FileAttachment } from '../services/chat/types.js'

export type AgentModel = 'deepseek-flash' | 'deepseek-v4-pro'

/** 按 DeepSeek 文档，只有 deepseek-flash 支持图片输入，deepseek-v4-pro 不支持 */
export const modelSupportsImages = (model: AgentModel) => model === 'deepseek-flash'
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
export type AgentTextBlock = { type: 'text'; text: string; citations?: TextCitation[] }
export type AgentToolUseBlock = {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
  /** 流式接收中的参数 JSON */
  partialJson?: string
}
/** 服务端联网工具（搜索、阅读网页）的调用与结果，按协议原样保存，当前任务内原样回传 */
export type AgentServerToolBlock = ServerToolBlock
export type AgentBlock = AgentThinkingBlock | AgentTextBlock | AgentToolUseBlock | AgentServerToolBlock

/**
 * 任务附件：与对话相同，经 Files API 上传后按 file_id 引用；原件按 id 存在智能体数据库，
 * 用于缩略图、打开查看以及 file_id 失效时补传。
 */
export type AgentAttachment = FileAttachment

/** 主模型不能看图时，备用看图模型对一张图片的识别结果，按附件 id 保存在任务上 */
export type ImageNote = {
  model: AgentModel
  status: 'running' | 'done' | 'error'
  text: string
  error?: string
  startedAt: number
  endedAt?: number
}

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
  /** 随任务发送的附件；旧记录缺省 */
  files?: AgentAttachment[]
  /** 备用看图模型的识别结果，键为附件 id */
  imageNotes?: Record<string, ImageNote>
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
