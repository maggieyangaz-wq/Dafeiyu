/**
 * 结束一个进程和它派生的所有进程（不依赖 Electron，便于在 CI 中用普通 Node.js 测试）。
 *
 * DSH 会派生很多进程：工具命令、终端、它自己的子进程管理器等，有的是 detached 的（Mac / Linux 上自成一个进程组）。
 * 只结束 DSH 本身时，这些进程会留下来（成为孤儿进程，找不回来），继续占着 DSH 的文件。所以：
 *   1. 先记下整棵进程树（进程号 + 启动时间，防止进程号被别的程序重用时误杀）
 *   2. Windows：taskkill /t /f 结束整棵树；Mac / Linux：先发 SIGTERM，让 DSH 自己收拾，超时再 SIGKILL
 *   3. 等 DSH 本身真正退出，再把记下的进程里还活着的、以及这期间新派生出来的全部强制结束，直到一个不剩
 */
import { execFile, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'

export type ProcessEntry = { pid: number; ppid: number; started: string }

const run = (command: string, args: string[], timeout = 20_000) =>
  new Promise<string>((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout)))
    )
  })

/** 解析「进程号 父进程号 启动时间」一行一个的输出 */
export const parseProcessList = (text: string): ProcessEntry[] =>
  text
    .split(/\r?\n/)
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), started: match[3] }))

/** 电脑上所有进程：Windows 用 PowerShell 查 Win32_Process，Mac / Linux 用 ps */
export const listProcesses = async (platform: NodeJS.Platform = process.platform): Promise<ProcessEntry[]> => {
  if (platform === 'win32') {
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script =
      "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { $_.CreationDate.Ticks } else { 0 }) }"
    return parseProcessList(await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', script]))
  }
  return parseProcessList(await run('ps', ['-A', '-o', 'pid=,ppid=,lstart=']))
}

/**
 * 子进程不会比父进程更早启动。Windows 上父进程结束后，子进程记着的父进程号不会变，这个号码以后可能分给别的进程，
 * 所以只认启动得比父进程晚的。启动时间不是数字（Mac / Linux 的 ps，父进程结束后子进程会过继给别的进程）时不比较。
 */
const startedAfter = (child: ProcessEntry, parent: ProcessEntry) =>
  !/^\d+$/.test(child.started) || !/^\d+$/.test(parent.started) || BigInt(child.started) >= BigInt(parent.started)

/** roots 派生的所有进程（子进程、孙进程……，不含 roots 本身） */
export const descendantsOf = (list: ProcessEntry[], roots: ProcessEntry[]): ProcessEntry[] => {
  const children = new Map<number, ProcessEntry[]>()
  for (const entry of list) {
    if (entry.pid !== entry.ppid) {
      children.set(entry.ppid, [...(children.get(entry.ppid) ?? []), entry])
    }
  }
  const result: ProcessEntry[] = []
  const seen = new Set(roots.map((entry) => entry.pid))
  const queue = [...roots]
  while (queue.length) {
    const parent = queue.shift()!
    for (const child of children.get(parent.pid) ?? []) {
      if (!seen.has(child.pid) && startedAfter(child, parent)) {
        seen.add(child.pid)
        result.push(child)
        queue.push(child)
      }
    }
  }
  return result
}

const same = (a: ProcessEntry, b: ProcessEntry) => a.pid === b.pid && a.started === b.started

/**
 * 记下的进程（known，第一个是 DSH 本身）里还活着的（同一个进程号、同一个启动时间），加上它们现在派生出来的进程。
 * DSH 本身已经结束、它的进程号也没被别的进程占用时，Windows 上它留下的孤儿进程（父进程号还是它）也算。
 */
export const survivors = (now: ProcessEntry[], known: ProcessEntry[]): ProcessEntry[] => {
  const alive = known.filter((entry) => now.some((item) => same(item, entry)))
  const root = known[0]
  const roots = [...alive]
  if (root && !now.some((item) => item.pid === root.pid)) {
    roots.push(root)
  }
  const result = new Map(alive.map((entry) => [entry.pid, entry]))
  for (const entry of descendantsOf(now, roots)) {
    result.set(entry.pid, entry)
  }
  return [...result.values()]
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null

/** 等 child 退出，最多 timeout 毫秒；返回是否已经退出 */
const waitExit = (child: ChildProcess, timeout: number) =>
  new Promise<boolean>((resolve) => {
    if (exited(child)) {
      resolve(true)
      return
    }
    const onExit = () => {
      clearTimeout(timer)
      resolve(true)
    }
    const timer = setTimeout(() => {
      child.off('exit', onExit)
      resolve(exited(child))
    }, timeout)
    child.once('exit', onExit)
  })

export type StopTreeOptions = {
  platform?: NodeJS.Platform
  /** Mac / Linux：SIGTERM 之后等 DSH 自己退出的时间，超时再 SIGKILL */
  graceMs?: number
  /** 测试时替换 */
  list?: () => Promise<ProcessEntry[]>
}

/**
 * 结束 child 和它派生的所有进程，直到它们全部结束才返回（最多约半分钟）。
 * 返回最后还没结束的进程（正常情况下是空的）。查不了进程列表时只结束 child 本身。
 */
export const stopProcessTree = async (child: ChildProcess, options: StopTreeOptions = {}): Promise<ProcessEntry[]> => {
  const platform = options.platform ?? process.platform
  const list = options.list ?? (() => listProcesses(platform))
  const pid = child.pid
  if (!pid) {
    return []
  }
  const snapshot = async () => {
    try {
      return await list()
    } catch {
      return null
    }
  }
  const before = await snapshot()
  // 记下整棵树（第一个是 child 本身；记着启动时间，用来判断进程号有没有被别的进程重用）
  const self = before?.find((entry) => entry.pid === pid)
  const known = before && self ? [self, ...descendantsOf(before, [self])] : []

  const kill = async (pids: number[], force: boolean) => {
    if (!pids.length) {
      return
    }
    if (platform === 'win32') {
      // /t：连同子进程；/f：强制结束（DSH 在 Windows 上没有窗口，不能请它自己关闭）
      const args = [...pids.flatMap((item) => ['/pid', String(item)]), '/t', '/f']
      await run('taskkill', args).catch(() => {})
      return
    }
    for (const item of pids) {
      try {
        process.kill(item, force ? 'SIGKILL' : 'SIGTERM')
      } catch {
        // 已经结束了
      }
    }
  }

  if (!exited(child)) {
    if (platform === 'win32') {
      await kill([pid], true)
      await waitExit(child, 10_000)
    } else {
      // 先让 DSH 自己收拾（它会结束自己的工具和终端），不肯退出再强制
      await kill([pid], false)
      if (!(await waitExit(child, options.graceMs ?? 8000))) {
        await kill([pid], true)
        await waitExit(child, 5000)
      }
    }
  }
  if (!known.length) {
    return []
  }
  // DSH 本身结束了：记下的进程里还活着的、以及期间新派生的，全部强制结束，直到一个不剩
  let left: ProcessEntry[] = []
  for (let round = 0; round < 5; round++) {
    const now = await snapshot()
    if (!now) {
      return []
    }
    left = survivors(now, known)
    if (!left.length) {
      return []
    }
    for (const entry of left) {
      if (!known.some((item) => item.pid === entry.pid)) {
        known.push(entry)
      }
    }
    await kill(
      left.map((entry) => entry.pid),
      true
    )
    await sleep(500 * (round + 1))
  }
  return left
}
