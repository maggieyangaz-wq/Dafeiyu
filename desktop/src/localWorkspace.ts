import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { CommandResult, LocalFileEntry } from '../../src/platform/desktopApi.js'

const MAX_READ = 2 * 1024 * 1024
const MAX_OUTPUT = 200_000

/** 解析工作区内的路径，拒绝跳出根目录 */
export const resolveInside = (root: string, path: string) => {
  const full = resolve(root, path || '.')
  const rel = relative(root, full)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`path "${path}" escapes the workspace`)
  }
  return full
}

const toPosix = (path: string) => path.split('\\').join('/')

export const listDir = async (root: string, dir: string): Promise<LocalFileEntry[]> => {
  const full = resolveInside(root, dir)
  const entries = await readdir(full, { withFileTypes: true })
  const result: LocalFileEntry[] = []
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isDirectory()) {
      continue
    }
    const path = join(full, entry.name)
    const info = await stat(path).catch(() => null)
    result.push({
      path: toPosix(relative(root, path)),
      type: entry.isDirectory() ? 'dir' : 'file',
      size: info?.size ?? 0,
      mtime: info?.mtimeMs ?? 0,
    })
  }
  return result.sort((a, b) => a.path.localeCompare(b.path))
}

export const readText = async (root: string, path: string) => {
  const full = resolveInside(root, path)
  const info = await stat(full)
  if (info.size > MAX_READ) {
    throw new Error(`file is larger than ${MAX_READ} bytes`)
  }
  return readFile(full, 'utf8')
}

export const writeText = async (root: string, path: string, content: string) => {
  const full = resolveInside(root, path)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, content, 'utf8')
}

export const removePath = async (root: string, path: string) => {
  const full = resolveInside(root, path)
  if (full === resolve(root)) {
    throw new Error('refusing to delete the workspace root')
  }
  if (!existsSync(full)) {
    throw new Error(`"${path}" does not exist`)
  }
  await rm(full, { recursive: true, force: true })
}

/** 在工作区运行命令：Windows 用 PowerShell，Mac 用 zsh（系统默认的 shell），其他平台用 bash */
export const runCommand = (root: string, command: string, timeoutMs: number) =>
  new Promise<CommandResult>((resolvePromise) => {
    const isWindows = process.platform === 'win32'
    const child = isWindows
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
          cwd: root,
          windowsHide: true,
        })
      : spawn(process.platform === 'darwin' ? '/bin/zsh' : 'bash', ['-lc', command], { cwd: root })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const append = (current: string, chunk: Buffer) =>
      current.length > MAX_OUTPUT ? current : current + chunk.toString('utf8')
    child.stdout.on('data', (chunk: Buffer) => (stdout = append(stdout, chunk)))
    child.stderr.on('data', (chunk: Buffer) => (stderr = append(stderr, chunk)))
    const timer = setTimeout(() => {
      timedOut = true
      if (isWindows && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true })
      } else {
        child.kill('SIGKILL')
      }
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolvePromise({ exitCode: null, stdout, stderr: `${stderr}${error.message}`, timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise({ exitCode: code, stdout, stderr, timedOut })
    })
  })
