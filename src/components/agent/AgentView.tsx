import clsx from 'clsx'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  initAgent,
  respondApproval,
  sendAgentTask,
  setAgentEffort,
  setAgentModel,
  setAgentWorkspace,
  stopAgentTask,
  useAgentStore,
} from '../../agent/store.js'
import type {
  AgentBlock,
  AgentSession,
  AgentToolResult,
  AgentTurn,
  PendingApproval,
  TodoItem,
} from '../../agent/types.js'
import { useIsMobile } from '../../app/viewport.js'
import { getDesktopApi } from '../../platform/index.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconDataOutline16,
  IconLoadingOutline16,
  IconSendOutline16,
  IconStopFill16,
  IconThinkOutline14,
  IconWarningOutline16,
} from '../base/icons.js'
import { Select } from '../base/Select.js'
import { Markdown } from '../markdown/Markdown.js'
import { ScrollToBottomContext } from '../messages/scrollContext.js'
import { MobileHeader } from '../session/MobileHeader.js'
import { ensureApiKey, openSettings } from '../settings/settingsDialogState.js'
import { FilesPanel } from './FilesPanel.js'
import styles from './Agent.module.css'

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
      <button type="button" className={styles.thinkingToggle} onClick={() => setOpen(!open)}>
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
      {open || (live && !block.endedAt) ? (
        <div className={styles.thinkingText}>{block.thinking}</div>
      ) : null}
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

const TurnView = ({ turn, live }: { turn: AgentTurn; live: boolean }) => {
  const t = useTranslate()
  const lastStep = turn.steps.at(-1)
  const waiting = live && (!lastStep || lastStep.blocks.length === 0)
  return (
    <div className={styles.turn}>
      <div className={styles.user}>
        <div className={styles.userBubble}>{turn.userText}</div>
      </div>
      <div className={styles.assistant}>
        {turn.steps.map((step, stepIndex) =>
          step.blocks.map((block, index) => {
            const key = `${step.id}-${index}`
            const blockLive = live && stepIndex === turn.steps.length - 1
            if (block.type === 'thinking') {
              return <ThinkingView key={key} block={block} live={blockLive} />
            }
            if (block.type === 'text') {
              return block.text.trim() ? (
                <Markdown
                  key={key}
                  className={styles.markdown}
                  content={block.text}
                  loading={blockLive}
                  cacheKey={key}
                  disableLink={false}
                />
              ) : null
            }
            return <ToolCard key={key} block={block} result={turn.results[block.id]} live={live} />
          })
        )}
        {waiting ? (
          <div className={styles.waiting}>
            <span className={styles.dot} />
            <span className={styles.dot} />
            <span className={styles.dot} />
          </div>
        ) : null}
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
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (element) {
      element.style.height = 'auto'
      element.style.height = `${Math.min(element.scrollHeight, 240)}px`
    }
  }, [text])
  const submit = () => {
    if (running || !text.trim()) {
      return
    }
    if (!ensureApiKey()) {
      return
    }
    void sendAgentTask(text)
    setText('')
  }
  return (
    <div className={styles.composer}>
      <textarea
        ref={ref}
        className={styles.input}
        rows={1}
        value={text}
        placeholder={t('agentInputPlaceholder')}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            submit()
          }
        }}
      />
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
        <button
          type="button"
          className={styles.send}
          aria-label={t('send')}
          disabled={!text.trim()}
          onClick={submit}
        >
          <IconSendOutline16 />
        </button>
      )}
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
              { value: 'deepseek-flash', label: 'DeepSeek Flash' },
              { value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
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
                <img className={styles.logo} src="icons/icon-192.png" alt="" />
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
