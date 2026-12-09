import clsx from 'clsx'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { loadAttachment } from '../../agent/db.js'
import {
  addAgentDraftFiles,
  clearAgentDraft,
  prepareAgentDraft,
  removeAgentDraftFile,
  retryAgentDraftFile,
  setAgentDraftText,
  useAgentDraft,
} from '../../agent/drafts.js'
import {
  initAgent,
  respondApproval,
  sendAgentTask,
  setAgentEffort,
  setAgentModel,
  setAgentSearch,
  setAgentWorkspace,
  stopAgentTask,
  useAgentStore,
} from '../../agent/store.js'
import {
  modelSupportsImages,
  type AgentBlock,
  type AgentModel,
  type AgentSession,
  type AgentStep,
  type AgentTextBlock,
  type AgentToolResult,
  type AgentTurn,
  type PendingApproval,
  type TodoItem,
} from '../../agent/types.js'
import { useIsMobile } from '../../app/viewport.js'
import { getDesktopApi } from '../../platform/index.js'
import type {
  ServerToolUseBlock,
  WebFetchToolResultBlock,
  WebSearchToolResultBlock,
} from '../../services/api/types.js'
import { getFileViewType, isImage, useUploads } from '../../services/attachments.js'
import { AttachButton } from '../chatInput/AttachButton.js'
import type { AssistantMessage, ReplyBlock } from '../../services/chat/types.js'
import { buildReplyView, type Source } from '../../services/chat/view.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import {
  IconBrowseOutline16,
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconDataOutline16,
  IconGlobeLanguageOutline14,
  IconLoadingOutline16,
  IconSearchOutline16,
  IconSendOutline16,
  IconStopFill16,
  IconThinkOutline14,
  IconWarningOutline16,
} from '../base/icons.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { Tooltip } from '../base/Tooltip.js'
import { DraftAttachments } from '../chatInput/DraftAttachments.js'
import { DragMask, useFileDrop } from '../chatInput/DragMask.js'
import chatInputStyles from '../chatInput/ChatInput.module.css'
import { Markdown } from '../markdown/Markdown.js'
import { MessageFile } from '../messages/MessageFile.js'
import { WordCount } from '../messages/WordCount.js'
import { ScrollToBottomContext } from '../messages/scrollContext.js'
import userMessageStyles from '../messages/UserMessage.module.css'
import { closeSearchPanel, toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { MobileHeader } from '../session/MobileHeader.js'
import { ensureApiKey, openSettings } from '../settings/settingsDialogState.js'
import { FilesPanel } from './FilesPanel.js'
import styles from './Agent.module.css'

const MODEL_LABELS: Record<AgentModel, string> = {
  'deepseek-flash': 'DeepSeek Flash',
  'deepseek-v4-pro': 'DeepSeek V4 Pro',
}

const TOOL_LABELS: Record<string, TranslationKey> = {
  todo_write: 'toolTodoWrite',
  list_files: 'toolListFiles',
  read_file: 'toolReadFile',
  write_file: 'toolWriteFile',
  edit_file: 'toolEditFile',
  delete_file: 'toolDeleteFile',
  run_javascript: 'toolRunJavascript',
  run_command: 'toolRunCommand',
}

const toolLabel = (t: ReturnType<typeof useTranslate>, name: string) =>
  TOOL_LABELS[name] ? t(TOOL_LABELS[name]) : name

const toolSummary = (name: string, input: Record<string, unknown>) => {
  switch (name) {
    case 'todo_write':
      return ''
    case 'run_javascript':
      return String(input.code ?? '').split('\n').find((line) => line.trim()) ?? ''
    case 'run_command':
      return String(input.command ?? '')
    case 'list_files':
      return String(input.path || '/')
    default:
      return String(input.path ?? '')
  }
}

/** 思考过程：默认折叠（生成时也不自动展开），点标题展开 */
const ThinkingView = ({ block, live }: { block: Extract<AgentBlock, { type: 'thinking' }>; live: boolean }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  if (!block.thinking.trim()) {
    return null
  }
  const seconds =
    block.startedAt && block.endedAt
      ? Math.max(1, Math.round((block.endedAt - block.startedAt) / 1000))
      : null
  return (
    <div className={styles.thinking}>
      <button
        type="button"
        className={styles.thinkingToggle}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <IconThinkOutline14 />
        <span>
          {live && !block.endedAt
            ? t('agentThinkingRunning')
            : seconds
              ? t('agentThinkingSeconds', { seconds })
              : t('agentThinking')}
        </span>
        {open ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
      </button>
      {open ? <div className={styles.thinkingText}>{block.thinking}</div> : null}
    </div>
  )
}

const StatusIcon = ({ result, live }: { result?: AgentToolResult; live: boolean }) => {
  if ((!result && live) || result?.status === 'running') {
    return (
      <span className={clsx(styles.statusIcon, styles.spin)}>
        <IconLoadingOutline16 />
      </span>
    )
  }
  if (result?.status === 'awaiting-approval') {
    return (
      <span className={clsx(styles.statusIcon, styles.warn)}>
        <IconWarningOutline16 />
      </span>
    )
  }
  if (!result || result.isError) {
    return (
      <span className={clsx(styles.statusIcon, styles.error)}>
        <IconWarningOutline16 />
      </span>
    )
  }
  return (
    <span className={clsx(styles.statusIcon, styles.ok)}>
      <IconCheckOutline16 />
    </span>
  )
}

const ToolCard = ({
  block,
  result,
  live,
}: {
  block: Extract<AgentBlock, { type: 'tool_use' }>
  result?: AgentToolResult
  live: boolean
}) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const summary = toolSummary(block.name, block.input)
  const statusKey: TranslationKey | null = !result
    ? live
      ? 'agentToolRunning'
      : null
    : result.status === 'awaiting-approval'
      ? 'agentToolAwaiting'
      : result.status === 'denied'
        ? 'agentToolDenied'
        : result.status === 'error'
          ? 'agentToolError'
          : result.status === 'running'
            ? 'agentToolRunning'
            : null
  const input =
    block.name === 'run_javascript'
      ? String(block.input.code ?? '')
      : block.name === 'write_file'
        ? `${String(block.input.path ?? '')}\n\n${String(block.input.content ?? '')}`
        : JSON.stringify(block.input, null, 2)
  return (
    <div className={clsx(styles.tool, result?.isError && styles.toolError)}>
      <button type="button" className={styles.toolHeader} onClick={() => setOpen(!open)}>
        <StatusIcon result={result} live={live} />
        <span className={styles.toolName}>{toolLabel(t, block.name)}</span>
        {summary ? <code className={styles.toolSummary}>{summary}</code> : <span className={styles.flex} />}
        {statusKey ? <span className={styles.toolStatus}>{t(statusKey)}</span> : null}
        {open ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
      </button>
      {open ? (
        <div className={styles.toolBody}>
          <div className={styles.toolSection}>{t('toolInput')}</div>
          <pre className={styles.pre}>{input}</pre>
          {result?.output ? (
            <>
              <div className={styles.toolSection}>{t('toolOutput')}</div>
              <pre className={styles.pre}>{result.output}</pre>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

const ApprovalCard = ({ approval }: { approval: PendingApproval }) => {
  const t = useTranslate()
  return (
    <div className={styles.approval} role="alertdialog" aria-label={t('agentApprovalTitle')}>
      <div className={styles.approvalTitle}>
        <IconWarningOutline16 />
        {t('agentApprovalTitle')}: {toolLabel(t, approval.name)}
        {approval.summary ? <code className={styles.toolSummary}>{approval.summary}</code> : null}
      </div>
      {approval.detail ? <pre className={clsx(styles.pre, styles.approvalDetail)}>{approval.detail}</pre> : null}
      <div className={styles.approvalActions}>
        <Button size="s" variant="outlined" onClick={() => respondApproval(approval.toolUseId, 'deny')}>
          {t('agentDeny')}
        </Button>
        <Button size="s" variant="outlined" onClick={() => respondApproval(approval.toolUseId, 'allow-session')}>
          {t('agentApproveSession')}
        </Button>
        <Button size="s" onClick={() => respondApproval(approval.toolUseId, 'allow')}>
          {t('agentApprove')}
        </Button>
      </div>
    </div>
  )
}

/** 联网工具的结果块，按调用 id 查找 */
type ServerResult = WebSearchToolResultBlock | WebFetchToolResultBlock

const isReplyBlock = (block: AgentBlock): block is ReplyBlock => block.type !== 'tool_use'

/**
 * 一步回复里可引用的来源：沿用对话的编号规则（按搜索结果、打开的网页首次出现的顺序），
 * 正文引用角标与搜索结果面板使用同一套编号。
 */
const useStepSources = (step: AgentStep) =>
  useMemo(() => {
    const blocks = step.blocks.filter(isReplyBlock)
    if (!blocks.some((block) => block.type !== 'thinking' && block.type !== 'text') &&
      !blocks.some((block) => block.type === 'text' && block.citations?.length)) {
      return []
    }
    const message: AssistantMessage = {
      id: step.id,
      role: 'assistant',
      createdAt: 0,
      model: null,
      prefix: false,
      status: 'done',
      blocks,
    }
    return buildReplyView(message, false).sources
  }, [step])

/** 文本块的引用插在块尾空白之前，与对话的渲染一致 */
const citedMarkdown = (block: AgentTextBlock, sources: Source[]) => {
  const indexes = new Set<number>()
  for (const citation of block.citations ?? []) {
    const source = sources.find((item) => item.url === citation.url)
    if (source) {
      indexes.add(source.index)
    }
  }
  if (indexes.size === 0) {
    return block.text
  }
  const body = block.text.trimEnd()
  return `${body}${[...indexes].map((index) => `[citation:${index}]`).join('')}${block.text.slice(body.length)}`
}

const SERVER_TOOL_LABELS: Record<ServerToolUseBlock['input']['action'], TranslationKey> = {
  search: 'agentWebSearch',
  open_page: 'agentOpenPage',
  find_in_page: 'agentFindInPage',
  read_link: 'agentReadLink',
}

/** 联网搜索、打开网页、阅读链接：搜索卡片点击后在右侧（手机上为全屏）显示搜索结果 */
const ServerToolCard = ({
  block,
  result,
  sources,
  live,
}: {
  block: ServerToolUseBlock
  result?: ServerResult
  sources: Source[]
  live: boolean
}) => {
  const t = useTranslate()
  const entry = useSearchPanel((state) => state.entry)
  const { input } = block
  const failed =
    (!result && !live) ||
    (result?.type === 'web_search_tool_result' &&
      result.content.some((item) => item.type === 'web_search_tool_result_error')) ||
    (result?.type === 'web_fetch_tool_result' && result.content.type !== 'web_fetch_result')
  const status: AgentToolResult['status'] = !result && live ? 'running' : failed ? 'error' : 'done'
  const statusResult = { status, isError: failed } as AgentToolResult
  const found =
    result?.type === 'web_search_tool_result'
      ? result.content.flatMap((item) =>
          item.type === 'web_search_result'
            ? (sources.find((source) => source.url === item.url) ?? [])
            : []
        )
      : []
  const summary =
    input.action === 'search'
      ? input.queries.join(' · ') || input.query || ''
      : input.action === 'find_in_page'
        ? input.pattern
        : input.url ||
          (result?.type === 'web_fetch_tool_result' && result.content.type === 'web_fetch_result'
            ? result.content.url
            : '')
  const panelEntry = `agent-${block.id}`
  const clickable = found.length > 0
  return (
    <div className={clsx(styles.tool, failed && styles.toolError)}>
      <button
        type="button"
        className={clsx(styles.toolHeader, !clickable && styles.toolHeaderStatic)}
        aria-pressed={clickable ? entry === panelEntry : undefined}
        onClick={clickable ? () => toggleSearchPanel(panelEntry, found) : undefined}
      >
        <StatusIcon result={statusResult} live={live} />
        <span className={styles.serverIcon}>
          {input.action === 'search' ? <IconSearchOutline16 /> : <IconBrowseOutline16 />}
        </span>
        <span className={styles.toolName}>{t(SERVER_TOOL_LABELS[input.action])}</span>
        {summary ? (
          <span className={clsx(styles.toolSummary, styles.plainText)}>{summary}</span>
        ) : (
          <span className={styles.flex} />
        )}
        {status === 'running' ? (
          <span className={styles.toolStatus}>{t('agentToolRunning')}</span>
        ) : failed ? (
          <span className={styles.toolStatus}>{t('agentToolError')}</span>
        ) : clickable ? (
          <span className={styles.toolStatus}>
            {t(found.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries', {
              count: found.length,
            })}
          </span>
        ) : null}
        {clickable ? <IconChevronRightOutline14 /> : null}
      </button>
    </div>
  )
}

/** 主模型不能看图时，备用看图模型识别图片的过程与结果 */
const VisionCard = ({ turn }: { turn: AgentTurn }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const notes = Object.entries(turn.imageNotes ?? {})
  if (notes.length === 0) {
    return null
  }
  const running = notes.some(([, note]) => note.status === 'running')
  const failed = notes.some(([, note]) => note.status === 'error')
  const model = MODEL_LABELS[notes[0][1].model] ?? notes[0][1].model
  const nameOf = (id: string) => turn.files?.find((file) => file.id === id)?.name ?? id
  return (
    <div className={clsx(styles.tool, failed && styles.toolError)}>
      <button type="button" className={styles.toolHeader} onClick={() => setOpen(!open)}>
        <StatusIcon
          result={{ status: running ? 'running' : failed ? 'error' : 'done', isError: failed } as AgentToolResult}
          live={running}
        />
        <span className={styles.toolName}>{t('agentVisionTitle')}</span>
        <span className={clsx(styles.toolSummary, styles.plainText)}>
          {t('agentVisionSummary', { model, count: notes.length })}
        </span>
        {running ? <span className={styles.toolStatus}>{t('agentToolRunning')}</span> : null}
        {open ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
      </button>
      {open ? (
        <div className={styles.toolBody}>
          {notes.map(([id, note]) => (
            <div key={id}>
              <div className={styles.toolSection}>{nameOf(id)}</div>
              <pre className={clsx(styles.pre, styles.plainText)}>
                {note.status === 'error'
                  ? t('agentVisionFailed', { message: note.error ?? '' })
                  : note.text || t('agentToolRunning')}
              </pre>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

const StepView = ({
  step,
  turn,
  live,
  blockLive,
}: {
  step: AgentStep
  turn: AgentTurn
  live: boolean
  blockLive: boolean
}) => {
  const sources = useStepSources(step)
  const showThinking = useSettings((state) => state.showThinking)
  const results = new Map<string, ServerResult>()
  for (const block of step.blocks) {
    if (block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result') {
      results.set(block.tool_use_id, block)
    }
  }
  return (
    <>
      {step.blocks.map((block, index) => {
        const key = `${step.id}-${index}`
        if (block.type === 'thinking') {
          // 设置里关掉「显示思考过程」时不显示
          return showThinking ? <ThinkingView key={key} block={block} live={blockLive} /> : null
        }
        if (block.type === 'text') {
          return block.text.trim() ? (
            <Markdown
              key={key}
              className={styles.markdown}
              content={citedMarkdown(block, sources)}
              loading={blockLive}
              cacheKey={key}
              disableLink={false}
              sources={sources.length > 0 ? sources : undefined}
            />
          ) : null
        }
        if (block.type === 'tool_use') {
          return <ToolCard key={key} block={block} result={turn.results[block.id]} live={live} />
        }
        if (block.type === 'server_tool_use') {
          return (
            <ServerToolCard
              key={key}
              block={block}
              result={results.get(block.id)}
              sources={sources}
              live={blockLive}
            />
          )
        }
        // 搜索与网页结果由对应的调用卡片展示
        return null
      })}
    </>
  )
}

const UserFiles = ({ turn }: { turn: AgentTurn }) => {
  const files = turn.files ?? []
  if (files.length === 0) {
    return null
  }
  return (
    <div
      className={clsx(
        userMessageStyles.files,
        files.some((file) => !isImage(getFileViewType(file.name))) && userMessageStyles.filesWithDocuments
      )}
    >
      {files.map((file) => (
        <MessageFile key={file.id} file={file} onRetry={null} load={loadAttachment} />
      ))}
    </div>
  )
}

/** 一轮任务里智能体写出的全部文字（不含思考和工具），用于统计字数；中间隔着工具调用的段落另起一行 */
const turnText = (turn: AgentTurn) => {
  let text = ''
  for (const step of turn.steps) {
    for (const block of step.blocks) {
      if (block.type === 'text') {
        text += block.text
      } else if (block.type !== 'thinking' && text && !text.endsWith('\n')) {
        text += '\n'
      }
    }
    if (text && !text.endsWith('\n')) {
      text += '\n'
    }
  }
  return text
}

const TurnView = ({ turn, live }: { turn: AgentTurn; live: boolean }) => {
  const t = useTranslate()
  const showThinking = useSettings((state) => state.showThinking)
  const showWordCount = useSettings((state) => state.showWordCount)
  const lastStep = turn.steps.at(-1)
  const visionRunning = Object.values(turn.imageNotes ?? {}).some((note) => note.status === 'running')
  // 最后一步还没有能显示的内容（不显示思考过程时，只有思考也算没有）就显示等待动画
  const waiting =
    live &&
    !visionRunning &&
    (!lastStep ||
      lastStep.blocks.every((block) => !showThinking && block.type === 'thinking'))
  return (
    <div className={styles.turn}>
      <div className={styles.user}>
        <UserFiles turn={turn} />
        {turn.userText ? <div className={styles.userBubble}>{turn.userText}</div> : null}
      </div>
      <div className={styles.assistant}>
        <VisionCard turn={turn} />
        {turn.steps.map((step, stepIndex) => (
          <StepView
            key={step.id}
            step={step}
            turn={turn}
            live={live}
            blockLive={live && stepIndex === turn.steps.length - 1}
          />
        ))}
        {waiting ? (
          <div className={styles.waiting}>
            <span className={styles.dot} />
            <span className={styles.dot} />
            <span className={styles.dot} />
          </div>
        ) : null}
        {showWordCount ? <WordCount text={turnText(turn)} /> : null}
        {turn.status === 'stopped' ? <div className={styles.note}>{t('agentStatusStopped')}</div> : null}
        {turn.status === 'error' ? (
          <div className={clsx(styles.note, styles.noteError)}>
            <span>
              {turn.errorStatus === 401
                ? t('agentErrorUnauthorized')
                : turn.errorStatus === 402
                  ? t('agentErrorBalance')
                  : t('agentStatusError', { message: turn.error ?? '' })}
            </span>
            {turn.errorStatus === 401 ? (
              <Button size="s" variant="outlined" onClick={() => openSettings('data')}>
                {t('agentOpenSettings')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

const TodoPanel = ({ todos, running }: { todos: TodoItem[]; running: boolean }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(running)
  useEffect(() => {
    setOpen(running)
  }, [running])
  const done = todos.filter((todo) => todo.status === 'completed').length
  return (
    <div className={styles.todos}>
      <button type="button" className={styles.todosHeader} onClick={() => setOpen(!open)}>
        <span>
          {t('agentPlan')} {done}/{todos.length}
        </span>
        {open ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
      </button>
      {open ? (
        <ul className={styles.todoList}>
          {todos.map((todo, index) => (
            <li key={index} className={clsx(styles.todo, styles[todo.status])}>
              <span className={styles.todoMark}>
                {todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '●' : '○'}
              </span>
              <span>{todo.content}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

const Composer = ({ session, running }: { session?: AgentSession; running: boolean }) => {
  const t = useTranslate()
  const text = useAgentDraft((state) => state.text)
  const attachments = useAgentDraft((state) => state.attachments)
  // 文字或附件不为空，且附件全部上传成功才能发送
  const ready = useUploads((state) => prepareAgentDraft(state.tasks) !== null)
  const search = useAgentStore((state) => state.search)
  const model = useAgentStore((state) => state.model)
  const visionModel = useSettings((state) => state.visionModel)
  const hasImages = attachments.some((item) => item.isImage)
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (element) {
      element.style.height = 'auto'
      element.style.height = `${Math.min(element.scrollHeight, 240)}px`
    }
  }, [text])
  const acceptFiles = (files: File[]) => {
    if (files.length === 0 || !ensureApiKey()) {
      return
    }
    const error = addAgentDraftFiles(files, useSettings.getState().apiKey ?? '')
    if (error) {
      showToast(error)
    }
  }
  const dragging = useFileDrop(acceptFiles)
  const retryFile = useCallback((id: string) => {
    if (ensureApiKey()) {
      retryAgentDraftFile(id, useSettings.getState().apiKey ?? '')
    }
  }, [])
  const submit = () => {
    if (running) {
      return
    }
    const prepared = prepareAgentDraft(useUploads.getState().tasks)
    if (!prepared || !ensureApiKey()) {
      return
    }
    void sendAgentTask(prepared.text, prepared.files)
    clearAgentDraft()
  }
  return (
    <div className={styles.composer}>
      <DraftAttachments items={attachments} onRetry={retryFile} onRemove={removeAgentDraftFile} />
      {hasImages && !modelSupportsImages(model) ? (
        <div className={clsx(styles.visionHint, visionModel === 'off' && styles.visionHintWarn)}>
          <span>
            {visionModel === 'off'
              ? t('agentVisionOffHint', { model: MODEL_LABELS[model] })
              : t('agentVisionHint', { model: MODEL_LABELS[model], vision: MODEL_LABELS[visionModel] })}
          </span>
          {visionModel === 'off' ? (
            <button type="button" className={styles.linkButton} onClick={() => openSettings('general')}>
              {t('agentVisionSettings')}
            </button>
          ) : null}
        </div>
      ) : null}
      <textarea
        ref={ref}
        className={styles.input}
        rows={1}
        value={text}
        placeholder={t('agentInputPlaceholder')}
        onChange={(event) => setAgentDraftText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            submit()
          }
        }}
        onPaste={(event) => {
          const files = Array.from(event.clipboardData.files)
          if (files.length > 0) {
            event.preventDefault()
            acceptFiles(files)
          }
        }}
      />
      <div className={styles.composerActions}>
        <Tooltip content={t('agentSearchTooltip')}>
          <button
            type="button"
            className={clsx(chatInputStyles.toggle, search && chatInputStyles.selected)}
            aria-label={t('agentSearch')}
            aria-pressed={search}
            onClick={() => setAgentSearch(!search)}
          >
            <IconGlobeLanguageOutline14 />
            <span>{t('agentSearch')}</span>
          </button>
        </Tooltip>
        <span className={styles.flex} />
        <AttachButton canOpen={ensureApiKey} onFiles={acceptFiles} />
        {running && session ? (
          <button
            type="button"
            className={clsx(styles.send, styles.stop)}
            aria-label={t('agentStop')}
            onClick={() => stopAgentTask(session.id)}
          >
            <IconStopFill16 />
          </button>
        ) : (
          <button type="button" className={styles.send} aria-label={t('send')} disabled={!ready} onClick={submit}>
            <IconSendOutline16 />
          </button>
        )}
      </div>
      {dragging ? <DragMask /> : null}
    </div>
  )
}

const WorkspaceSelect = () => {
  const t = useTranslate()
  const workspace = useAgentStore((state) => state.workspace)
  const desktop = getDesktopApi()
  if (!desktop) {
    return null
  }
  const value = workspace.kind === 'local' ? 'local' : 'virtual'
  return (
    <Select
      ariaLabel={t('agentWorkspace')}
      className={styles.select}
      value={value}
      options={[
        { value: 'virtual', label: t('agentWorkspaceVirtual') },
        ...(workspace.kind === 'local'
          ? [{ value: 'local', label: workspace.path.split(/[\\/]/).filter(Boolean).pop() ?? workspace.path }]
          : []),
        { value: 'pick', label: t('agentWorkspacePick') },
      ]}
      onChange={(next) => {
        if (next === 'virtual') {
          setAgentWorkspace({ kind: 'virtual' })
        } else if (next === 'pick') {
          void desktop.workspace.pick().then((path) => {
            if (path) {
              setAgentWorkspace({ kind: 'local', path })
            }
          })
        }
      }}
    />
  )
}

/** 智能体模式主界面 */
export const AgentView = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const ready = useAgentStore((state) => state.ready)
  const session = useAgentStore((state) => (state.activeId ? state.cache[state.activeId] : undefined))
  const running = useAgentStore((state) => (session ? Boolean(state.running[session.id]) : false))
  const approvals = useAgentStore((state) => state.approvals)
  const model = useAgentStore((state) => state.model)
  const effort = useAgentStore((state) => state.effort)
  const apiKey = useSettings((state) => state.apiKey)
  const [filesOpen, setFilesOpen] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)

  useEffect(() => {
    void initAgent()
  }, [])

  // 搜索结果面板只属于当前任务；离开智能体模式时关闭
  useEffect(closeSearchPanel, [session?.id])
  useEffect(() => closeSearchPanel, [])

  const scrollToBottom = useCallback(() => {
    const element = scrollRef.current
    if (element && stickRef.current) {
      element.scrollTop = element.scrollHeight
    }
  }, [])

  useLayoutEffect(scrollToBottom, [session, scrollToBottom])

  const sessionApprovals = approvals.filter((item) => item.sessionId === session?.id)

  return (
    <div className={styles.view}>
      {isMobile ? <MobileHeader title={session?.title || t('modeAgent')} /> : null}
      <div className={styles.toolbar}>
        {!isMobile ? <div className={styles.title}>{session?.title || t('modeAgent')}</div> : null}
        <div className={styles.controls}>
          <Select
            ariaLabel={t('agentModel')}
            className={styles.select}
            value={model}
            options={[
              { value: 'deepseek-flash', label: MODEL_LABELS['deepseek-flash'] },
              { value: 'deepseek-v4-pro', label: MODEL_LABELS['deepseek-v4-pro'] },
            ]}
            onChange={setAgentModel}
          />
          <Select
            ariaLabel={t('agentEffort')}
            className={styles.select}
            value={effort}
            options={[
              { value: 'off', label: `${t('agentEffort')}·${t('agentEffortOff')}` },
              { value: 'low', label: `${t('agentEffort')}·${t('agentEffortLow')}` },
              { value: 'high', label: `${t('agentEffort')}·${t('agentEffortHigh')}` },
              { value: 'max', label: `${t('agentEffort')}·${t('agentEffortMax')}` },
            ]}
            onChange={setAgentEffort}
          />
          <WorkspaceSelect />
          <Button size="s" variant="outlined" className={styles.filesButton} onClick={() => setFilesOpen(true)}>
            <IconDataOutline16 />
            {t('agentFiles')}
          </Button>
        </div>
      </div>
      <div
        ref={scrollRef}
        className={styles.scroll}
        onScroll={(event) => {
          const element = event.currentTarget
          stickRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
        }}
      >
        <ScrollToBottomContext.Provider value={scrollToBottom}>
          <div className={styles.content}>
            {!ready ? null : session ? (
              session.turns.map((turn, index) => (
                <TurnView
                  key={turn.id}
                  turn={turn}
                  live={running && index === session.turns.length - 1}
                />
              ))
            ) : (
              <div className={styles.welcome}>
                <img className={styles.mascot} src="artwork/success.webp" alt="" draggable={false} />
                <h1>{t('agentWelcomeTitle')}</h1>
                <p>{t('agentWelcomeDesc')}</p>
                <div className={styles.examples}>
                  {(['agentExample1', 'agentExample2', 'agentExample3'] as const).map((key) => (
                    <button
                      key={key}
                      type="button"
                      className={styles.example}
                      onClick={() => {
                        if (apiKey || ensureApiKey()) {
                          void sendAgentTask(t(key))
                        }
                      }}
                    >
                      {t(key)}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </ScrollToBottomContext.Provider>
      </div>
      <div className={styles.bottom}>
        {session && session.todos.length > 0 ? <TodoPanel todos={session.todos} running={running} /> : null}
        {sessionApprovals.map((approval) => (
          <ApprovalCard key={approval.toolUseId} approval={approval} />
        ))}
        <Composer session={session} running={running} />
        <div className={styles.caveat}>{t('contentCaveat')}</div>
      </div>
      {filesOpen ? <FilesPanel onClose={() => setFilesOpen(false)} /> : null}
    </div>
  )
}
