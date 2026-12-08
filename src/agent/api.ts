import { API_ORIGIN, ApiError, request } from '../services/api/client.js'
import { readServerSentEvents } from '../services/api/sse.js'
import type {
  DeepseekReadUrlTool,
  DeepseekWebSearchTool,
  FileBlockParam,
  ServerToolUseBlockParam,
  TextCitation,
  WebFetchToolResultBlock,
  WebSearchToolResultBlock,
} from '../services/api/types.js'
import type { AgentModel, ReasoningEffort } from './types.js'

/** 智能体请求使用 Anthropic 兼容 Messages 协议的客户端工具调用（与 DeepSeek Harness 相同） */
const MESSAGES_URL = `${API_ORIGIN}/anthropic/v1/messages`
/** 通过 file_id 引用附件时必须携带，与对话相同 */
const FILES_BETA = 'files-api-2025-04-14'

export type WireToolResultContent = { type: 'text'; text: string }

export type WireBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string; signature?: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | {
      type: 'tool_result'
      tool_use_id: string
      content: WireToolResultContent[]
      is_error?: boolean
    }
  /** 用户附件：图片用 image，其余用 document，按 Files API 的 file_id 引用 */
  | FileBlockParam
  /** 服务端联网工具的调用与结果：当前任务内原样回传 */
  | ServerToolUseBlockParam
  | WebSearchToolResultBlock
  | WebFetchToolResultBlock

export type WireMessage = { role: 'user' | 'assistant'; content: WireBlock[] }

export type WireTool = { name: string; description: string; input_schema: Record<string, unknown> }

/** 服务端工具：联网搜索（含边想边搜）与阅读链接，由 DeepSeek 执行，客户端无需处理 */
export type WireServerTool = DeepseekWebSearchTool | DeepseekReadUrlTool

export type AgentRequest = {
  model: AgentModel
  system: string
  messages: WireMessage[]
  tools: (WireTool | WireServerTool)[]
  effort: ReasoningEffort
  maxTokens: number
}

export type AgentStreamEvent =
  | { type: 'message_start'; inputTokens?: number }
  | { type: 'block_start'; index: number; block: Record<string, unknown> }
  | { type: 'text_delta'; index: number; text: string }
  | { type: 'thinking_delta'; index: number; thinking: string }
  | { type: 'signature_delta'; index: number; signature: string }
  | { type: 'input_json_delta'; index: number; partialJson: string }
  | { type: 'citation_delta'; index: number; citation: TextCitation }
  | { type: 'block_stop'; index: number }
  | { type: 'message_delta'; stopReason?: string; outputTokens?: number }
  | { type: 'message_stop' }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 把一条 SSE 数据解析成智能体关心的事件；无法识别的事件返回 null */
export const parseAgentEvent = (payload: unknown): AgentStreamEvent | null => {
  if (!isRecord(payload)) {
    return null
  }
  const index = typeof payload.index === 'number' ? payload.index : -1
  switch (payload.type) {
    case 'message_start': {
      const usage = isRecord(payload.message) && isRecord(payload.message.usage) ? payload.message.usage : {}
      return {
        type: 'message_start',
        inputTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : undefined,
      }
    }
    case 'content_block_start':
      return isRecord(payload.content_block) && index >= 0
        ? { type: 'block_start', index, block: payload.content_block }
        : null
    case 'content_block_delta': {
      const delta = isRecord(payload.delta) ? payload.delta : {}
      if (index < 0) {
        return null
      }
      switch (delta.type) {
        case 'text_delta':
          return typeof delta.text === 'string' ? { type: 'text_delta', index, text: delta.text } : null
        case 'thinking_delta':
          return typeof delta.thinking === 'string'
            ? { type: 'thinking_delta', index, thinking: delta.thinking }
            : null
        case 'signature_delta':
          return typeof delta.signature === 'string'
            ? { type: 'signature_delta', index, signature: delta.signature }
            : null
        case 'input_json_delta':
          return typeof delta.partial_json === 'string'
            ? { type: 'input_json_delta', index, partialJson: delta.partial_json }
            : null
        case 'citations_delta':
          return isRecord(delta.citation) && typeof delta.citation.url === 'string'
            ? { type: 'citation_delta', index, citation: delta.citation as TextCitation }
            : null
        default:
          return null
      }
    }
    case 'content_block_stop':
      return index >= 0 ? { type: 'block_stop', index } : null
    case 'message_delta': {
      const delta = isRecord(payload.delta) ? payload.delta : {}
      const usage = isRecord(payload.usage) ? payload.usage : {}
      return {
        type: 'message_delta',
        stopReason: typeof delta.stop_reason === 'string' ? delta.stop_reason : undefined,
        outputTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : undefined,
      }
    }
    case 'message_stop':
      return { type: 'message_stop' }
    default:
      return null
  }
}

const hasFile = (messages: WireMessage[]) =>
  messages.some((message) =>
    message.content.some((block) => block.type === 'image' || block.type === 'document')
  )

/** 发送一次流式请求，逐个产出事件，收到 message_stop 时结束 */
export async function* streamAgentMessage(
  apiKey: string,
  body: AgentRequest,
  signal: AbortSignal
): AsyncGenerator<AgentStreamEvent> {
  const response = await request(MESSAGES_URL, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      ...(hasFile(body.messages) ? { 'anthropic-beta': FILES_BETA } : {}),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      model: body.model,
      stream: true,
      max_tokens: body.maxTokens,
      system: body.system,
      messages: body.messages,
      ...(body.tools.length > 0 ? { tools: body.tools } : {}),
      thinking: { type: body.effort === 'off' ? 'disabled' : 'enabled' },
      ...(body.effort === 'off' ? {} : { output_config: { effort: body.effort } }),
    }),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    const text = await response.text().catch(() => '')
    throw new ApiError('protocol', text || 'unexpected response', response.status)
  }
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName === 'error') {
        throw new ApiError('stream', data)
      }
      continue
    }
    if (isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === 'string') {
      throw new ApiError('stream', payload.error.message)
    }
    const event = parseAgentEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  throw new ApiError('interrupted', '')
}
