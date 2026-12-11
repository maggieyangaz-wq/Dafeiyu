import { getDesktopApi } from '../platform/index.js'
import type { CommandResult } from '../platform/desktopApi.js'
import * as db from './db.js'
import type { WorkspaceRef } from './types.js'

export type WorkspaceEntry = { path: string; type: 'file' | 'dir'; size: number; mtime: number }

/** 智能体可操作的工作区：浏览器内的虚拟工作区，或桌面端选择的本地文件夹 */
export type Workspace = {
  ref: WorkspaceRef
  /** 本地文件夹的写操作与命令需要用户批准 */
  requiresApproval: boolean
  canRunCommands: boolean
  list(dir: string, recursive: boolean): Promise<WorkspaceEntry[]>
  read(path: string): Promise<string>
  write(path: string, content: string): Promise<void>
  remove(path: string): Promise<void>
  run?(command: string, timeoutMs: number): Promise<CommandResult>
}

export const MAX_FILE_BYTES = 2 * 1024 * 1024

export class WorkspaceError extends Error {}

/** 规范化相对路径：统一分隔符，禁止跳出工作区 */
export const normalizePath = (input: unknown): string => {
  if (typeof input !== 'string') {
    throw new WorkspaceError('path must be a string')
  }
  const parts: string[] = []
  for (const part of input.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') {
      continue
    }
    if (part === '..') {
      throw new WorkspaceError(`path "${input}" escapes the workspace`)
    }
    parts.push(part)
  }
  return parts.join('/')
}

const byteLength = (text: string) => new TextEncoder().encode(text).length

const virtualWorkspace = (): Workspace => ({
  ref: { kind: 'virtual' },
  requiresApproval: false,
  canRunCommands: false,
  async list(dir, recursive) {
    const base = normalizePath(dir)
    const prefix = base ? `${base}/` : ''
    const files = (await db.listVirtualFiles()).filter((file) => file.path.startsWith(prefix))
    const entries = new Map<string, WorkspaceEntry>()
    for (const file of files) {
      const rest = file.path.slice(prefix.length)
      const segments = rest.split('/')
      if (recursive || segments.length === 1) {
        entries.set(file.path, { path: file.path, type: 'file', size: file.size, mtime: file.mtime })
      }
      // 目录由文件路径推导
      for (let depth = 1; depth < segments.length; depth++) {
        if (!recursive && depth > 1) {
          break
        }
        const dirPath = prefix + segments.slice(0, depth).join('/')
        if (!entries.has(dirPath)) {
          entries.set(dirPath, { path: dirPath, type: 'dir', size: 0, mtime: file.mtime })
        }
      }
    }
    if (base && files.length === 0) {
      throw new WorkspaceError(`directory "${base}" does not exist`)
    }
    return [...entries.values()].sort((a, b) => a.path.localeCompare(b.path))
  },
  async read(path) {
    const file = await db.getVirtualFile(normalizePath(path))
    if (!file) {
      throw new WorkspaceError(`file "${path}" does not exist`)
    }
    return file.content
  },
  async write(path, content) {
    const normalized = normalizePath(path)
    if (!normalized) {
      throw new WorkspaceError('path is empty')
    }
    const size = byteLength(content)
    if (size > MAX_FILE_BYTES) {
      throw new WorkspaceError(`file is too large (${size} bytes, limit ${MAX_FILE_BYTES})`)
    }
    await db.putVirtualFile({ path: normalized, content, size, mtime: Date.now() })
  },
  async remove(path) {
    const normalized = normalizePath(path)
    const files = await db.listVirtualFiles()
    const targets = files.filter(
      (file) => file.path === normalized || file.path.startsWith(`${normalized}/`)
    )
    if (targets.length === 0) {
      throw new WorkspaceError(`"${path}" does not exist`)
    }
    await Promise.all(targets.map((file) => db.deleteVirtualFile(file.path)))
  },
})

const localWorkspace = (root: string): Workspace => {
  const desktop = getDesktopApi()
  if (!desktop) {
    throw new WorkspaceError('local folders are only available in the desktop app (Windows / Mac)')
  }
  return {
    ref: { kind: 'local', path: root },
    requiresApproval: true,
    canRunCommands: true,
    async list(dir, recursive) {
      const base = normalizePath(dir)
      if (!recursive) {
        return desktop.workspace.list(root, base)
      }
      const result: WorkspaceEntry[] = []
      const queue = [base]
      while (queue.length > 0 && result.length < 2000) {
        const current = queue.shift() ?? ''
        for (const entry of await desktop.workspace.list(root, current)) {
          result.push(entry)
          if (entry.type === 'dir' && !/(^|\/)(node_modules|\.git)$/.test(entry.path)) {
            queue.push(entry.path)
          }
        }
      }
      return result
    },
    read: (path) => desktop.workspace.read(root, normalizePath(path)),
    write: (path, content) => desktop.workspace.write(root, normalizePath(path), content),
    remove: (path) => desktop.workspace.remove(root, normalizePath(path)),
    run: (command, timeoutMs) => desktop.workspace.run(root, command, timeoutMs),
  }
}

export const openWorkspace = (ref: WorkspaceRef): Workspace =>
  ref.kind === 'local' && getDesktopApi() ? localWorkspace(ref.path) : virtualWorkspace()
