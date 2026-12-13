/**
 * DSH 引擎用哪个、放在哪里（不依赖 Electron，便于在 CI 中用普通 Node.js 测试）。
 *
 * 两种方式，记在数据文件夹里的 dsh-engine.json：
 *   downloaded  大肥鱼自己下载的引擎（便携 Node.js + npm 安装的 @deepseek-ai/dsh，约 1 GB）。
 *               默认放在数据文件夹里的 dsh-engine，跟着数据存放位置一起搬；也可以单独指定一个下载文件夹，
 *               这时它和数据存放位置互不影响。
 *   existing    电脑上已经装好的 DSH，直接启动它，不再下载：
 *                 desktop  DeepSeek Harness 桌面版（官方安装包）：按它自带的 dsh 命令
 *                          （Windows：resources\runtime\cli\bin\dsh.cmd；
 *                          Mac：DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh）的方式，
 *                          用 ELECTRON_RUN_AS_NODE 运行
 *                 npm      npm 安装的 @deepseek-ai/dsh（例如 npm i -g），用电脑上 24.9 以上的 Node.js 运行
 *                 dafeiyu  另一份大肥鱼下载的引擎（例如以前的数据文件夹里的 dsh-engine）
 *
 * DSH 自己的数据（会话、设置、凭据，DSH_HOME = 数据文件夹\dsh-home）不管用哪个引擎都放在数据文件夹里，
 * 跟着数据存放位置走；用已有的 DSH 时不会读写那个 DSH 自己的数据。
 */
import { execFile } from 'node:child_process'
import * as nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type {
  DshFolderPlan,
  ExistingDsh,
  ExistingDshCheck,
} from '../../src/platform/desktopApi.js'
import {
  canWrite,
  dataSize,
  deviceOf,
  freeSpace,
  isInside,
  isRoot,
  isWin,
  listNames,
  meaningfulNames,
  nearestExisting,
  realTempDir,
  samePath,
  type PathOptions,
} from './dataLocation.js'

/**
 * 这个文件里的文件操作都不经过 Electron 的 asar 支持。
 * 在大肥鱼（Electron）里读 DSH 桌面版 app.asar 里的文件、甚至只是看一下 app.asar 在不在，Electron 都会把整个
 * app.asar 打开并且一直开着（直到大肥鱼退出），停止 DSH 也不会关：Windows 上 DSH 桌面版自己的安装程序因此删不掉、
 * 换不了这个文件，一直没法更新。用 original-fs（普通 Node.js 里没有它，就是 node:fs）读完就关。
 */
const fs: typeof nodeFs = (() => {
  if (process.versions.electron) {
    try {
      return require('original-fs') as typeof nodeFs
    } catch {
      // 不是 Electron 的主进程
    }
  }
  return nodeFs
})()
const { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } = fs
const { readdir, readFile, rm, rmdir } = fs.promises

/**
 * 从 asar 包里读一个文件（asar 格式：8 字节的头部长度，接着是 JSON 格式的目录，文件内容在目录后面）。
 * 只读这一个文件，读完就关掉；不是 asar、找不到或者太大时返回 null。
 */
export const readAsarFile = async (archive: string, inner: string[], maxBytes = 4 * 1024 * 1024): Promise<Buffer | null> => {
  let handle: nodeFs.promises.FileHandle | undefined
  try {
    handle = await fs.promises.open(archive, 'r')
    const head = Buffer.alloc(16)
    if ((await handle.read(head, 0, 16, 0)).bytesRead !== 16 || head.readUInt32LE(0) !== 4) {
      return null
    }
    const headerSize = head.readUInt32LE(4)
    const jsonSize = head.readUInt32LE(12)
    if (jsonSize + 8 > headerSize || jsonSize > 512 * 1024 * 1024) {
      return null
    }
    const json = Buffer.alloc(jsonSize)
    if ((await handle.read(json, 0, jsonSize, 16)).bytesRead !== jsonSize) {
      return null
    }
    type Entry = { files?: Record<string, Entry>; size?: number; offset?: string; unpacked?: boolean }
    let entry: Entry | undefined = JSON.parse(json.toString('utf8')) as Entry
    for (const name of inner) {
      entry = entry?.files?.[name]
    }
    if (!entry || entry.files || typeof entry.size !== 'number' || entry.size > maxBytes) {
      return null
    }
    if (entry.unpacked) {
      return await readFile(join(`${archive}.unpacked`, ...inner))
    }
    const data = Buffer.alloc(entry.size)
    const offset = 8 + headerSize + Number(entry.offset ?? 0)
    if ((await handle.read(data, 0, entry.size, offset)).bytesRead !== entry.size) {
      return null
    }
    return data
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** 记录用哪个引擎的文件，放在数据文件夹里 */
export const ENGINE_CONFIG_FILE = 'dsh-engine.json'
/** 默认下载文件夹：数据文件夹里的 dsh-engine；选的文件夹里已有别的文件时也用这个名字建子文件夹 */
export const ENGINE_FOLDER = 'dsh-engine'
/** dsh 要求的最低 Node.js 版本 */
export const MIN_NODE = [24, 9, 0] as const

export type EngineConfig = {
  use: 'downloaded' | 'existing'
  /** 大肥鱼下载引擎的文件夹；没有时用数据文件夹里的 dsh-engine */
  downloadDir?: string
  /** 选过的已有 DSH */
  existing?: ExistingDsh
}

type Platform = NodeJS.Platform

// ---------- 配置 ----------

export const defaultEngineDir = (dataDir: string) => join(dataDir, ENGINE_FOLDER)

const isExistingDsh = (value: unknown): value is ExistingDsh => {
  const item = value as ExistingDsh | null
  return (
    typeof item === 'object' &&
    item !== null &&
    ['desktop', 'npm', 'dafeiyu'].includes(item.kind) &&
    typeof item.root === 'string' &&
    typeof item.command === 'string' &&
    Array.isArray(item.args) &&
    item.args.every((arg) => typeof arg === 'string') &&
    typeof item.env === 'object' &&
    item.env !== null
  )
}

export const readEngineConfig = (dataDir: string): EngineConfig => {
  try {
    const value = JSON.parse(readFileSync(join(dataDir, ENGINE_CONFIG_FILE), 'utf8')) as Partial<EngineConfig>
    const existing = isExistingDsh(value.existing) ? value.existing : undefined
    const downloadDir =
      typeof value.downloadDir === 'string' && isAbsolute(value.downloadDir) ? resolve(value.downloadDir) : undefined
    return {
      use: value.use === 'existing' && existing ? 'existing' : 'downloaded',
      ...(downloadDir ? { downloadDir } : {}),
      ...(existing ? { existing } : {}),
    }
  } catch {
    return { use: 'downloaded' }
  }
}

/** 先写临时文件再改名，断电也不会留下半个配置文件 */
export const writeEngineConfig = (dataDir: string, config: EngineConfig) => {
  const file = join(dataDir, ENGINE_CONFIG_FILE)
  const temp = `${file}.tmp`
  const clean: EngineConfig = { use: config.use }
  if (config.downloadDir && !samePath(config.downloadDir, defaultEngineDir(dataDir))) {
    clean.downloadDir = resolve(config.downloadDir)
  }
  if (config.existing) {
    clean.existing = config.existing
  }
  writeFileSync(temp, `${JSON.stringify(clean, null, 2)}\n`)
  renameSync(temp, file)
}

export const downloadEngineDir = (dataDir: string, config: EngineConfig) =>
  config.downloadDir ? resolve(config.downloadDir) : defaultEngineDir(dataDir)

// ---------- 大肥鱼下载的引擎（node + pkg） ----------

export const engineNodeDir = (dir: string) => join(dir, 'node')

export const engineNodeBinary = (dir: string, platform: Platform = process.platform) =>
  platform === 'win32' ? join(dir, 'node', 'node.exe') : join(dir, 'node', 'bin', 'node')

export const enginePackageDir = (dir: string) => join(dir, 'pkg', 'node_modules', '@deepseek-ai', 'dsh')

/** 文件夹里有一份装好的大肥鱼引擎 */
export const hasDownloadedEngine = (dir: string, platform: Platform = process.platform) =>
  existsSync(engineNodeBinary(dir, platform)) && existsSync(join(enginePackageDir(dir), 'package.json'))

/** 引擎文件夹里属于引擎的条目（卸载、搬走时只动这些，不动用户放进去的别的文件） */
const isEngineEntry = (name: string) =>
  ['node', 'pkg', 'pkg.new', 'pkg.old', 'node-version.json'].includes(name.toLowerCase()) ||
  /^node-v[\w.-]+\.(zip|tar\.gz)$/i.test(name)

/** 删除下载的引擎；文件夹空了就把它也删掉。返回没删掉的条目数 */
export const removeEngineFiles = async (dir: string) => {
  const names = (await listNames(dir)) ?? []
  let leftovers = 0
  for (const name of names.filter(isEngineEntry)) {
    try {
      await rm(join(dir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch {
      leftovers++
    }
  }
  const rest = await listNames(dir)
  if (rest && meaningfulNames(rest).length === 0) {
    for (const name of rest) {
      await rm(join(dir, name), { force: true }).catch(() => {})
    }
    await rmdir(dir).catch(() => {})
  }
  return leftovers
}

// ---------- 版本 ----------

export const parseNodeVersion = (text: string) => {
  const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(text)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

/** 满足 dsh 的要求（>= 24.9.0） */
export const nodeSatisfies = (version: string) => {
  const parts = parseNodeVersion(version)
  if (!parts) {
    return false
  }
  for (let i = 0; i < 3; i++) {
    if (parts[i] !== MIN_NODE[i]) {
      return parts[i] > MIN_NODE[i]
    }
  }
  return true
}

type Semver = { main: [number, number, number]; pre: string[] }

const parseSemver = (text: string): Semver | null => {
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/.exec(text)
  return match
    ? { main: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].split('.') : [] }
    : null
}

/**
 * 按 semver 比较两个版本号（dsh 的版本带预发布后缀，例如 0.2.2-rc.5 < 0.2.2 < 0.2.3-alpha.1）。
 * a 新返回正数，a 旧返回负数，一样返回 0；认不出的版本号返回 undefined。
 */
export const compareVersions = (a: string, b: string): number | undefined => {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (!left || !right) {
    return undefined
  }
  for (let i = 0; i < 3; i++) {
    if (left.main[i] !== right.main[i]) {
      return left.main[i] - right.main[i]
    }
  }
  // 没有预发布后缀的比带后缀的新
  if (!left.pre.length || !right.pre.length) {
    return right.pre.length - left.pre.length
  }
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i]
    const y = right.pre[i]
    if (x === undefined || y === undefined) {
      return x === undefined ? -1 : 1
    }
    if (x === y) {
      continue
    }
    const xNum = /^\d+$/.test(x)
    const yNum = /^\d+$/.test(y)
    if (xNum && yNum) {
      return Number(x) - Number(y)
    }
    if (xNum !== yNum) {
      return xNum ? -1 : 1
    }
    return x < y ? -1 : 1
  }
  return 0
}

/** 补全成三段：24 → 24.0.0，24.9 → 24.9.0 */
const fullVersion = (text: string) => {
  const parts = text.replace(/^v/, '').split('-')[0].split('.')
  while (parts.length < 3) {
    parts.push('0')
  }
  return parts.slice(0, 3).join('.')
}

const satisfiesComparator = (version: string, comparator: string): boolean | undefined => {
  const match = /^(>=|<=|>|<|=|\^|~)?\s*v?(\d+(?:\.(?:\d+|x|\*))?(?:\.(?:\d+|x|\*))?)$/.exec(comparator)
  if (!match) {
    return undefined
  }
  const op = match[1] ?? ''
  const wildcard = /[x*]/.test(match[2])
  const base = fullVersion(match[2].replace(/\.(x|\*)/g, ''))
  const [major, minor] = base.split('.').map(Number)
  const order = compareVersions(version, base)
  if (order === undefined) {
    return undefined
  }
  const [vMajor, vMinor] = version.replace(/^v/, '').split('.').map(Number)
  switch (op) {
    case '>=':
      return order >= 0
    case '>':
      return order > 0
    case '<':
      return order < 0
    case '<=':
      return order <= 0
    case '^':
      return order >= 0 && vMajor === major && (major > 0 || vMinor === minor)
    case '~':
      return order >= 0 && vMajor === major && vMinor === minor
    default: {
      // 24、24.x、24.9 这样不完整的写法按前缀匹配
      const given = match[2].split('.').filter((part) => /^\d+$/.test(part)).length
      if (wildcard || given < 3) {
        return vMajor === major && (given < 2 || vMinor === minor)
      }
      return order === 0
    }
  }
}

/**
 * Node.js 版本是否满足 package.json 里 engines.node 的写法，例如 ">=24.9.0"、"^24.22.3 || >=26.13.1"。
 * 认不出的写法当作满足（交给 npm 自己判断），不因为看不懂就拦住更新。
 */
export const nodeSatisfiesRange = (version: string, range: string | undefined) => {
  if (!range?.trim() || range.trim() === '*') {
    return true
  }
  let unknown = false
  for (const alternative of range.split('||')) {
    const comparators = alternative.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/).filter(Boolean)
    const results = comparators.map((comparator) => satisfiesComparator(version, comparator))
    if (!results.length || results.some((result) => result === undefined)) {
      unknown = true
      continue
    }
    if (results.every(Boolean)) {
      return true
    }
  }
  return unknown
}

/** 运行 node --version；运行不了返回 undefined */
export const probeNode = (binary: string, timeoutMs = 10_000) =>
  new Promise<string | undefined>((resolveProbe) => {
    execFile(binary, ['--version'], { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
      const version = String(stdout ?? '').trim()
      resolveProbe(!error && parseNodeVersion(version) ? version : undefined)
    })
  })

const readJson = async (path: string): Promise<Record<string, unknown> | null> => {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const isFile = (path: string) => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

const ancestors = (path: string, levels: number) => {
  const result: string[] = []
  let current = resolve(path)
  for (let i = 0; i < levels; i++) {
    const parent = dirname(current)
    if (parent === current) {
      break
    }
    result.push(parent)
    current = parent
  }
  return result
}

// ---------- DSH 桌面版 ----------

/** 桌面版自带的 dsh 命令（相对安装文件夹） */
const DESKTOP_CLI = ['resources', 'runtime', 'cli', 'bin', 'dsh.cmd']
const DESKTOP_HOST_CLI = ['dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js']

type Launch = { command: string; args: string[]; env: Record<string, string> }

/**
 * 读出 .cmd 启动脚本实际运行的命令：`set "NAME=VALUE"` 是环境变量，带 %* 的那一行是命令。
 * 只认 %~dp0（脚本所在文件夹）这一种变量，其余带 % 的内容不处理。
 */
export const parseCmdLauncher = (text: string, binDir: string, platform: Platform = process.platform): Launch | null => {
  const env: Record<string, string> = {}
  let launchLine: string | undefined
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    const quoted = /^set\s+"([A-Za-z_][\w]*)=([^"]*)"$/i.exec(line)
    const plain = /^set\s+([A-Za-z_][\w]*)=(\S*)$/i.exec(line)
    const assignment = quoted ?? plain
    if (assignment) {
      if (!/[%!]/.test(assignment[2])) {
        env[assignment[1]] = assignment[2]
      }
      continue
    }
    if (!launchLine && line.includes('%*')) {
      launchLine = line
    }
  }
  if (!launchLine) {
    return null
  }
  const expand = (token: string) => {
    let value = token.replaceAll('%~dp0', `${binDir}${sep}`)
    if (platform !== 'win32') {
      value = value.replaceAll('\\', '/')
    }
    return value
  }
  const tokens = [...launchLine.matchAll(/"([^"]*)"|(\S+)/g)]
    .map((match) => match[1] ?? match[2])
    .filter((token) => token !== '%*')
  const [command, ...args] = tokens
  if (!command?.includes('%~dp0') || !/\.exe$/i.test(command) || args.some((arg) => /%(?!~dp0)/.test(arg))) {
    return null
  }
  return {
    command: resolve(expand(command)),
    args: args.map((arg) => (arg.includes('%~dp0') ? resolve(expand(arg)) : arg)),
    env,
  }
}

/**
 * 读出 Mac 版 dsh 启动脚本（sh）实际运行的命令，例如
 *   ELECTRON_RUN_AS_NODE=1 exec "$resources/../MacOS/DeepSeek Harness" --expose-internals "$resources/app.asar/…/cli.js" "$@"
 * 只认 $resources（Contents/Resources）这一个变量，其余带 $ 的内容不处理。
 */
export const parseShLauncher = (text: string, resourcesDir: string): Launch | null => {
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => /(^|\s)exec\s/.test(item) && item.includes('"$@"'))
  if (!line) {
    return null
  }
  const tokens = [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2])
  const execAt = tokens.indexOf('exec')
  if (execAt === -1) {
    return null
  }
  const env: Record<string, string> = {}
  for (const token of tokens.slice(0, execAt)) {
    const assignment = /^([A-Za-z_]\w*)=([^$`]*)$/.exec(token)
    if (!assignment) {
      return null
    }
    env[assignment[1]] = assignment[2]
  }
  const expand = (token: string) => token.replaceAll('${resources}', resourcesDir).replaceAll('$resources', resourcesDir)
  const [command, ...args] = tokens.slice(execAt + 1).filter((token) => token !== '$@')
  if (!command?.startsWith('$resources') || args.some((arg) => expand(arg).includes('$'))) {
    return null
  }
  return {
    command: resolve(expand(command)),
    args: args.map((arg) => (arg.startsWith('$resources') ? resolve(expand(arg)) : arg)),
    env,
  }
}

/** Mac 版 DSH 桌面版：DeepSeek Harness.app，root 是 .app 本身 */
const inspectMacDesktopApp = async (root: string): Promise<ExistingDsh | null> => {
  const resources = join(root, 'Contents', 'Resources')
  const cliFile = join(resources, 'runtime', 'cli', 'bin', 'dsh')
  let text: string
  try {
    text = await readFile(cliFile, 'utf8')
  } catch {
    return null
  }
  let launch = parseShLauncher(text, resources)
  if (!launch || !isFile(launch.command)) {
    // 读不懂启动脚本时按 0.2 版的布局：Contents/MacOS 里唯一的可执行文件
    const names = await readdir(join(root, 'Contents', 'MacOS')).catch(() => [] as string[])
    const exe = names.find((name) => !name.startsWith('.'))
    if (!exe) {
      return null
    }
    launch = {
      command: join(root, 'Contents', 'MacOS', exe),
      args: ['--expose-internals', join(resources, 'app.asar', ...DESKTOP_HOST_CLI)],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }
  }
  if (!isFile(launch.command) || !existsSync(join(resources, 'app.asar'))) {
    return null
  }
  return desktopInfo(root, resources, launch)
}

/** 桌面版的版本号（runtime.json / versions.json / app.asar 里的 dsh 包） */
const desktopInfo = async (root: string, resources: string, launch: Launch): Promise<ExistingDsh> => {
  const runtime = await readJson(join(resources, 'runtime', 'primary-runtime', 'runtime.json'))
  const versions = await readJson(join(resources, 'runtime', 'versions.json'))
  // 直接从 app.asar 里读 dsh 包的版本号；读不到时用桌面版的版本号
  const packageJson = await readAsarFile(join(resources, 'app.asar'), [
    'dsh',
    'node_modules',
    '@deepseek-ai',
    'dsh',
    'package.json',
  ])
  let dshPackage: Record<string, unknown> | null = null
  try {
    dshPackage = packageJson ? (JSON.parse(packageJson.toString('utf8')) as Record<string, unknown>) : null
  } catch {
    // 不是 JSON
  }
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
  const nodeVersion = text(runtime?.node) ?? text(versions?.node)
  return {
    kind: 'desktop',
    root: resolve(root),
    command: launch.command,
    args: launch.args,
    env: launch.env,
    dshVersion: text(dshPackage?.version) ?? text(runtime?.desktopVersion),
    nodeVersion: nodeVersion ? `v${nodeVersion.replace(/^v/, '')}` : undefined,
  }
}

/** 文件夹是 DSH 桌面版的安装文件夹（Mac：DeepSeek Harness.app）：返回启动方式 */
export const inspectDesktopInstall = async (
  root: string,
  platform: Platform = process.platform
): Promise<ExistingDsh | null> => {
  if (platform === 'darwin' && /\.app$/i.test(root)) {
    return inspectMacDesktopApp(root)
  }
  const cliFile = join(root, ...DESKTOP_CLI)
  let text: string
  try {
    text = await readFile(cliFile, 'utf8')
  } catch {
    return null
  }
  let launch = parseCmdLauncher(text, dirname(cliFile), platform)
  if (!launch || !isFile(launch.command)) {
    // 读不懂启动脚本时按 0.2 版的布局
    const exe = (await readdir(root).catch(() => [] as string[])).find(
      (name) => /\.exe$/i.test(name) && !/^(uninstall|elevate)/i.test(name)
    )
    if (!exe) {
      return null
    }
    launch = {
      command: join(root, exe),
      args: ['--expose-internals', join(root, 'resources', 'app.asar', ...DESKTOP_HOST_CLI)],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }
  }
  if (!isFile(launch.command) || !existsSync(join(root, 'resources', 'app.asar'))) {
    return null
  }
  return desktopInfo(root, join(root, 'resources'), launch)
}

// ---------- npm 安装的 dsh ----------

const DSH_PACKAGE = ['node_modules', '@deepseek-ai', 'dsh']

const isDshPackage = async (dir: string) => (await readJson(join(dir, 'package.json')))?.name === '@deepseek-ai/dsh'

/** dsh 包所在的“安装位置”：node_modules\@deepseek-ai\dsh 往上三层（大肥鱼的布局再往上一层） */
const packageRoot = (pkgDir: string) => {
  const parts = resolve(pkgDir).split(/[\\/]/)
  const n = parts.length
  if (n >= 4 && parts[n - 1] === 'dsh' && parts[n - 2] === '@deepseek-ai' && parts[n - 3] === 'node_modules') {
    const prefix = dirname(dirname(dirname(resolve(pkgDir))))
    // 大肥鱼的引擎：<root>\pkg\node_modules\@deepseek-ai\dsh；Unix 的 npm 全局：<prefix>/lib/node_modules/…
    if (['pkg', 'lib'].includes(basename(prefix).toLowerCase())) {
      return dirname(prefix)
    }
    return prefix
  }
  return resolve(pkgDir)
}

const pathKey = (env: NodeJS.ProcessEnv) =>
  Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'

export const pathDirs = (env: NodeJS.ProcessEnv, platform: Platform = process.platform) =>
  (env[pathKey(env)] ?? '')
    .split(platform === 'win32' ? ';' : ':')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => dir && isAbsolute(dir))

/** 可能运行 dsh 的 Node.js：包附近自带的、PATH 里的、Windows 默认安装位置的 */
const nodeCandidates = (pkgDir: string, env: NodeJS.ProcessEnv, platform: Platform) => {
  const names = platform === 'win32' ? ['node.exe', join('node', 'node.exe')] : [join('bin', 'node'), join('node', 'bin', 'node')]
  const result: string[] = []
  for (const dir of ancestors(pkgDir, 6)) {
    for (const name of names) {
      result.push(join(dir, name))
    }
  }
  for (const dir of pathDirs(env, platform)) {
    result.push(join(dir, platform === 'win32' ? 'node.exe' : 'node'))
  }
  if (platform === 'win32') {
    for (const key of ['ProgramFiles', 'ProgramW6432']) {
      if (env[key]) {
        result.push(join(env[key], 'nodejs', 'node.exe'))
      }
    }
  }
  const seen = new Set<string>()
  return result.filter((path) => {
    const key = platform === 'win32' ? path.toLowerCase() : path
    if (seen.has(key) || !isFile(path)) {
      return false
    }
    seen.add(key)
    return true
  })
}

export type InspectOptions = {
  platform?: Platform
  env?: NodeJS.ProcessEnv
  /** 运行 node --version（测试时替换） */
  probe?: (binary: string) => Promise<string | undefined>
  /** 大肥鱼现在的下载文件夹：选到它时提示“这就是现在的位置” */
  downloadDir?: string
}

const inspectPackage = async (pkgDir: string, options: InspectOptions): Promise<ExistingDshCheck> => {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const pkg = (await readJson(join(pkgDir, 'package.json'))) ?? {}
  const dshVersion = typeof pkg.version === 'string' ? pkg.version : undefined
  const bin = pkg.bin
  const relative = typeof bin === 'string' ? bin : (bin as Record<string, string> | undefined)?.dsh
  const entry = join(pkgDir, relative ?? 'lib/bin.js')
  const root = packageRoot(pkgDir)
  if (options.downloadDir && samePath(root, options.downloadDir, { platform })) {
    return { ok: false, reason: 'is-current', path: root, dshVersion }
  }
  // 大肥鱼下载的引擎：用它自带的 Node.js
  if (samePath(pkgDir, enginePackageDir(root), { platform }) && hasDownloadedEngine(root, platform)) {
    const info = await readJson(join(root, 'node-version.json'))
    return {
      ok: true,
      dsh: {
        kind: 'dafeiyu',
        root,
        command: engineNodeBinary(root, platform),
        args: [entry],
        env: {},
        dshVersion,
        nodeVersion: typeof info?.version === 'string' ? info.version : undefined,
      },
    }
  }
  const probe = options.probe ?? probeNode
  let tooOld: string | undefined
  for (const node of nodeCandidates(pkgDir, env, platform)) {
    const version = await probe(node)
    if (!version) {
      continue
    }
    if (nodeSatisfies(version)) {
      return {
        ok: true,
        dsh: { kind: 'npm', root, command: node, args: [entry], env: {}, dshVersion, nodeVersion: version },
      }
    }
    tooOld ??= version
  }
  return tooOld
    ? { ok: false, reason: 'old-node', path: root, dshVersion, nodeVersion: tooOld }
    : { ok: false, reason: 'no-node', path: root, dshVersion }
}

/**
 * 检查用户选的文件夹里有没有能用的 DSH。可以选：
 *   DSH 桌面版的安装文件夹（或它里面的 resources 等子文件夹，或装着它的上一级文件夹；
 *   Mac 上是 DeepSeek Harness.app 或「应用程序」文件夹）
 *   npm 的安装位置（%APPDATA%\npm、Node.js 文件夹等，里面有 node_modules\@deepseek-ai\dsh），或 dsh 包本身
 *   大肥鱼的引擎文件夹（dsh-engine），或另一个大肥鱼数据文件夹
 */
export const inspectExistingDsh = async (picked: string, options: InspectOptions = {}): Promise<ExistingDshCheck> => {
  const platform = options.platform ?? process.platform
  const path = resolve(picked)
  // 1. DSH 桌面版（Mac 的 .app 里层级更深：Contents/Resources/runtime/cli/bin/dsh）
  for (const dir of [path, ...ancestors(path, platform === 'darwin' ? 6 : 4)]) {
    const desktop = await inspectDesktopInstall(dir, platform)
    if (desktop) {
      return { ok: true, dsh: desktop }
    }
  }
  const children = isDirectory(path)
    ? (await readdir(path, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory())
    : []
  for (const child of children) {
    const desktop = await inspectDesktopInstall(join(path, child.name), platform)
    if (desktop) {
      return { ok: true, dsh: desktop }
    }
  }
  // 2. dsh 包
  const candidates = [
    path,
    join(path, ...DSH_PACKAGE),
    join(path, 'pkg', ...DSH_PACKAGE),
    join(path, 'lib', ...DSH_PACKAGE),
    join(path, ENGINE_FOLDER, 'pkg', ...DSH_PACKAGE),
    // Unix 的 npm 全局安装：PATH 里的 <prefix>/bin，包在 <prefix>/lib/node_modules
    join(dirname(path), 'lib', ...DSH_PACKAGE),
    ...ancestors(path, 3),
  ]
  for (const dir of candidates) {
    if (await isDshPackage(dir)) {
      return inspectPackage(dir, options)
    }
  }
  return { ok: false, reason: 'not-found', path }
}

// ---------- 自动查找 ----------

/** 解析 reg query 的输出：每个注册表项的值 */
export const parseRegQuery = (text: string) => {
  const entries: Record<string, string>[] = []
  let current: Record<string, string> | null = null
  for (const line of text.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) {
      current = {}
      entries.push(current)
      continue
    }
    const value = /^\s+(.+?)\s+REG_(?:SZ|EXPAND_SZ)\s+(.*)$/.exec(line)
    if (value && current) {
      current[value[1]] = value[2].trim()
    }
  }
  return entries
}

const UNINSTALL_KEYS = [
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
]

/** Windows 已安装程序列表里 DSH 桌面版的安装位置 */
export const registryInstallLocations = async (): Promise<string[]> => {
  const locations: string[] = []
  for (const key of UNINSTALL_KEYS) {
    const output = await new Promise<string>((resolveQuery) => {
      execFile(
        'reg',
        ['query', key, '/s'],
        { windowsHide: true, timeout: 15_000, maxBuffer: 32 * 1024 * 1024 },
        (_error, stdout) => resolveQuery(String(stdout ?? ''))
      )
    })
    for (const entry of parseRegQuery(output)) {
      if (!/deepseek\s*harness|^dsh\b/i.test(entry.DisplayName ?? '')) {
        continue
      }
      if (entry.InstallLocation) {
        locations.push(entry.InstallLocation.replace(/^"(.*)"$/, '$1'))
      }
      // 没有 InstallLocation 时从图标或卸载程序的路径推出来
      for (const value of [entry.DisplayIcon, entry.UninstallString]) {
        const exe = /^"?([^"]+?\.exe)/i.exec(value ?? '')?.[1]
        if (exe) {
          locations.push(dirname(exe))
        }
      }
    }
  }
  return locations
}

export type DetectOptions = InspectOptions & {
  /** 已安装程序列表里的位置（测试时替换；默认 Windows 上查询注册表） */
  installLocations?: () => Promise<string[]>
}

/** 自动查找电脑上已装好的 DSH：DSH 桌面版的常见安装位置和已安装程序列表、npm 全局安装、PATH 里的 dsh 命令 */
export const detectExistingDsh = async (options: DetectOptions = {}): Promise<ExistingDsh[]> => {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const places: string[] = []
  if (platform === 'win32') {
    for (const base of [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env.ProgramW6432]) {
      if (base) {
        places.push(join(base, 'DeepSeek Harness'))
      }
    }
    places.push(...(await (options.installLocations ?? registryInstallLocations)().catch(() => [])))
    if (env.APPDATA) {
      places.push(join(env.APPDATA, 'npm'))
    }
  }
  if (platform === 'darwin') {
    // 「应用程序」文件夹（系统的和用户自己的）里的 DeepSeek Harness.app
    for (const base of ['/Applications', env.HOME && join(env.HOME, 'Applications')]) {
      if (base) {
        places.push(join(base, 'DeepSeek Harness.app'))
      }
    }
  }
  for (const dir of pathDirs(env, platform)) {
    const command = join(dir, platform === 'win32' ? 'dsh.cmd' : 'dsh')
    if (existsSync(command)) {
      places.push(dir)
      // 链接到别处的 dsh 命令（例如 DSH 桌面版装到 PATH 里的命令）：也看它实际所在的位置
      if (platform !== 'win32') {
        try {
          const real = realpathSync(command)
          if (real !== command) {
            places.push(dirname(real))
          }
        } catch {
          // 断开的链接
        }
      }
    }
  }
  const found: ExistingDsh[] = []
  const seen = new Set<string>()
  const key = (path: string) => (platform === 'win32' ? resolve(path).toLowerCase() : resolve(path))
  for (const place of places) {
    if (seen.has(key(place)) || !isDirectory(place)) {
      continue
    }
    seen.add(key(place))
    const check = await inspectExistingDsh(place, options)
    if (check.ok && !found.some((item) => key(item.root) === key(check.dsh.root))) {
      found.push(check.dsh)
    }
  }
  return found
}

/** 启动前重新检查已有的 DSH（可能升级、搬走或卸载了）；找不到时返回 null */
export const refreshExistingDsh = async (dsh: ExistingDsh, options: InspectOptions = {}) => {
  const check = await inspectExistingDsh(dsh.root, { ...options, downloadDir: undefined })
  return check.ok ? check.dsh : null
}

// ---------- 更改下载文件夹 ----------

export type EngineFolderOptions = PathOptions & {
  /** 用户在对话框里选的文件夹 */
  picked: string
  /** 就用 picked 本身，不自动加 dsh-engine 子文件夹 */
  exact?: boolean
  /** 现在的下载文件夹 */
  current: string
  /** 数据文件夹（默认下载文件夹在它里面） */
  dataDir: string
  /** 大肥鱼的安装文件夹 */
  installDir: string
  tempDir?: string
  /** 测试用：覆盖剩余空间、按跨磁盘处理 */
  freeBytes?: number
  otherVolume?: boolean
}

/** 下载一份引擎大约需要的空间（Node.js + dsh 约 1.1 GB，留些余量） */
const DOWNLOAD_BYTES = 1.5 * 1024 ** 3

/** 只有引擎自己的文件（例如上次没装完留下的），可以直接覆盖 */
const onlyEngineEntries = (names: string[]) => meaningfulNames(names).every(isEngineEntry)

/**
 * 检查选好的下载文件夹能不能用，并算出实际要用的路径：
 *   - 里面已经有大肥鱼下载的引擎 → 直接用（use-existing）
 *   - 空文件夹 → 就用它；磁盘根目录或已有别的文件 → 在里面建 dsh-engine 子文件夹
 *   - 现在的位置有装好的引擎时搬过去（move），还没下载过就只记下位置（empty）
 */
export const planEngineFolder = async (options: EngineFolderOptions): Promise<DshFolderPlan> => {
  const platform = options.platform ?? process.platform
  const picked = resolve(options.picked)
  const current = resolve(options.current)
  const dataDir = resolve(options.dataDir)
  const defaultDir = defaultEngineDir(dataDir)
  let target = picked
  if (!options.exact && !samePath(picked, defaultDir, options) && !hasDownloadedEngine(picked, platform)) {
    const names = await listNames(picked)
    if (isRoot(picked) || (names && !onlyEngineEntries(names))) {
      target = join(picked, ENGINE_FOLDER)
    }
  }
  const reject = (
    reason: Extract<DshFolderPlan, { ok: false }>['reason'],
    extra: { needBytes?: number; freeBytes?: number } = {}
  ): DshFolderPlan => ({ ok: false, reason, target, ...extra })

  const targetIsDefault = samePath(target, defaultDir, options)
  if (samePath(target, current, options)) {
    return reject('same')
  }
  if (isInside(target, current, options)) {
    return reject('inside-current')
  }
  if (!targetIsDefault && (samePath(target, dataDir, options) || isInside(target, dataDir, options))) {
    return reject('inside-data')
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
  const temps = options.tempDir ? [options.tempDir] : [tmpdir(), realTempDir()]
  if (temps.some((temp) => samePath(target, temp, options) || isInside(target, temp, options))) {
    return reject('temp')
  }

  const currentInstalled = hasDownloadedEngine(current, platform)
  const existingNames = await listNames(target)
  let mode: 'move' | 'use-existing' | 'empty' = currentInstalled ? 'move' : 'empty'
  if (existingNames && hasDownloadedEngine(target, platform)) {
    mode = 'use-existing'
  } else if (existingNames && !onlyEngineEntries(existingNames)) {
    return reject('not-empty')
  } else if (isInside(current, target, options)) {
    return reject('not-empty')
  }

  const probeDir = existingNames ? target : nearestExisting(target)
  if (!probeDir || !(await canWrite(probeDir))) {
    return reject('not-writable')
  }
  const sizeBytes = mode === 'move' ? await dataSize(current) : 0
  const currentDevice = deviceOf(nearestExisting(current) ?? current)
  const sameVolume =
    !options.otherVolume && currentDevice !== undefined && currentDevice === deviceOf(probeDir)
  const needBytes =
    mode === 'move' ? (sameVolume ? 0 : sizeBytes + 200 * 1024 ** 2) : mode === 'empty' ? DOWNLOAD_BYTES : 0
  if (needBytes > 0) {
    const free = options.freeBytes ?? (await freeSpace(probeDir))
    if (free !== undefined && free < needBytes) {
      return reject('no-space', { needBytes, freeBytes: free })
    }
  }
  return { ok: true, mode, current, target, targetIsDefault, currentInstalled, sizeBytes, sameVolume }
}
