/**
 * 数据存放位置（不依赖 Electron，便于在 CI 中用普通 Node.js 测试）。
 *
 * 大肥鱼的全部数据（Chromium 存的聊天记录与设置、DSH 引擎 dsh-engine、DSH 数据 dsh-home、
 * 窗口位置等）都在 Electron 的 userData 文件夹里，默认是 %APPDATA%\Dafeiyu。
 * 用户可以把它改到别的文件夹（例如 D 盘）：
 *
 *   默认位置里的 data-location.json（指针文件）记录实际使用的文件夹；
 *   启动时在 app ready 之前读取它并调用 app.setPath('userData', …)。
 *
 * 更改位置分两步，保证搬移时没有任何文件被占用：
 *   1. 设置里选好文件夹 → 检查（planDataDir）→ 在指针文件里记下 pending → 重启应用
 *   2. 重启后的进程用临时 userData 打开一个进度窗口，搬移数据（moveDataDir），
 *      成功后指针指向新位置、删除旧位置的数据；失败则删掉复制了一半的文件、保持原位置。然后再次重启。
 */
import {
  createReadStream,
  createWriteStream,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readlink,
  rename,
  rm,
  rmdir,
  stat,
  statfs,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { DataDirPlan } from '../../src/platform/desktopApi.js'

/** 指针文件：只放在默认位置，记录实际使用的数据文件夹 */
export const POINTER_FILE = 'data-location.json'
/** 每个数据文件夹里都有的标记文件，用来认出“已经有大肥鱼数据的文件夹” */
export const MARKER_FILE = 'dafeiyu-data.json'
/** 选的文件夹里已有别的文件时，在里面建这个子文件夹 */
export const SUBFOLDER = 'Dafeiyu'

/** Chromium 可重建的缓存：不搬，直接删 */
const CACHE_DIRS = new Set(
  [
    'Cache',
    'Code Cache',
    'GPUCache',
    'DawnCache',
    'DawnGraphiteCache',
    'DawnWebGPUCache',
    'GrShaderCache',
    'GraphiteDawnCache',
    'ShaderCache',
    'Crashpad',
  ].map((name) => name.toLowerCase())
)
/** 判断文件夹是否为空时忽略的系统文件 */
const IGNORED_FILES = new Set(['desktop.ini', 'thumbs.db', '.ds_store', POINTER_FILE])

export type DataMoveMode = 'move' | 'use-existing'

export type PendingMove = {
  from: string
  to: string
  mode: DataMoveMode
  /** 目标文件夹在搬移前是否已存在（失败时不存在的才整个删掉） */
  targetExisted: boolean
  /** 搬移窗口与结果提示的语言 */
  locale?: string
  requestedAt: string
}

export type LastMove = {
  ok: boolean
  from: string
  to: string
  mode: DataMoveMode
  locale?: string
  error?: string
  /** 旧位置没能删掉的文件 / 文件夹数 */
  leftovers?: number
  at: string
}

export type Pointer = {
  /** 实际使用的数据文件夹；没有或等于默认位置时用默认位置 */
  dataDir?: string
  pending?: PendingMove
  /** 上一次更改的结果，重启后提示一次 */
  lastMove?: LastMove
}

export type Startup =
  | { kind: 'normal'; dataDir: string }
  | { kind: 'move'; dataDir: string; pending: PendingMove }
  | { kind: 'missing'; dataDir: string }

export type PathOptions = {
  platform?: NodeJS.Platform
}

export const isWin = (options?: PathOptions) => (options?.platform ?? process.platform) === 'win32'

const comparable = (path: string, options?: PathOptions) => {
  const full = resolve(path)
  return isWin(options) ? full.toLowerCase() : full
}

export const samePath = (a: string, b: string, options?: PathOptions) =>
  comparable(a, options) === comparable(b, options)

/** child 在 parent 里面（不含相等） */
export const isInside = (child: string, parent: string, options?: PathOptions) => {
  const rel = relative(comparable(parent, options), comparable(child, options))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

export const isRoot = (path: string) => {
  const full = resolve(path)
  return parse(full).root === full
}

// ---------- 指针文件 ----------

export const readPointer = (defaultDir: string): Pointer => {
  try {
    const value = JSON.parse(readFileSync(join(defaultDir, POINTER_FILE), 'utf8')) as Pointer
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

/** 先写临时文件再改名，断电也不会留下半个指针文件 */
export const writePointer = (defaultDir: string, pointer: Pointer) => {
  const file = join(defaultDir, POINTER_FILE)
  const temp = `${file}.tmp`
  const clean: Pointer = {}
  if (pointer.dataDir && !samePath(pointer.dataDir, defaultDir)) {
    clean.dataDir = resolve(pointer.dataDir)
  }
  if (pointer.pending) {
    clean.pending = pointer.pending
  }
  if (pointer.lastMove) {
    clean.lastMove = pointer.lastMove
  }
  writeFileSync(temp, `${JSON.stringify(clean, null, 2)}\n`)
  renameSync(temp, file)
}

export const configuredDataDir = (defaultDir: string, pointer = readPointer(defaultDir)) =>
  pointer.dataDir && isAbsolute(pointer.dataDir) ? resolve(pointer.dataDir) : resolve(defaultDir)

/** 启动时（app ready 之前）决定用哪个文件夹 */
export const resolveStartup = (defaultDir: string): Startup => {
  const pointer = readPointer(defaultDir)
  const dataDir = configuredDataDir(defaultDir, pointer)
  const pending = pointer.pending
  if (
    pending &&
    typeof pending.to === 'string' &&
    isAbsolute(pending.to) &&
    typeof pending.from === 'string' &&
    samePath(pending.from, dataDir)
  ) {
    return { kind: 'move', dataDir, pending }
  }
  if (pending) {
    // 与当前位置对不上的旧记录：丢掉
    writePointer(defaultDir, { ...pointer, pending: undefined })
  }
  if (!samePath(dataDir, defaultDir) && !isDirectory(dataDir)) {
    return { kind: 'missing', dataDir }
  }
  return { kind: 'normal', dataDir }
}

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** 在数据文件夹里放标记文件（已有则不动） */
export const ensureMarker = (dataDir: string) => {
  const file = join(dataDir, MARKER_FILE)
  if (!existsSync(file)) {
    try {
      writeFileSync(
        file,
        `${JSON.stringify({ app: 'dafeiyu', note: '大肥鱼的数据文件夹，请不要手动修改或删除其中的文件' }, null, 2)}\n`
      )
    } catch {
      // 只读等情况：忽略
    }
  }
}

// ---------- 检查目标文件夹 ----------

export const listNames = async (dir: string) => {
  try {
    return await readdir(dir)
  } catch {
    return null
  }
}

export const meaningfulNames = (names: string[]) =>
  names.filter((name) => !IGNORED_FILES.has(name.toLowerCase()))

/** 要搬的顶层条目：不含指针文件与缓存 */
const movableNames = (names: string[]) =>
  names.filter((name) => {
    const lower = name.toLowerCase()
    return lower !== POINTER_FILE && !lower.endsWith('.tmp') && !CACHE_DIRS.has(lower)
  })

const hasMarker = (dir: string) => existsSync(join(dir, MARKER_FILE))

/** 不存在的目标：沿着上级找到第一个存在的文件夹（用来测写入权限和剩余空间） */
export const nearestExisting = (path: string) => {
  let current = resolve(path)
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
  return current
}

export const canWrite = async (dir: string) => {
  const probe = join(dir, `.dafeiyu-write-test-${process.pid}-${Date.now()}`)
  try {
    await writeFile(probe, 'ok')
    await unlink(probe)
    return true
  } catch {
    return false
  }
}

export const freeSpace = async (dir: string) => {
  try {
    const info = await statfs(dir)
    return Number(info.bavail) * Number(info.bsize)
  } catch {
    return undefined
  }
}

export const realTempDir = () => {
  try {
    return realpathSync.native(tmpdir())
  } catch {
    return tmpdir()
  }
}

export const deviceOf = (path: string) => {
  try {
    return statSync(path).dev
  } catch {
    return undefined
  }
}

type Entry = { rel: string; kind: 'dir' | 'file' | 'link'; size: number; mode: number }

/** 列出 names 下面的全部文件（深度优先，目录在其内容之前） */
const walk = async (root: string, names: string[]): Promise<Entry[]> => {
  const entries: Entry[] = []
  const visit = async (rel: string) => {
    const info = await lstat(join(root, rel))
    if (info.isSymbolicLink()) {
      entries.push({ rel, kind: 'link', size: 0, mode: info.mode })
    } else if (info.isDirectory()) {
      entries.push({ rel, kind: 'dir', size: 0, mode: info.mode })
      for (const child of await readdir(join(root, rel))) {
        await visit(join(rel, child))
      }
    } else {
      entries.push({ rel, kind: 'file', size: info.size, mode: info.mode })
    }
  }
  for (const name of names) {
    await visit(name)
  }
  return entries
}

/** 数据大小（字节，不含缓存） */
export const dataSize = async (dir: string) => {
  const names = movableNames((await listNames(dir)) ?? [])
  const entries = await walk(dir, names)
  return entries.reduce((sum, entry) => sum + entry.size, 0)
}

export type PlanOptions = PathOptions & {
  /** 用户在对话框里选的文件夹 */
  picked: string
  /** 就用 picked 本身，不自动加 Dafeiyu 子文件夹（搬回默认位置、确认时再次检查） */
  exact?: boolean
  /** 正在使用的数据文件夹 */
  current: string
  /** 默认位置（指针文件所在的文件夹） */
  defaultDir: string
  /** 安装文件夹（Dafeiyu.exe 所在） */
  installDir: string
  tempDir?: string
  /** 测试用：覆盖剩余空间、按跨磁盘处理 */
  freeBytes?: number
  otherVolume?: boolean
}

/**
 * 检查选好的文件夹能不能用，并算出实际要用的路径：
 *   - 里面已有大肥鱼数据（有标记文件）→ 直接改用（use-existing）
 *   - 空文件夹 → 就用它；磁盘根目录或已有别的文件 → 在里面建 Dafeiyu 子文件夹
 */
export const planDataDir = async (options: PlanOptions): Promise<DataDirPlan> => {
  const picked = resolve(options.picked)
  const current = resolve(options.current)
  const defaultDir = resolve(options.defaultDir)
  let target = picked
  if (!options.exact && !hasMarker(picked)) {
    const names = await listNames(picked)
    if (isRoot(picked) || (names && meaningfulNames(names).length > 0)) {
      target = join(picked, SUBFOLDER)
    }
  }
  const reject = (
    reason: Extract<DataDirPlan, { ok: false }>['reason'],
    extra: { needBytes?: number; freeBytes?: number; detail?: string } = {}
  ): DataDirPlan => ({ ok: false, reason, target, ...extra })

  if (samePath(target, current, options)) {
    return reject('same')
  }
  if (isInside(target, current, options)) {
    return reject('inside-current')
  }
  if (
    samePath(target, options.installDir, options) ||
    isInside(target, options.installDir, options) ||
    isInside(options.installDir, target, options)
  ) {
    return reject('inside-install')
  }
  if (isWin(options) && /^[\\/]{2}/.test(target)) {
    return reject('network')
  }
  // Windows 的 %TEMP% 可能是 8.3 短路径（RUNNER~1），同时比较展开后的路径
  const temps = options.tempDir ? [options.tempDir] : [tmpdir(), realTempDir()]
  if (temps.some((temp) => samePath(target, temp, options) || isInside(target, temp, options))) {
    return reject('temp')
  }

  const existingNames = await listNames(target)
  const targetIsDefault = samePath(target, defaultDir, options)
  let mode: 'move' | 'use-existing' = 'move'
  if (existingNames && hasMarker(target) && !targetIsDefault) {
    mode = 'use-existing'
  } else if (existingNames && meaningfulNames(existingNames).length > 0) {
    return reject('not-empty')
  } else if (isInside(current, target, options)) {
    return reject('not-empty')
  }

  const probeDir = existingNames ? target : nearestExisting(target)
  if (!probeDir || !(await canWrite(probeDir))) {
    return reject('not-writable')
  }

  const sizeBytes = mode === 'move' ? await dataSize(current) : 0
  const currentDevice = deviceOf(current)
  const sameVolume =
    !options.otherVolume && currentDevice !== undefined && currentDevice === deviceOf(probeDir)
  if (mode === 'move' && !sameVolume) {
    const free = options.freeBytes ?? (await freeSpace(probeDir))
    // 留 200 MB 余量
    const needBytes = sizeBytes + 200 * 1024 * 1024
    if (free !== undefined && free < needBytes) {
      return reject('no-space', { needBytes, freeBytes: free })
    }
  }
  return {
    ok: true,
    mode,
    current,
    target,
    targetIsDefault,
    sizeBytes,
    sameVolume,
  }
}

// ---------- 搬移 ----------

export type MoveProgress = {
  phase: 'scan' | 'copy' | 'cleanup'
  done: number
  total: number
}

export type MoveOptions = {
  from: string
  to: string
  /** 复制完、删除旧数据之前调用（写指针文件）；抛错会撤销本次搬移 */
  commit: () => void | Promise<void>
  /** 失败时目标文件夹是否原本就存在（不存在的话整个删掉） */
  targetExisted?: boolean
  onProgress?: (progress: MoveProgress) => void
  /** 测试用：强制按跨磁盘复制 */
  forceCopy?: boolean
  /** 测试用：复制第 n 个文件时出错 */
  failAfterFiles?: number
  /** 进度报告的最短间隔，默认 100 毫秒 */
  progressIntervalMs?: number
}

export type MoveResult = {
  method: 'rename' | 'copy'
  files: number
  bytes: number
  leftovers: number
}

const BUSY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])
/** 超过这个大小的文件边复制边报告进度 */
const LARGE_FILE = 32 * 1024 * 1024

/** Windows 上文件可能被杀毒软件、索引服务短暂占用：重试几次 */
const retry = async <T>(task: () => Promise<T>, attempts = 6): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task()
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (attempt >= attempts || !BUSY_CODES.has(code)) {
        throw error
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 150 * attempt))
    }
  }
}

const removeTree = (path: string) =>
  rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })

/** 删除旧位置的数据（保留指针文件）；返回没删掉的条目数 */
const cleanupSource = async (from: string, names: string[]) => {
  let leftovers = 0
  for (const name of names) {
    try {
      await removeTree(join(from, name))
    } catch {
      leftovers++
    }
  }
  // 旧位置只剩空文件夹（且不是放指针文件的默认位置）时把它也删掉
  const rest = await listNames(from)
  if (rest && rest.length === 0) {
    await rmdir(from).catch(() => {})
  }
  return leftovers
}

/**
 * 把 from 里的数据搬到 to：
 *   同一个磁盘：逐个改名（很快），失败则改回去
 *   不同磁盘：复制全部文件并核对大小 → commit → 删除旧数据；失败则删掉已复制的文件
 */
export const moveDataDir = async (options: MoveOptions): Promise<MoveResult> => {
  const from = resolve(options.from)
  const to = resolve(options.to)
  const report = options.onProgress ?? (() => {})
  const allNames = (await listNames(from)) ?? []
  const names = movableNames(allNames)
  const cacheNames = allNames.filter((name) => CACHE_DIRS.has(name.toLowerCase()))
  await mkdir(to, { recursive: true })
  const occupied = movableNames((await listNames(to)) ?? []).filter((name) => names.includes(name))

  report({ phase: 'scan', done: 0, total: 0 })
  const entries = await walk(from, names)
  const files = entries.filter((entry) => entry.kind !== 'dir')
  const total = files.reduce((sum, entry) => sum + entry.size, 0)

  /** 目标文件夹是这次新建的、现在又空了：删掉 */
  const removeEmptyTarget = async () => {
    if (!options.targetExisted) {
      const rest = await listNames(to)
      if (rest && rest.length === 0) {
        await rmdir(to).catch(() => {})
      }
    }
  }
  /** 删掉复制到目标文件夹的内容（目标在检查时是空的，这些都是本次复制的） */
  const rollbackCopy = async () => {
    for (const name of names) {
      await removeTree(join(to, name)).catch(() => {})
    }
    await removeEmptyTarget()
  }

  // 同一个磁盘：改名
  const sameVolume = !options.forceCopy && deviceOf(from) === deviceOf(to) && occupied.length === 0
  if (sameVolume) {
    const sizeOf = new Map<string, number>()
    for (const entry of files) {
      const top = entry.rel.split(/[\\/]/)[0]
      sizeOf.set(top, (sizeOf.get(top) ?? 0) + entry.size)
    }
    const moved: string[] = []
    let done = 0
    try {
      for (const name of names) {
        await retry(() => rename(join(from, name), join(to, name)))
        moved.push(name)
        done += sizeOf.get(name) ?? 0
        report({ phase: 'copy', done, total })
      }
      await options.commit()
    } catch (error) {
      // 改回原位置（不删除任何东西）
      for (const name of moved.reverse()) {
        await retry(() => rename(join(to, name), join(from, name))).catch(() => {})
      }
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
        await removeEmptyTarget()
        throw error
      }
      // 实际跨磁盘（例如挂载点）：改用复制
      return moveByCopy()
    }
    report({ phase: 'cleanup', done: 0, total: 1 })
    const leftovers = await cleanupSource(from, cacheNames)
    report({ phase: 'cleanup', done: 1, total: 1 })
    return { method: 'rename', files: files.length, bytes: total, leftovers }
  }
  return moveByCopy()

  async function moveByCopy(): Promise<MoveResult> {
    let done = 0
    let copiedFiles = 0
    let lastReport = 0
    const tick = (force = false) => {
      const now = Date.now()
      if (force || now - lastReport >= (options.progressIntervalMs ?? 100)) {
        lastReport = now
        report({ phase: 'copy', done, total })
      }
    }
    try {
      tick(true)
      for (const entry of entries) {
        if (entry.kind === 'dir') {
          await mkdir(join(to, entry.rel), { recursive: true })
        }
      }
      let next = 0
      let failure: unknown
      const worker = async () => {
        for (let entry = files[next++]; entry && failure === undefined; entry = files[next++]) {
          const source = join(from, entry.rel)
          const target = join(to, entry.rel)
          if (options.failAfterFiles !== undefined && copiedFiles >= options.failAfterFiles) {
            throw new Error('simulated copy failure')
          }
          if (entry.kind === 'link') {
            await copyLink(source, target)
            done += entry.size
          } else if (entry.size >= LARGE_FILE) {
            // 大文件按字节显示进度
            await retry(async () => {
              let copied = 0
              const input = createReadStream(source)
              input.on('data', (chunk) => {
                copied += chunk.length
                done += chunk.length
                tick()
              })
              try {
                await pipeline(input, createWriteStream(target))
              } catch (error) {
                done -= copied
                throw error
              }
            })
            // 保留权限（例如 Linux / macOS 上 node 的可执行位；copyFile 会自动保留）
            await chmod(target, entry.mode & 0o7777)
          } else {
            await retry(() => copyFile(source, target))
            done += entry.size
          }
          if (entry.kind === 'file') {
            const copied = await stat(target)
            if (copied.size !== entry.size) {
              throw new Error(`size mismatch after copying ${entry.rel}`)
            }
          }
          copiedFiles++
          tick()
        }
      }
      // 小文件很多（node_modules）：并发复制；一个出错其他的停下，等全部停下再撤销
      await Promise.all(
        Array.from({ length: 8 }, () =>
          worker().catch((error: unknown) => {
            failure ??= error
          })
        )
      )
      if (failure !== undefined) {
        throw failure
      }
      tick(true)
      await options.commit()
    } catch (error) {
      await rollbackCopy()
      throw error
    }
    report({ phase: 'cleanup', done: 0, total: 1 })
    const leftovers = await cleanupSource(from, [...names, ...cacheNames])
    report({ phase: 'cleanup', done: 1, total: 1 })
    return { method: 'copy', files: files.length, bytes: total, leftovers }
  }
}

/** 复制符号链接；没有权限建链接时（Windows 未开开发者模式）复制它指向的内容 */
const copyLink = async (source: string, target: string) => {
  const link = await readlink(source)
  try {
    await symlink(link, target)
  } catch {
    const real = resolve(dirname(source), link)
    const info = await stat(real).catch(() => null)
    if (info?.isFile()) {
      await copyFile(real, target)
    } else if (info?.isDirectory()) {
      const { cp } = await import('node:fs/promises')
      await cp(real, target, { recursive: true, dereference: true })
    }
  }
}

/** 下一次启动用来显示搬移进度的临时 userData（与真正的数据无关，可随时删除） */
export const moveSessionDir = () => join(tmpdir(), 'dafeiyu-data-move')
export const missingSessionDir = () => join(tmpdir(), 'dafeiyu-data-missing')
