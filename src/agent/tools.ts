import type { WireTool } from './api.js'
import { runInSandbox } from './sandbox.js'
import type { TodoItem, TodoStatus } from './types.js'
import { normalizePath, WorkspaceError, type Workspace } from './workspace.js'

/** 工具输出上限，超出部分截断后交给模型 */
export const MAX_TOOL_OUTPUT = 30_000

export type ToolContext = {
  workspace: Workspace
  signal: AbortSignal
  setTodos: (todos: TodoItem[]) => void
}

export type ToolDefinition = WireTool & {
  /** 在当前工作区下是否需要用户批准 */
  needsApproval: (workspace: Workspace) => boolean
  /** 是否在当前工作区可用 */
  available: (workspace: Workspace) => boolean
  /** 界面上展示的一行摘要 */
  summarize: (input: Record<string, unknown>) => string
  run: (input: Record<string, unknown>, context: ToolContext) => Promise<string>
}

export class ToolInputError extends Error {}

const str = (input: Record<string, unknown>, key: string, required = true): string => {
  const value = input[key]
  if (typeof value === 'string') {
    return value
  }
  if (!required && value === undefined) {
    return ''
  }
  throw new ToolInputError(`"${key}" must be a string`)
}

const num = (input: Record<string, unknown>, key: string, fallback: number) => {
  const value = input[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export const truncate = (text: string, limit = MAX_TOOL_OUTPUT) =>
  text.length <= limit
    ? text
    : `${text.slice(0, limit)}\n…[truncated ${text.length - limit} characters]`

const never = () => false
const always = () => true
const writesNeedApproval = (workspace: Workspace) => workspace.requiresApproval

const todoWrite: ToolDefinition = {
  name: 'todo_write',
  description:
    'Create or replace the task plan for the current job. Use it for any task with 3+ steps. Keep exactly one item in_progress while working and mark items completed as soon as they are done. Always send the full list.',
  input_schema: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string', description: 'Short imperative description of the step' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
          },
          required: ['content', 'status'],
        },
      },
    },
    required: ['todos'],
  },
  needsApproval: never,
  available: always,
  summarize: (input) => {
    const todos = Array.isArray(input.todos) ? input.todos.length : 0
    return `${todos}`
  },
  async run(input, { setTodos }) {
    if (!Array.isArray(input.todos)) {
      throw new ToolInputError('"todos" must be an array')
    }
    const statuses: TodoStatus[] = ['pending', 'in_progress', 'completed']
    const todos: TodoItem[] = input.todos.map((item: unknown, index) => {
      const record = (item ?? {}) as Record<string, unknown>
      if (typeof record.content !== 'string' || !statuses.includes(record.status as TodoStatus)) {
        throw new ToolInputError(`todos[${index}] needs "content" and a valid "status"`)
      }
      return { content: record.content, status: record.status as TodoStatus }
    })
    setTodos(todos)
    const done = todos.filter((todo) => todo.status === 'completed').length
    return `Plan updated: ${done}/${todos.length} completed.\n${todos
      .map((todo) => `[${todo.status === 'completed' ? 'x' : todo.status === 'in_progress' ? '>' : ' '}] ${todo.content}`)
      .join('\n')}`
  },
}

const listFiles: ToolDefinition = {
  name: 'list_files',
  description:
    'List files and folders in the workspace. Paths are relative to the workspace root. Set recursive to true to list the whole tree.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Directory relative to the workspace root; empty for root' },
      recursive: { type: 'boolean' },
    },
  },
  needsApproval: never,
  available: always,
  summarize: (input) => (typeof input.path === 'string' && input.path ? input.path : '/'),
  async run(input, { workspace }) {
    const entries = await workspace.list(str(input, 'path', false), input.recursive === true)
    if (entries.length === 0) {
      return 'The directory is empty.'
    }
    return truncate(
      entries
        .map((entry) => (entry.type === 'dir' ? `${entry.path}/` : `${entry.path} (${entry.size} bytes)`))
        .join('\n')
    )
  },
}

const readFile: ToolDefinition = {
  name: 'read_file',
  description:
    'Read a UTF-8 text file from the workspace. Returns numbered lines. Use offset (1-based line) and limit for large files.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      offset: { type: 'integer', minimum: 1 },
      limit: { type: 'integer', minimum: 1 },
    },
    required: ['path'],
  },
  needsApproval: never,
  available: always,
  summarize: (input) => String(input.path ?? ''),
  async run(input, { workspace }) {
    const content = await workspace.read(str(input, 'path'))
    const lines = content.split('\n')
    const offset = Math.max(1, Math.floor(num(input, 'offset', 1)))
    const limit = Math.max(1, Math.floor(num(input, 'limit', 2000)))
    const slice = lines.slice(offset - 1, offset - 1 + limit)
    const numbered = slice.map((line, index) => `${String(offset + index).padStart(5)}\t${line}`).join('\n')
    const rest = lines.length - (offset - 1 + slice.length)
    return truncate(`${numbered}${rest > 0 ? `\n…[${rest} more lines]` : ''}` || '(empty file)')
  },
}

const writeFile: ToolDefinition = {
  name: 'write_file',
  description: 'Create or overwrite a text file in the workspace with the full content.',
  input_schema: {
    type: 'object',
    properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path', 'content'],
  },
  needsApproval: writesNeedApproval,
  available: always,
  summarize: (input) => String(input.path ?? ''),
  async run(input, { workspace }) {
    const path = normalizePath(str(input, 'path'))
    const content = str(input, 'content')
    await workspace.write(path, content)
    return `Wrote ${path} (${content.split('\n').length} lines).`
  },
}

const editFile: ToolDefinition = {
  name: 'edit_file',
  description:
    'Replace an exact string in a workspace file. old_string must match the file exactly (including whitespace) and be unique unless replace_all is true. Read the file first.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      old_string: { type: 'string' },
      new_string: { type: 'string' },
      replace_all: { type: 'boolean' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  needsApproval: writesNeedApproval,
  available: always,
  summarize: (input) => String(input.path ?? ''),
  async run(input, { workspace }) {
    const path = normalizePath(str(input, 'path'))
    const oldString = str(input, 'old_string')
    const newString = str(input, 'new_string')
    if (!oldString) {
      throw new ToolInputError('old_string must not be empty; use write_file to create files')
    }
    const content = await workspace.read(path)
    const count = content.split(oldString).length - 1
    if (count === 0) {
      throw new ToolInputError('old_string was not found in the file')
    }
    if (count > 1 && input.replace_all !== true) {
      throw new ToolInputError(`old_string appears ${count} times; add more context or set replace_all`)
    }
    const next = input.replace_all === true ? content.split(oldString).join(newString) : content.replace(oldString, () => newString)
    await workspace.write(path, next)
    return `Edited ${path} (${input.replace_all === true ? count : 1} replacement${count > 1 ? 's' : ''}).`
  },
}

const deleteFile: ToolDefinition = {
  name: 'delete_file',
  description: 'Delete a file or folder (recursively) from the workspace.',
  input_schema: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
  },
  needsApproval: writesNeedApproval,
  available: always,
  summarize: (input) => String(input.path ?? ''),
  async run(input, { workspace }) {
    const path = normalizePath(str(input, 'path'))
    if (!path) {
      throw new ToolInputError('refusing to delete the workspace root')
    }
    await workspace.remove(path)
    return `Deleted ${path}.`
  },
}

const runJavascript: ToolDefinition = {
  name: 'run_javascript',
  description:
    'Run JavaScript in an isolated sandbox (Web Worker, async function body). No DOM, network, storage or file access. Use console.log for output and `return` a value. Good for calculations, data transformation and checking logic.',
  input_schema: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'Body of an async function' },
      timeout_ms: { type: 'integer', minimum: 100, maximum: 60000 },
    },
    required: ['code'],
  },
  needsApproval: never,
  available: always,
  summarize: (input) => String(input.code ?? '').split('\n')[0]?.slice(0, 80) ?? '',
  async run(input, { signal }) {
    const timeout = Math.min(60_000, Math.max(100, num(input, 'timeout_ms', 10_000)))
    const result = await runInSandbox(str(input, 'code'), timeout, signal)
    const parts = [
      result.logs.length ? `console:\n${result.logs.join('\n')}` : '',
      result.result !== undefined ? `return value:\n${result.result}` : '',
      result.error ? `error:\n${result.error}` : '',
    ].filter(Boolean)
    const text = parts.join('\n\n') || '(no output)'
    if (!result.ok) {
      throw new ToolInputError(truncate(text))
    }
    return truncate(text)
  },
}

const runCommand: ToolDefinition = {
  name: 'run_command',
  description:
    'Run a shell command in the workspace folder (PowerShell on Windows, zsh on macOS). The user must approve every command. Avoid destructive or long-running commands; prefer read-only inspection.',
  input_schema: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      timeout_ms: { type: 'integer', minimum: 1000, maximum: 600000 },
    },
    required: ['command'],
  },
  needsApproval: always,
  available: (workspace) => workspace.canRunCommands,
  summarize: (input) => String(input.command ?? ''),
  async run(input, { workspace }) {
    if (!workspace.run) {
      throw new WorkspaceError('commands are not available in this workspace')
    }
    const timeout = Math.min(600_000, Math.max(1000, num(input, 'timeout_ms', 120_000)))
    const result = await workspace.run(str(input, 'command'), timeout)
    const text = [
      `exit code: ${result.exitCode ?? 'none'}${result.timedOut ? ' (timed out)' : ''}`,
      result.stdout ? `stdout:\n${result.stdout}` : '',
      result.stderr ? `stderr:\n${result.stderr}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
    if (result.exitCode !== 0) {
      throw new ToolInputError(truncate(text))
    }
    return truncate(text)
  },
}

export const ALL_TOOLS: ToolDefinition[] = [
  todoWrite,
  listFiles,
  readFile,
  writeFile,
  editFile,
  deleteFile,
  runJavascript,
  runCommand,
]

export const getTool = (name: string) => ALL_TOOLS.find((tool) => tool.name === name)

export const toolsFor = (workspace: Workspace) => ALL_TOOLS.filter((tool) => tool.available(workspace))

export const toWireTools = (tools: ToolDefinition[]): WireTool[] =>
  tools.map(({ name, description, input_schema }) => ({ name, description, input_schema }))
