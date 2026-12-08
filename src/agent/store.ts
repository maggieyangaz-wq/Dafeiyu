import { create } from 'zustand'
import { ApiError } from '../services/api/client.js'
import { useSettings } from '../services/settings.js'
import { createId } from '../utils/id.js'
import { streamAgentMessage, type WireBlock, type WireMessage } from './api.js'
import * as db from './db.js'
import { createAgentSystemPrompt } from './prompt.js'
import { getTool, toolsFor, toWireTools, truncate } from './tools.js'
import type {
  AgentBlock,
  AgentModel,
  AgentSession,
  AgentSessionSummary,
  AgentStep,
  AgentToolResult,
  AgentToolUseBlock,
  AgentTurn,
  PendingApproval,
  ReasoningEffort,
  TodoItem,
  WorkspaceRef,
} from './types.js'
import { openWorkspace } from './workspace.js'

/** 每个任务最多的模型请求次数，防止工具循环失控 */
export const MAX_STEPS = 40
const MAX_TOKENS = 32_000
/** 历史任务中的工具结果只保留开头，控制上下文长度 */
const HISTORY_RESULT_LIMIT = 4_000

const SETTINGS_KEYS = {
  model: 'dafeiyu:agent-model',
  effort: 'dafeiyu:agent-effort',
  workspace: 'dafeiyu:agent-workspace',
} as const

const readSetting = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const writeSetting = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // 存储不可用时只在内存中生效
  }
}

const initialWorkspace = (): WorkspaceRef => {
  try {
    const value = JSON.parse(readSetting(SETTINGS_KEYS.workspace) ?? 'null') as WorkspaceRef | null
    if (value?.kind === 'local' && typeof value.path === 'string') {
      return value
    }
  } catch {
    // 忽略损坏的设置
  }
  return { kind: 'virtual' }
}

type AgentState = {
  ready: boolean
  sessions: AgentSessionSummary[]
  cache: Record<string, AgentSession>
  activeId: string | null
  running: Record<string, AbortController>
  approvals: PendingApproval[]
  model: AgentModel
  effort: ReasoningEffort
  workspace: WorkspaceRef
  /** 工作区文件变化时递增，文件面板据此刷新 */
  filesVersion: number
}

export const useAgentStore = create<AgentState>(() => ({
  ready: false,
  sessions: [],
  cache: {},
  activeId: null,
  running: {},
  approvals: [],
  model: readSetting(SETTINGS_KEYS.model) === 'deepseek-v4-pro' ? 'deepseek-v4-pro' : 'deepseek-flash',
  effort: (['off', 'low', 'high', 'max'] as const).find(
    (value) => value === readSetting(SETTINGS_KEYS.effort)
  ) ?? 'high',
  workspace: initialWorkspace(),
  filesVersion: 0,
}))

const { getState: get, setState: set } = useAgentStore

const summary = ({ id, title, createdAt, updatedAt }: AgentSession): AgentSessionSummary => ({
  id,
  title,
  createdAt,
  updatedAt,
})

const sortSummaries = (sessions: AgentSessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

export const initAgent = async () => {
  if (get().ready) {
    return
  }
  try {
    const sessions = await db.loadSessions()
    const cache: Record<string, AgentSession> = {}
    for (const session of sessions) {
      // 上次关闭时仍在运行的任务标记为已停止
      cache[session.id] = {
        ...session,
        turns: session.turns.map((turn) =>
          turn.status === 'running' ? { ...turn, status: 'stopped' } : turn
        ),
      }
    }
    set({ ready: true, cache, sessions: sortSummaries(sessions.map(summary)) })
  } catch {
    set({ ready: true })
  }
}

export const setAgentModel = (model: AgentModel) => {
  writeSetting(SETTINGS_KEYS.model, model)
  set({ model })
}

export const setAgentEffort = (effort: ReasoningEffort) => {
  writeSetting(SETTINGS_KEYS.effort, effort)
  set({ effort })
}

export const setAgentWorkspace = (workspace: WorkspaceRef) => {
  writeSetting(SETTINGS_KEYS.workspace, JSON.stringify(workspace))
  set((state) => ({ workspace, filesVersion: state.filesVersion + 1 }))
}

export const bumpFilesVersion = () => set((state) => ({ filesVersion: state.filesVersion + 1 }))

export const newAgentSession = () => set({ activeId: null })

export const selectAgentSession = (id: string) => set({ activeId: id })

const persist = (session: AgentSession) => {
  void db.saveSession(session).catch(() => undefined)
}

const putSession = (session: AgentSession, save = false) => {
  set((state) => ({
    cache: { ...state.cache, [session.id]: session },
    sessions: sortSummaries([
      summary(session),
      ...state.sessions.filter((item) => item.id !== session.id),
    ]),
  }))
  if (save) {
    persist(session)
  }
}

export const renameAgentSession = (id: string, title: string) => {
  const session = get().cache[id]
  if (session) {
    putSession({ ...session, title: title.trim() || session.title }, true)
  }
}

export const deleteAgentSession = async (id: string) => {
  get().running[id]?.abort()
  await db.deleteSession(id)
  set((state) => {
    const cache = Object.fromEntries(Object.entries(state.cache).filter(([key]) => key !== id))
    return {
      cache,
      sessions: state.sessions.filter((item) => item.id !== id),
      activeId: state.activeId === id ? null : state.activeId,
    }
  })
}

export const stopAgentTask = (sessionId: string) => {
  get().running[sessionId]?.abort()
}

// ---------- 审批 ----------

type ApprovalDecision = 'allow' | 'allow-session' | 'deny'
const approvalWaiters = new Map<string, (decision: ApprovalDecision) => void>()
/** 本次运行期间「始终允许」的会话 */
const trustedSessions = new Set<string>()

export const respondApproval = (toolUseId: string, decision: ApprovalDecision) => {
  const approval = get().approvals.find((item) => item.toolUseId === toolUseId)
  if (approval && decision === 'allow-session') {
    trustedSessions.add(approval.sessionId)
  }
  set((state) => ({ approvals: state.approvals.filter((item) => item.toolUseId !== toolUseId) }))
  approvalWaiters.get(toolUseId)?.(decision)
  approvalWaiters.delete(toolUseId)
}

const waitForApproval = (approval: PendingApproval, signal: AbortSignal) =>
  new Promise<ApprovalDecision>((resolve) => {
    if (trustedSessions.has(approval.sessionId)) {
      resolve('allow')
      return
    }
    const onAbort = () => {
      approvalWaiters.delete(approval.toolUseId)
      set((state) => ({
        approvals: state.approvals.filter((item) => item.toolUseId !== approval.toolUseId),
      }))
      resolve('deny')
    }
    signal.addEventListener('abort', onAbort, { once: true })
    approvalWaiters.set(approval.toolUseId, (decision) => {
      signal.removeEventListener('abort', onAbort)
      resolve(decision)
    })
    set((state) => ({ approvals: [...state.approvals, approval] }))
  })

// ---------- 请求构造 ----------

const resultBlock = (
  toolUse: AgentToolUseBlock,
  result: AgentToolResult | undefined,
  limit: number
): WireBlock => {
  if (!result || result.status === 'running' || result.status === 'awaiting-approval') {
    return {
      type: 'tool_result',
      tool_use_id: toolUse.id,
      content: [{ type: 'text', text: 'Tool was not executed because the task was stopped.' }],
      is_error: true,
    }
  }
  return {
    type: 'tool_result',
    tool_use_id: toolUse.id,
    content: [{ type: 'text', text: truncate(result.output || '(empty)', limit) }],
    ...(result.isError ? { is_error: true } : {}),
  }
}

/**
 * 把会话转成 Messages 请求：每个任务以用户文本开头，随后是每一步的 assistant 内容
 * 与对应的 tool_result。当前任务回传思考块（含签名）以延续工具循环；历史任务省略思考、截断工具结果。
 */
export const buildMessages = (session: AgentSession, currentTurnId: string): WireMessage[] => {
  const messages: WireMessage[] = []
  const pushUser = (blocks: WireBlock[]) => {
    const last = messages.at(-1)
    if (last?.role === 'user') {
      last.content.push(...blocks)
    } else {
      messages.push({ role: 'user', content: blocks })
    }
  }
  for (const turn of session.turns) {
    const current = turn.id === currentTurnId
    pushUser([{ type: 'text', text: turn.userText }])
    for (const step of turn.steps) {
      const content: WireBlock[] = []
      for (const block of step.blocks) {
        if (block.type === 'thinking') {
          if (current && block.thinking.trim()) {
            content.push({
              type: 'thinking',
              thinking: block.thinking,
              ...(block.signature ? { signature: block.signature } : {}),
            })
          }
        } else if (block.type === 'text') {
          if (block.text.trim()) {
            content.push({ type: 'text', text: block.text })
          }
        } else {
          content.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input })
        }
      }
      if (!content.some((block) => block.type !== 'thinking')) {
        continue
      }
      messages.push({ role: 'assistant', content })
      const toolUses = step.blocks.filter(
        (block): block is AgentToolUseBlock => block.type === 'tool_use'
      )
      if (toolUses.length > 0) {
        pushUser(
          toolUses.map((toolUse) =>
            resultBlock(toolUse, turn.results[toolUse.id], current ? Infinity : HISTORY_RESULT_LIMIT)
          )
        )
      }
    }
  }
  return messages
}

// ---------- 运行任务 ----------

const parseToolInput = (json: string | undefined): Record<string, unknown> => {
  if (!json?.trim()) {
    return {}
  }
  try {
    const value: unknown = JSON.parse(json)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

const describeError = (error: unknown): { message: string; status?: number } => {
  if (error instanceof ApiError) {
    return { message: error.message || error.kind, status: error.status }
  }
  return { message: error instanceof Error ? error.message : String(error) }
}

const titleFrom = (text: string) => {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > 30 ? `${line.slice(0, 30)}…` : line
}

/** 发送任务：新建或沿用当前会话，运行工具循环直到模型结束或用户停止 */
export const sendAgentTask = async (text: string) => {
  const userText = text.trim()
  if (!userText) {
    return
  }
  const state = get()
  const now = Date.now()
  let session: AgentSession =
    (state.activeId && state.cache[state.activeId]) || {
      id: createId(),
      title: titleFrom(userText),
      createdAt: now,
      updatedAt: now,
      turns: [],
      todos: [],
    }
  if (state.running[session.id]) {
    return
  }
  const turn: AgentTurn = {
    id: createId(),
    userText,
    createdAt: now,
    steps: [],
    results: {},
    status: 'running',
  }
  session = { ...session, updatedAt: now, turns: [...session.turns, turn] }
  const controller = new AbortController()
  set((current) => ({ activeId: session.id, running: { ...current.running, [session.id]: controller } }))
  putSession(session, true)

  const sessionId = session.id
  const getSession = () => get().cache[sessionId]
  const updateTurn = (update: (turn: AgentTurn) => AgentTurn, save = false) => {
    const current = getSession()
    if (!current) {
      return
    }
    putSession(
      {
        ...current,
        updatedAt: Date.now(),
        turns: current.turns.map((item) => (item.id === turn.id ? update(item) : item)),
      },
      save
    )
  }
  const setResult = (result: AgentToolResult) =>
    updateTurn((item) => ({ ...item, results: { ...item.results, [result.toolUseId]: result } }))

  const workspace = openWorkspace(get().workspace)
  const tools = toolsFor(workspace)
  const { signal } = controller

  try {
    for (let stepIndex = 0; ; stepIndex++) {
      if (stepIndex >= MAX_STEPS) {
        throw new Error(`已达到单个任务的最大步数（${MAX_STEPS}），请检查结果后继续`)
      }
      const apiKey = useSettings.getState().apiKey
      if (!apiKey) {
        throw new ApiError('http', 'API Key 未设置', 401)
      }
      const step: AgentStep = { id: createId(), blocks: [] }
      updateTurn((item) => ({ ...item, steps: [...item.steps, step] }))
      const currentSession = getSession()
      if (!currentSession) {
        return
      }
      const messages = buildMessages(currentSession, turn.id)
      const { model, effort } = get()
      const events = streamAgentMessage(
        apiKey,
        {
          model,
          effort,
          maxTokens: MAX_TOKENS,
          system: createAgentSystemPrompt(workspace, useSettings.getState().locale),
          messages,
          tools: toWireTools(tools),
        },
        signal
      )
      // 流式累积：服务端块索引 → 本地块下标
      const blocks: AgentBlock[] = []
      const indexes = new Map<number, number>()
      let stopReason: string | undefined
      let frame = 0
      const flush = () => {
        frame = 0
        const snapshot = blocks.map((block) => ({ ...block }))
        updateTurn((item) => ({
          ...item,
          steps: item.steps.map((s) => (s.id === step.id ? { ...s, blocks: snapshot, stopReason } : s)),
        }))
      }
      const schedule = () => {
        if (typeof requestAnimationFrame === 'undefined' || document.visibilityState === 'hidden') {
          flush()
        } else {
          frame ||= requestAnimationFrame(flush)
        }
      }
      for await (const event of events) {
        switch (event.type) {
          case 'block_start': {
            const raw = event.block
            let block: AgentBlock | null = null
            if (raw.type === 'text') {
              block = { type: 'text', text: typeof raw.text === 'string' ? raw.text : '' }
            } else if (raw.type === 'thinking') {
              block = {
                type: 'thinking',
                thinking: typeof raw.thinking === 'string' ? raw.thinking : '',
                signature: typeof raw.signature === 'string' && raw.signature ? raw.signature : undefined,
                startedAt: Date.now(),
              }
            } else if (raw.type === 'tool_use' && typeof raw.id === 'string' && typeof raw.name === 'string') {
              const input =
                typeof raw.input === 'object' && raw.input !== null && !Array.isArray(raw.input)
                  ? (raw.input as Record<string, unknown>)
                  : {}
              block = { type: 'tool_use', id: raw.id, name: raw.name, input, partialJson: '' }
            }
            if (block) {
              indexes.set(event.index, blocks.length)
              blocks.push(block)
            }
            break
          }
          case 'text_delta':
          case 'thinking_delta':
          case 'signature_delta':
          case 'input_json_delta': {
            const index = indexes.get(event.index)
            const block = index === undefined ? undefined : blocks[index]
            if (!block || index === undefined) {
              break
            }
            if (event.type === 'text_delta' && block.type === 'text') {
              blocks[index] = { ...block, text: block.text + event.text }
            } else if (event.type === 'thinking_delta' && block.type === 'thinking') {
              blocks[index] = { ...block, thinking: block.thinking + event.thinking }
            } else if (event.type === 'signature_delta' && block.type === 'thinking') {
              blocks[index] = { ...block, signature: (block.signature ?? '') + event.signature }
            } else if (event.type === 'input_json_delta' && block.type === 'tool_use') {
              blocks[index] = { ...block, partialJson: (block.partialJson ?? '') + event.partialJson }
            }
            break
          }
          case 'block_stop': {
            const index = indexes.get(event.index)
            const block = index === undefined ? undefined : blocks[index]
            if (block?.type === 'thinking' && index !== undefined) {
              blocks[index] = { ...block, endedAt: Date.now() }
            } else if (block?.type === 'tool_use' && index !== undefined) {
              const parsed = block.partialJson ? parseToolInput(block.partialJson) : block.input
              blocks[index] = { type: 'tool_use', id: block.id, name: block.name, input: parsed }
            }
            break
          }
          case 'message_delta':
            stopReason = event.stopReason ?? stopReason
            break
          default:
            break
        }
        schedule()
      }
      // 收尾：未结束的思考块与未收到 stop 的工具参数
      for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i]
        if (block.type === 'thinking' && block.endedAt === undefined) {
          blocks[i] = { ...block, endedAt: Date.now() }
        } else if (block.type === 'tool_use' && block.partialJson !== undefined) {
          blocks[i] = {
            type: 'tool_use',
            id: block.id,
            name: block.name,
            input: block.partialJson ? parseToolInput(block.partialJson) : block.input,
          }
        }
      }
      if (frame) {
        cancelAnimationFrame(frame)
      }
      flush()
      persist(getSession() ?? session)

      const toolUses = blocks.filter((block): block is AgentToolUseBlock => block.type === 'tool_use')
      if (stopReason !== 'tool_use' || toolUses.length === 0) {
        if (stopReason === 'max_tokens') {
          throw new Error('回复达到输出长度上限，可以让智能体继续')
        }
        break
      }

      for (const toolUse of toolUses) {
        const startedAt = Date.now()
        const base = { toolUseId: toolUse.id, name: toolUse.name, startedAt }
        if (signal.aborted) {
          break
        }
        const tool = getTool(toolUse.name)
        if (!tool || !tool.available(workspace)) {
          setResult({
            ...base,
            status: 'error',
            isError: true,
            output: `Unknown or unavailable tool: ${toolUse.name}`,
            endedAt: Date.now(),
          })
          continue
        }
        if (tool.needsApproval(workspace)) {
          setResult({ ...base, status: 'awaiting-approval', isError: false, output: '' })
          const detail =
            toolUse.name === 'run_command'
              ? String(toolUse.input.command ?? '')
              : toolUse.name === 'write_file'
                ? String(toolUse.input.content ?? '')
                : JSON.stringify(toolUse.input, null, 2)
          const decision = await waitForApproval(
            {
              sessionId,
              toolUseId: toolUse.id,
              name: toolUse.name,
              summary: tool.summarize(toolUse.input),
              detail: truncate(detail, 4000),
            },
            signal
          )
          if (decision === 'deny') {
            setResult({
              ...base,
              status: 'denied',
              isError: true,
              output: signal.aborted ? 'The task was stopped by the user.' : 'The user denied this action.',
              endedAt: Date.now(),
            })
            continue
          }
        }
        setResult({ ...base, status: 'running', isError: false, output: '' })
        try {
          const output = await tool.run(toolUse.input, {
            workspace,
            signal,
            setTodos: (todos: TodoItem[]) => {
              const current = getSession()
              if (current) {
                putSession({ ...current, todos })
              }
            },
          })
          setResult({ ...base, status: 'done', isError: false, output, endedAt: Date.now() })
        } catch (error) {
          setResult({
            ...base,
            status: 'error',
            isError: true,
            output: `Error: ${error instanceof Error ? error.message : String(error)}`,
            endedAt: Date.now(),
          })
        }
        if (['write_file', 'edit_file', 'delete_file', 'run_command'].includes(toolUse.name)) {
          bumpFilesVersion()
        }
      }
      persist(getSession() ?? session)
      if (signal.aborted) {
        break
      }
    }
    updateTurn((item) => ({ ...item, status: signal.aborted ? 'stopped' : 'done' }), true)
  } catch (error) {
    if (signal.aborted) {
      updateTurn((item) => ({ ...item, status: 'stopped' }), true)
    } else {
      const { message, status } = describeError(error)
      updateTurn((item) => ({ ...item, status: 'error', error: message, errorStatus: status }), true)
    }
  } finally {
    set((current) => {
      const running = Object.fromEntries(
        Object.entries(current.running).filter(([key]) => key !== sessionId)
      )
      return { running }
    })
  }
}
