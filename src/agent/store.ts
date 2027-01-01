import { create } from 'zustand'
import { translate } from '../i18n/index.js'
import { ApiError } from '../services/api/client.js'
import { extractFileIds, getFileErrorCode } from '../services/api/errors.js'
import type { ServerToolBlock, TextCitation as AgentTextCitation } from '../services/api/types.js'
import { cancelUpload, uploadAttachment } from '../services/attachments.js'
import { refreshBalance } from '../services/balance.js'
import { useSettings } from '../services/settings.js'
import { throwIfAborted } from '../utils/abort.js'
import { createId } from '../utils/id.js'
import {
  streamAgentMessage,
  type WireBlock,
  type WireMessage,
  type WireServerTool,
} from './api.js'
import * as db from './db.js'
import { createLoopGuard, LOOP_REPEATS } from './loopGuard.js'
import { createAgentSystemPrompt } from './prompt.js'
import { getTool, toolsFor, toWireTools, truncate } from './tools.js'
import {
  modelSupportsImages,
  type AgentAttachment,
  type AgentBlock,
  type AgentModel,
  type AgentSession,
  type AgentSessionSummary,
  type AgentStep,
  type AgentToolResult,
  type AgentToolUseBlock,
  type AgentTurn,
  type ImageNote,
  type PendingApproval,
  type ReasoningEffort,
  type TodoItem,
  type WorkspaceRef,
} from './types.js'
import { describeImage } from './vision.js'
import { openWorkspace } from './workspace.js'

/**
 * 单步输出上限（含思考），只防模型在一次回复里失控。模型最多能输出 384K，上下文 1M；
 * 输入加输出不能超过上下文，所以不设成最大值，给长任务的输入留出空间。
 */
const MAX_TOKENS = 128_000
/** 历史任务中的工具结果只保留开头，控制上下文长度 */
const HISTORY_RESULT_LIMIT = 4_000

/** 服务端判定 file_id 失效后，重新补传并重发的最多次数 */
const FILE_RETRY_LIMIT = 2

const SETTINGS_KEYS = {
  model: 'dafeiyu:agent-model',
  effort: 'dafeiyu:agent-effort',
  workspace: 'dafeiyu:agent-workspace',
  search: 'dafeiyu:agent-search',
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
  /** 联网搜索开关：声明 deepseek_web_search；阅读链接始终开启 */
  search: boolean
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
  // 默认开启联网搜索，模型按需决定是否搜索
  search: readSetting(SETTINGS_KEYS.search) !== 'false',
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

export const setAgentSearch = (search: boolean) => {
  writeSetting(SETTINGS_KEYS.search, String(search))
  set({ search })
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

/** 主模型不能看图时，图片换成备用看图模型的识别结果 */
const imageText = (file: AgentAttachment, note: ImageNote | undefined, visionEnabled: boolean) => {
  if (note?.status === 'done' && note.text) {
    return `[图片「${file.name}」：当前模型不能直接看图，以下是看图模型 ${note.model} 识别出的内容]\n${note.text}`
  }
  if (note?.status === 'error') {
    return `[图片「${file.name}」：看图模型识别失败（${note.error ?? 'unknown error'}），无法读取这张图片]`
  }
  if (visionEnabled) {
    return `[图片「${file.name}」：当前模型不能直接看图，这张图片的原件不可用，看图模型没能识别]`
  }
  return `[图片「${file.name}」：当前模型不能看图，也没有开启备用看图模型，无法读取这张图片。可以请用户在 设置 → 通用设置 中开启「备用看图模型」，或把智能体模型切换为 DeepSeek Flash]`
}

/** 用户消息：附件在前（图片 image、其余 document，按 file_id 引用），文字在后 */
const userBlocks = (turn: AgentTurn, imagesSupported: boolean, visionEnabled: boolean): WireBlock[] => {
  const files = turn.files ?? []
  const blocks: WireBlock[] = []
  for (const file of files) {
    if (file.isImage && !imagesSupported) {
      blocks.push({ type: 'text', text: imageText(file, turn.imageNotes?.[file.id], visionEnabled) })
    } else if (file.serverId) {
      blocks.push({
        type: file.isImage ? 'image' : 'document',
        source: { type: 'file', file_id: file.serverId },
      })
    }
  }
  if (files.length > 0) {
    blocks.push({ type: 'text', text: `（用户随消息附带了 ${files.map((file) => file.name).join('、')}）` })
  }
  if (turn.userText) {
    blocks.push({ type: 'text', text: turn.userText })
  }
  return blocks.length > 0 ? blocks : [{ type: 'text', text: '(empty)' }]
}

const isServerToolBlock = (block: AgentBlock): block is ServerToolBlock =>
  block.type === 'server_tool_use' ||
  block.type === 'web_search_tool_result' ||
  block.type === 'web_fetch_tool_result'

/**
 * 服务端联网工具块的回传规则：
 * - 当前任务：调用与结果成对原样回传（文档要求保留完整 assistant 内容，含加密的搜索结果）；
 * - 历史任务：与对话相同，只回传带签名的阅读链接，其余搜索块省略。
 * 缺少结果的调用、缺少调用的结果都不回传。
 */
const serverToolParams = (blocks: AgentBlock[], current: boolean) => {
  const uses = new Set<string>()
  const results = new Set<string>()
  for (const block of blocks) {
    if (block.type === 'server_tool_use') {
      uses.add(block.id)
    } else if (block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result') {
      results.add(block.tool_use_id)
    }
  }
  const keep = (block: ServerToolBlock) => {
    const id = block.type === 'server_tool_use' ? block.id : block.tool_use_id
    if (!uses.has(id) || !results.has(id)) {
      return false
    }
    if (current) {
      return true
    }
    const result = blocks.find(
      (item): item is Extract<ServerToolBlock, { type: 'web_fetch_tool_result' }> =>
        item.type === 'web_fetch_tool_result' && item.tool_use_id === id
    )
    return (
      result?.kind === 'read_link' &&
      result.content.type === 'web_fetch_result' &&
      Boolean(result.signature?.trim())
    )
  }
  return (block: ServerToolBlock): WireBlock | null => {
    if (!keep(block)) {
      return null
    }
    if (block.type === 'server_tool_use') {
      const { type, id, name, input, kind } = block
      return { type, id, name, input, kind }
    }
    return block
  }
}

/**
 * 把会话转成 Messages 请求：每个任务以用户消息（附件 + 文本）开头，随后是每一步的 assistant 内容
 * 与对应的 tool_result。当前任务回传思考块（含签名）和联网工具块以延续工具循环；
 * 历史任务省略思考与搜索块、截断工具结果。主模型不能看图时，图片换成看图模型的识别结果。
 */
export const buildMessages = (
  session: AgentSession,
  currentTurnId: string,
  imagesSupported = true,
  visionEnabled = true
): WireMessage[] => {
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
    pushUser(userBlocks(turn, imagesSupported, visionEnabled))
    for (const step of turn.steps) {
      const content: WireBlock[] = []
      const serverParam = serverToolParams(step.blocks, current)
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
          // 引用由服务端还原，回传时去掉
          if (block.text.trim()) {
            content.push({ type: 'text', text: block.text })
          }
        } else if (block.type === 'tool_use') {
          content.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input })
        } else if (isServerToolBlock(block)) {
          const param = serverParam(block)
          if (param) {
            content.push(param)
          }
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

/** 智能体请求声明的服务端工具：阅读链接始终开启，联网搜索按开关 */
export const serverTools = (search: boolean): WireServerTool[] => [
  { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ...(search ? [{ type: 'deepseek_web_search', name: 'deepseek_web_search' } as const] : []),
]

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

const titleFrom = (text: string, files: AgentAttachment[]) => {
  const line = text.trim().split('\n')[0] || files[0]?.name || ''
  return line.length > 30 ? `${line.slice(0, 30)}…` : line
}

/** 输入框发送的附件：已上传（有 serverId），并带原件用于本地保存 */
export type OutgoingAttachment = AgentAttachment & { serverId: string; blob: Blob }

const SERVER_TOOL_TYPES = new Set(['server_tool_use', 'web_search_tool_result', 'web_fetch_tool_result'])

/** 发送任务：新建或沿用当前会话，运行工具循环直到模型结束或用户停止 */
export const sendAgentTask = async (text: string, outgoing: OutgoingAttachment[] = []) => {
  const userText = text.trim()
  if (!userText && outgoing.length === 0) {
    return
  }
  const files: AgentAttachment[] = outgoing.map(
    ({ id, serverId, imageSizeChecked, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      ...(imageSizeChecked === undefined ? {} : { imageSizeChecked }),
      name,
      size,
      isImage,
      mimeType,
    })
  )
  const state = get()
  const now = Date.now()
  let session: AgentSession =
    (state.activeId && state.cache[state.activeId]) || {
      id: createId(),
      title: titleFrom(userText, files),
      createdAt: now,
      updatedAt: now,
      turns: [],
      todos: [],
    }
  if (state.running[session.id]) {
    return
  }
  // 原件存本机，用于缩略图、打开查看和 file_id 失效后补传
  void db
    .saveAttachments(outgoing.map(({ id, blob }) => ({ id, blob })))
    .catch(() => undefined)
  const turn: AgentTurn = {
    id: createId(),
    userText,
    ...(files.length > 0 ? { files } : {}),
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
  const updateAnyTurn = (turnId: string, update: (turn: AgentTurn) => AgentTurn, save = false) => {
    const current = getSession()
    if (!current) {
      return
    }
    putSession(
      {
        ...current,
        updatedAt: Date.now(),
        turns: current.turns.map((item) => (item.id === turnId ? update(item) : item)),
      },
      save
    )
  }
  const updateTurn = (update: (turn: AgentTurn) => AgentTurn, save = false) =>
    updateAnyTurn(turn.id, update, save)
  const setResult = (result: AgentToolResult) =>
    updateTurn((item) => ({ ...item, results: { ...item.results, [result.toolUseId]: result } }))
  const updateFile = (turnId: string, fileId: string, update: Partial<AgentAttachment>) =>
    updateAnyTurn(
      turnId,
      (item) => ({
        ...item,
        files: item.files?.map((file) => (file.id === fileId ? { ...file, ...update } : file)),
      }),
      true
    )
  const setImageNote = (turnId: string, fileId: string, note: ImageNote) =>
    updateAnyTurn(turnId, (item) => ({ ...item, imageNotes: { ...item.imageNotes, [fileId]: note } }), true)

  const workspace = openWorkspace(get().workspace)
  const tools = toolsFor(workspace)
  const { signal } = controller
  const isLooping = createLoopGuard()

  /** 补齐缺少 file_id 的附件：用本机原件重新上传；没有原件的附件不进入请求 */
  const ensureFiles = async (apiKey: string) => {
    for (const item of getSession()?.turns ?? []) {
      for (const file of item.files ?? []) {
        if (file.serverId) {
          continue
        }
        const blob = await db.loadAttachment(file.id).catch(() => undefined)
        throwIfAborted(signal)
        if (!blob) {
          continue
        }
        const serverId = await uploadAttachment(apiKey, file.id, blob, file.name, file.isImage)
        throwIfAborted(signal)
        updateFile(item.id, file.id, { serverId })
      }
    }
  }

  /** 服务端判定 file_id 失效：清掉对应附件的 serverId，下次请求前重新上传 */
  const resetInvalidFiles = (error: unknown) => {
    const ids = error instanceof ApiError ? extractFileIds(error.message) : []
    for (const item of getSession()?.turns ?? []) {
      for (const file of item.files ?? []) {
        if (file.serverId && (ids.length === 0 || ids.includes(file.serverId))) {
          cancelUpload(file.id)
          updateFile(item.id, file.id, { serverId: null })
        }
      }
    }
  }

  /** 本次任务里已尝试识别过的图片，失败后不在每一步重复请求 */
  const visionAttempted = new Set<string>()
  /** 主模型不能看图时，先用备用看图模型识别会话里尚未识别的图片 */
  const ensureImageNotes = async (apiKey: string, model: AgentModel) => {
    const visionModel = useSettings.getState().visionModel
    if (modelSupportsImages(model) || visionModel === 'off') {
      return
    }
    const jobs: Promise<void>[] = []
    for (const item of getSession()?.turns ?? []) {
      for (const file of item.files ?? []) {
        const note = item.imageNotes?.[file.id]
        if (!file.isImage || !file.serverId || note?.status === 'done' || visionAttempted.has(file.id)) {
          continue
        }
        visionAttempted.add(file.id)
        const fileId = file.serverId
        const startedAt = Date.now()
        setImageNote(item.id, file.id, { model: visionModel, status: 'running', text: '', startedAt })
        jobs.push(
          describeImage(apiKey, visionModel, fileId, file.name, item.userText, signal)
            .then((text) =>
              setImageNote(item.id, file.id, {
                model: visionModel,
                status: 'done',
                text: text || '（看图模型没有返回内容）',
                startedAt,
                endedAt: Date.now(),
              })
            )
            .catch((error: unknown) => {
              setImageNote(item.id, file.id, {
                model: visionModel,
                status: 'error',
                text: '',
                error: describeError(error).message,
                startedAt,
                endedAt: Date.now(),
              })
            })
        )
      }
    }
    await Promise.all(jobs)
    throwIfAborted(signal)
  }

  try {
    // 不限步数：做到模型结束、用户停止或出错为止
    for (;;) {
      const apiKey = useSettings.getState().apiKey
      if (!apiKey) {
        throw new ApiError('http', 'API Key 未设置', 401)
      }
      const step: AgentStep = { id: createId(), blocks: [] }
      updateTurn((item) => ({ ...item, steps: [...item.steps, step] }))
      // 流式累积：服务端块索引 → 本地块下标
      let blocks: AgentBlock[] = []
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
      for (let attempt = 0; ; attempt++) {
        await ensureFiles(apiKey)
        const { model, effort, search } = get()
        await ensureImageNotes(apiKey, model)
        const currentSession = getSession()
        if (!currentSession) {
          return
        }
        blocks = []
        stopReason = undefined
        const indexes = new Map<number, number>()
        let received = false
        try {
          const events = streamAgentMessage(
            apiKey,
            {
              model,
              effort,
              maxTokens: MAX_TOKENS,
              system: createAgentSystemPrompt(workspace, useSettings.getState().locale, {
                search,
                imagesSupported: modelSupportsImages(model),
                visionModel: useSettings.getState().visionModel,
              }),
              messages: buildMessages(
                currentSession,
                turn.id,
                modelSupportsImages(model),
                useSettings.getState().visionModel !== 'off'
              ),
              tools: [...toWireTools(tools), ...serverTools(search)],
            },
            signal
          )
          for await (const event of events) {
            switch (event.type) {
              case 'block_start': {
                received = true
                const raw = event.block
                let block: AgentBlock | null = null
                if (raw.type === 'text') {
                  block = {
                    type: 'text',
                    text: typeof raw.text === 'string' ? raw.text : '',
                    ...(Array.isArray(raw.citations) && raw.citations.length > 0
                      ? { citations: raw.citations as AgentTextCitation[] }
                      : {}),
                  }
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
                } else if (typeof raw.type === 'string' && SERVER_TOOL_TYPES.has(raw.type)) {
                  // 服务端工具块原子下发，content_block_start 即为完整内容
                  block = raw as unknown as ServerToolBlock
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
              case 'citation_delta':
              case 'input_json_delta': {
                const index = indexes.get(event.index)
                const block = index === undefined ? undefined : blocks[index]
                if (!block || index === undefined) {
                  break
                }
                if (event.type === 'text_delta' && block.type === 'text') {
                  blocks[index] = { ...block, text: block.text + event.text }
                } else if (event.type === 'citation_delta' && block.type === 'text') {
                  blocks[index] = { ...block, citations: [...(block.citations ?? []), event.citation] }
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
          break
        } catch (error) {
          // 附件 file_id 失效：重新上传后重发本步；已收到内容后不自动重发
          if (!signal.aborted && !received && attempt < FILE_RETRY_LIMIT && getFileErrorCode(error)) {
            resetInvalidFiles(error)
            continue
          }
          throw error
        }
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
          throw new Error(translate('agentErrorOutputLimit'))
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
      const results = getSession()?.turns.find((item) => item.id === turn.id)?.results ?? {}
      if (isLooping(blocks, results)) {
        throw new Error(translate('agentErrorLoop', { count: LOOP_REPEATS }))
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
    // 任务消耗了额度，刷新余额
    void refreshBalance({ auto: true })
  }
}
