/**
 * DSH 引擎管理（不依赖 Electron，便于在 CI 中用普通 Node.js 测试）：
 * 1. 下载便携版 Node.js 24（dsh 要求 Node >= 24.9）
 * 2. 用其中的 npm 安装官方发布的 @deepseek-ai/dsh
 * 3. 以 `dsh web --no-open --port 0` 启动 Web 工作台，解析带 token 的访问地址
 *
 * 也可以不下载，直接启动电脑上已有的 DSH（DSH 桌面版、npm 安装的 dsh），见 dshEngine.ts。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type {
  DshEvent,
  DshInstallOptions,
  DshStatus,
  DshUpdateInfo,
  ExistingDsh,
} from '../../src/platform/desktopApi.js'
import {
  compareVersions,
  engineNodeBinary,
  engineNodeDir,
  enginePackageDir,
  nodeSatisfiesRange,
  removeEngineFiles,
} from './dshEngine.js'
import { stopProcessTree } from './processTree.js'
import { extractAll } from './zip.js'

export type FetchLike = (url: string) => Promise<Response>

export type DshCoreOptions = {
  /** 大肥鱼下载引擎的文件夹（Node.js 运行时与 dsh 包） */
  baseDir: string
  /** 设置了就不用下载的引擎，直接启动电脑上已有的这个 DSH */
  existing?: ExistingDsh
  /** 启动前重新检查已有的 DSH（可能升级、搬走或卸载了），找不到返回 null */
  refreshExisting?: (dsh: ExistingDsh) => Promise<ExistingDsh | null>
  /** DSH_HOME：dsh 的配置、凭据与会话 */
  homeDir: string
  /**
   * 代替系统「文档」文件夹，让 DSH 第一次使用时把默认工作区（Default workspace）建在
   * `<documentsDir>/deepseek-harness/default-workspace`，即数据存放位置里，而不是「文档」里。
   * 通过 `dsh web --patch` 设置 DSH 的 workspace-controller.documentsDirectory；不支持 --patch 的旧版 DSH 会不带它重新启动。
   * 没选工作文件夹时 DSH 也在这个默认工作区里启动。
   */
  documentsDir?: string
  fetch: FetchLike
  emit: (event: DshEvent) => void
  /** 安装的 dsh 版本，默认 latest */
  dshSpec?: string
  platform?: NodeJS.Platform
  arch?: string
}

const MIN_NODE_MAJOR = 24
const DSH_ALLOW_SCRIPTS = {
  '@deepseek-ai/dsh-subprocess-local': true,
  koffi: true,
  'node-pty': true,
  protobufjs: true,
}
const DSH_PACKAGE = '@deepseek-ai/dsh'
const URL_PATTERN = /dsh web:\s*(https?:\/\/\S+)/
/** 不认识 --patch 的旧版 dsh 的报错 */
const PATCH_UNSUPPORTED = /unknown option ['"]?--patch/i
/** 写给 dsh web --patch 的设置文件（放在 DSH_HOME 里，每次启动按当前数据存放位置重写） */
export const DSH_PATCH_FILE = 'dafeiyu.cordis.patch.yml'

/** DSH 默认工作区在 documentsDir 下的位置（与 DSH 自己的规则一致） */
export const defaultWorkspaceIn = (documentsDir: string) =>
  join(documentsDir, 'deepseek-harness', 'default-workspace')

/** YAML 单引号字符串：反斜杠原样保留，单引号写两次 */
const yamlString = (value: string) => `'${value.replace(/'/g, "''")}'`

/** npm 源只接受 https 地址（去掉结尾的斜杠） */
const checkRegistry = (registry: string) => {
  const base = registry.trim().replace(/\/+$/, '')
  if (!/^https:\/\/[^\s/]+(\/[^\s]*)?$/i.test(base)) {
    throw new Error(`invalid npm registry: ${registry}`)
  }
  return base
}

/**
 * 改文件夹名：Windows 上刚停止的 DSH 进程、杀毒软件扫描刚装好的文件时，文件会被占用一小会儿（EPERM / EBUSY），
 * 等一等再试（最多约 10 秒），和 npm 自己的做法一样
 */
const renameRetrying = async (from: string, to: string) => {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= 40 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}

export class DshCore {
  private child: ChildProcess | null = null
  private state: DshStatus['state'] = 'not-installed'
  private url: string | undefined
  private error: string | undefined
  private workspace: string | undefined
  /** 这次运行用的 API Key 和工作文件夹：更新 dsh 后用它们重新启动 */
  private launched: { apiKey: string; workspace?: string } | null = null
  private installing = false
  /** 正在做的长时间操作（搬移引擎）：期间状态显示为它 */
  private busy: DshStatus['state'] | null = null
  private stopping = false
  private readonly platform: NodeJS.Platform
  private readonly arch: string

  constructor(private readonly options: DshCoreOptions) {
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
  }

  get nodeDir() {
    return engineNodeDir(this.options.baseDir)
  }

  get pkgDir() {
    return join(this.options.baseDir, 'pkg')
  }

  get nodeBinary() {
    return engineNodeBinary(this.options.baseDir, this.platform)
  }

  get npmCli() {
    return this.platform === 'win32'
      ? join(this.nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
      : join(this.nodeDir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  }

  get dshPackageDir() {
    return enginePackageDir(this.options.baseDir)
  }

  /** 正在使用电脑上已有的 DSH */
  get existing() {
    return this.options.existing
  }

  private log(line: string) {
    this.options.emit({ type: 'log', line })
  }

  private progress(stage: string, percent?: number) {
    this.options.emit({ type: 'progress', stage, percent })
  }

  private async readJson(path: string): Promise<Record<string, unknown> | null> {
    try {
      return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    } catch {
      return null
    }
  }

  async status(): Promise<DshStatus> {
    const existing = this.options.existing
    if (existing) {
      const available = existsSync(existing.command)
      if (!available && this.state !== 'running' && this.state !== 'starting') {
        this.state = 'not-installed'
      } else if (available && this.state === 'not-installed') {
        this.state = 'installed'
      }
      return {
        state: this.busy ?? this.state,
        dshVersion: existing.dshVersion,
        nodeVersion: existing.nodeVersion,
        url: this.url,
        workspace: this.workspace,
        defaultWorkspace: this.defaultWorkDir,
        error: this.error,
        installDir: existing.root,
        existing: { ...existing, available },
      }
    }
    const nodeInfo = await this.readJson(join(this.options.baseDir, 'node-version.json'))
    const dshPackage = await this.readJson(join(this.dshPackageDir, 'package.json'))
    const installed = existsSync(this.nodeBinary) && dshPackage !== null
    if (!installed && !this.installing && this.state !== 'error') {
      this.state = 'not-installed'
    } else if (installed && this.state === 'not-installed') {
      this.state = 'installed'
    }
    return {
      state: this.busy ?? (this.installing ? 'installing' : this.state),
      dshVersion: typeof dshPackage?.version === 'string' ? dshPackage.version : undefined,
      nodeVersion: typeof nodeInfo?.version === 'string' ? nodeInfo.version : undefined,
      url: this.url,
      workspace: this.workspace,
      defaultWorkspace: this.defaultWorkDir,
      error: this.error,
      installDir: this.options.baseDir,
    }
  }

  private async setState(state: DshStatus['state'], error?: string) {
    this.state = state
    this.error = error
    this.options.emit({ type: 'status', status: await this.status() })
  }

  private nodeArchiveName(version: string) {
    const arch = this.arch === 'arm64' ? 'arm64' : 'x64'
    if (this.platform === 'win32') {
      return { file: `node-${version}-win-${arch}.zip`, key: `win-${arch}-zip`, zip: true }
    }
    const os = this.platform === 'darwin' ? 'darwin' : 'linux'
    return { file: `node-${version}-${os}-${arch}.tar.gz`, key: os === 'darwin' ? `osx-${arch}-tar` : `linux-${arch}`, zip: false }
  }

  /** 选出最新的 Node.js 24.x 版本 */
  private async resolveNodeVersion(mirror: string) {
    const response = await this.options.fetch(`${mirror}/index.json`)
    if (!response.ok) {
      throw new Error(`Node.js index ${response.status}`)
    }
    const index = (await response.json()) as { version: string; files: string[] }[]
    const key = this.nodeArchiveName('v0').key
    const candidate = index.find(
      (item) => Number(item.version.slice(1).split('.')[0]) === MIN_NODE_MAJOR && item.files.includes(key)
    )
    if (!candidate) {
      throw new Error('no Node.js 24 build found')
    }
    return candidate.version
  }

  private async download(url: string, target: string, label: string) {
    const response = await this.options.fetch(url)
    if (!response.ok || !response.body) {
      throw new Error(`download failed ${response.status}: ${url}`)
    }
    const total = Number(response.headers.get('content-length') ?? 0)
    let received = 0
    let lastPercent = -1
    const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>)
    body.on('data', (chunk: Buffer) => {
      received += chunk.length
      const percent = total ? Math.floor((received / total) * 100) : undefined
      if (percent !== undefined && percent !== lastPercent && percent % 5 === 0) {
        lastPercent = percent
        this.progress(label, percent)
      }
    })
    await pipeline(body, createWriteStream(target))
  }

  private run(command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) {
    return new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, { cwd, env, windowsHide: true })
      const onData = (data: Buffer) => {
        for (const line of data.toString('utf8').split(/\r?\n/)) {
          if (line.trim()) {
            this.log(line)
          }
        }
      }
      child.stdout.on('data', onData)
      child.stderr.on('data', onData)
      child.on('error', reject)
      child.on('exit', (code) =>
        code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`))
      )
    })
  }

  private envWithNode(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    const binDir = this.platform === 'win32' ? this.nodeDir : join(this.nodeDir, 'bin')
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    const separator = this.platform === 'win32' ? ';' : ':'
    return {
      ...process.env,
      [pathKey]: `${binDir}${separator}${process.env[pathKey] ?? ''}`,
      DSH_HOME: this.options.homeDir,
      ...extra,
    }
  }

  /** 下载并解压 Node.js（version 为空时用最新的 24.x），替换引擎里原来的 Node.js */
  private async installNode(mirror: string, version?: string) {
    this.progress('Node.js')
    const resolved = version ?? (await this.resolveNodeVersion(mirror))
    const archive = this.nodeArchiveName(resolved)
    const archivePath = join(this.options.baseDir, archive.file)
    this.log(`↓ ${mirror}/${resolved}/${archive.file}`)
    await this.download(`${mirror}/${resolved}/${archive.file}`, archivePath, 'Node.js')
    await rm(this.nodeDir, { recursive: true, force: true })
    await mkdir(this.nodeDir, { recursive: true })
    this.progress('解压 Node.js')
    if (archive.zip) {
      await extractAll(archivePath, this.nodeDir, true, (done, total) =>
        this.progress('解压 Node.js', Math.floor((done / total) * 100))
      )
    } else {
      await this.run('tar', ['-xzf', archivePath, '-C', this.nodeDir, '--strip-components=1'], process.env, this.options.baseDir)
    }
    await rm(archivePath, { force: true })
    await writeFile(join(this.options.baseDir, 'node-version.json'), JSON.stringify({ version: resolved }))
    this.log(`✓ Node.js ${resolved}`)
  }

  /** 用引擎里的 npm 把 dsh（spec 为版本号或 latest）装进 pkgDir */
  private async installPackage(registry: string, spec: string, pkgDir: string) {
    await mkdir(pkgDir, { recursive: true })
    // allowScripts：dsh 依赖的原生模块（终端 node-pty、FFI koffi 等）需要运行安装脚本，
    // 新版 npm 会默认拦截未登记的安装脚本
    const existing = (await this.readJson(join(pkgDir, 'package.json'))) ?? {}
    await writeFile(
      join(pkgDir, 'package.json'),
      JSON.stringify({ ...existing, name: 'dafeiyu-dsh-engine', private: true, allowScripts: DSH_ALLOW_SCRIPTS }, null, 2)
    )
    const target = `${DSH_PACKAGE}@${spec}`
    this.log(`↓ ${target} (${registry})`)
    await this.run(
      this.nodeBinary,
      [this.npmCli, 'install', target, '--prefix', pkgDir, '--registry', registry, '--no-audit', '--no-fund', '--omit=dev', '--loglevel=http'],
      this.envWithNode({ npm_config_update_notifier: 'false' }),
      pkgDir
    )
  }

  async install({ registry, nodeMirror }: DshInstallOptions): Promise<DshStatus> {
    if (this.options.existing) {
      throw new Error('using an existing DSH; switch to the downloaded engine to install')
    }
    if (this.installing || this.busy) {
      return this.status()
    }
    await this.stop()
    this.installing = true
    await this.setState('installing')
    try {
      await mkdir(this.options.baseDir, { recursive: true })
      // 1. Node.js 运行时
      await this.installNode(nodeMirror.replace(/\/+$/, ''))
      // 2. dsh
      this.progress(`npm install ${DSH_PACKAGE}`)
      await this.installPackage(registry, this.options.dshSpec ?? 'latest', this.pkgDir)
      const dshPackage = await this.readJson(join(this.dshPackageDir, 'package.json'))
      this.log(`✓ dsh ${String(dshPackage?.version ?? '')}`)
      this.installing = false
      await this.setState('installed')
    } catch (error) {
      this.installing = false
      await this.setState('error', error instanceof Error ? error.message : String(error))
      throw error
    }
    return this.status()
  }

  /** 读 npm 源上 dsh 的 latest 版本，和现在装的比较（只看大肥鱼下载的引擎） */
  async checkUpdate(registry: string): Promise<DshUpdateInfo> {
    if (this.options.existing) {
      throw new Error('using an existing DSH; it is updated by its own installer')
    }
    const base = checkRegistry(registry)
    const response = await this.options.fetch(`${base}/${DSH_PACKAGE}/latest`)
    if (!response.ok) {
      throw new Error(`npm registry ${response.status}: ${base}`)
    }
    const manifest = (await response.json()) as { version?: unknown; engines?: { node?: unknown } }
    if (typeof manifest.version !== 'string' || compareVersions(manifest.version, '0.0.0') === undefined) {
      throw new Error(`npm registry returned no usable dsh version: ${base}`)
    }
    const latest = manifest.version
    const nodeRange = typeof manifest.engines?.node === 'string' ? manifest.engines.node : undefined
    const status = await this.status()
    const current = status.dshVersion
    const order = current ? compareVersions(latest, current) : undefined
    const nodeVersion = status.nodeVersion
    return {
      current,
      latest,
      // 现在的版本号认不出来时，只要和 latest 不同就当作有新版
      newer: Boolean(current) && (order === undefined ? latest !== current : order > 0),
      ...(nodeRange ? { nodeRange } : {}),
      nodeOk: Boolean(nodeVersion) && nodeSatisfiesRange(nodeVersion ?? '', nodeRange),
    }
  }

  /**
   * 把下载的 dsh 更新到官方 latest：先停止 DSH；装进 pkg.new，核对版本号后再和 pkg 对换，
   * 失败时 pkg 原样不动（旧版照常能用）。Node.js 满足新版要求时不重新下载；不满足时先换成满足要求的 Node.js 24。
   * DSH 自己的数据（DSH_HOME：会话、设置、凭据）不在引擎文件夹里，不受影响。
   * 更新前 DSH 在运行：装好后用原来的 API Key 和工作文件夹重新启动；更新失败时重新启动原来的版本，再报告错误。
   */
  async update({ registry, nodeMirror }: DshInstallOptions): Promise<DshStatus> {
    if (this.options.existing) {
      throw new Error('using an existing DSH; it is updated by its own installer')
    }
    if (this.installing || this.busy) {
      throw new Error('busy')
    }
    if ((await this.status()).state === 'not-installed') {
      throw new Error('DSH engine is not installed')
    }
    const base = checkRegistry(registry)
    const info = await this.checkUpdate(base)
    if (!info.newer) {
      this.log(`✓ dsh ${info.current ?? ''} 已是最新版（npm latest：${info.latest}）`)
      return this.status()
    }
    const relaunch = this.child ? this.launched : null
    await this.stop()
    this.installing = true
    await this.setState('installing')
    const newDir = `${this.pkgDir}.new`
    const oldDir = `${this.pkgDir}.old`
    try {
      if (!info.nodeOk) {
        const mirror = nodeMirror.replace(/\/+$/, '')
        this.progress('Node.js')
        const version = await this.resolveNodeVersion(mirror)
        if (!nodeSatisfiesRange(version, info.nodeRange)) {
          throw new Error(`dsh ${info.latest} needs Node.js ${info.nodeRange ?? '?'}, the newest Node.js 24 is ${version}`)
        }
        await this.installNode(mirror, version)
      }
      this.progress(`npm install ${DSH_PACKAGE}@${info.latest}`)
      await rm(newDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      await rm(oldDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      // 沿用原来的 package.json（allowScripts 等），新版装在旁边的 pkg.new
      const manifest = await this.readJson(join(this.pkgDir, 'package.json'))
      await mkdir(newDir, { recursive: true })
      if (manifest) {
        await writeFile(join(newDir, 'package.json'), JSON.stringify(manifest, null, 2))
      }
      await this.installPackage(base, info.latest, newDir)
      const installed = await this.readJson(join(newDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
      if (installed?.version !== info.latest) {
        throw new Error(`npm installed dsh ${String(installed?.version ?? '?')}, expected ${info.latest}`)
      }
      await renameRetrying(this.pkgDir, oldDir)
      try {
        await renameRetrying(newDir, this.pkgDir)
      } catch (error) {
        await renameRetrying(oldDir, this.pkgDir)
        throw error
      }
      await rm(oldDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
      this.log(`✓ dsh ${info.current ?? '?'} → ${info.latest}`)
      this.installing = false
      await this.setState('installed')
    } catch (error) {
      this.installing = false
      await rm(newDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
      const message = error instanceof Error ? error.message : String(error)
      await this.setState('error', message)
      if (relaunch) {
        // 旧版原样还在：先把它重新启动，再报告更新失败（界面会把错误写进日志）
        this.log(`DSH 更新失败，重新启动原来的 dsh ${info.current ?? ''}`.trimEnd())
        await this.start(relaunch).catch((startError) =>
          this.log(`✗ ${startError instanceof Error ? startError.message : String(startError)}`)
        )
      }
      throw error
    }
    return relaunch ? this.start(relaunch) : this.status()
  }

  async uninstall(): Promise<DshStatus> {
    if (this.options.existing) {
      // 电脑上已有的 DSH 不归大肥鱼管，不能删
      throw new Error('cannot uninstall an existing DSH')
    }
    await this.stop()
    // 只删引擎自己的文件（下载文件夹可能是用户选的，里面也许还有别的东西）
    await removeEngineFiles(this.options.baseDir)
    this.url = undefined
    await this.setState('not-installed')
    return this.status()
  }

  /** 是否在安装或搬移（这时不能再开始别的操作） */
  get isBusy() {
    return this.installing || this.busy !== null
  }

  /**
   * 停止 DSH，以 state 状态运行一个长时间操作（例如搬移引擎）；
   * task 可以通过 progress 报告进度。结束后重新判断状态，出错时显示错误并抛出。
   */
  async runBusy(state: DshStatus['state'], stage: string, task: (progress: (percent: number) => void) => Promise<void>) {
    if (this.isBusy) {
      throw new Error('busy')
    }
    await this.stop()
    this.busy = state
    this.error = undefined
    this.options.emit({ type: 'status', status: await this.status() })
    let lastPercent = -1
    try {
      await task((percent) => {
        const rounded = Math.floor(percent)
        if (rounded !== lastPercent) {
          lastPercent = rounded
          this.progress(stage, rounded)
        }
      })
      this.busy = null
      // 由 status() 按文件重新判断是否已安装
      this.state = 'not-installed'
      this.options.emit({ type: 'status', status: await this.status() })
    } catch (error) {
      this.busy = null
      await this.setState('error', error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  private async binPath() {
    const pkg = await this.readJson(join(this.dshPackageDir, 'package.json'))
    const bin = pkg?.bin
    const relative = typeof bin === 'string' ? bin : (bin as Record<string, string> | undefined)?.dsh
    return join(this.dshPackageDir, relative ?? 'lib/bin.js')
  }

  /** 启动命令：下载的引擎用自带的 Node.js；已有的 DSH 按它自己的启动方式 */
  private async launchSpec(): Promise<{ command: string; args: string[]; env: NodeJS.ProcessEnv }> {
    let existing = this.options.existing
    if (!existing) {
      return { command: this.nodeBinary, args: [await this.binPath()], env: this.envWithNode() }
    }
    if (this.options.refreshExisting) {
      const fresh = await this.options.refreshExisting(existing)
      if (!fresh) {
        throw new Error(`DSH was not found at ${existing.root}`)
      }
      existing = this.options.existing = fresh
    }
    const env: NodeJS.ProcessEnv = { ...process.env, ...existing.env, DSH_HOME: this.options.homeDir }
    if (existing.kind !== 'desktop') {
      // npm 安装的 dsh：把运行它的 Node.js 放在 PATH 最前面（dsh 会再调用 node / npm）
      const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'
      const separator = this.platform === 'win32' ? ';' : ':'
      env[key] = `${dirname(existing.command)}${separator}${env[key] ?? ''}`
    }
    return { command: existing.command, args: [...existing.args], env }
  }

  async start({ apiKey, workspace }: { apiKey: string; workspace?: string }): Promise<DshStatus> {
    if (this.child) {
      return this.status()
    }
    if (this.isBusy) {
      throw new Error('busy')
    }
    const current = await this.status()
    if (current.state === 'not-installed') {
      throw new Error(this.options.existing ? `DSH was not found at ${this.options.existing.root}` : 'DSH engine is not installed')
    }
    this.launched = { apiKey, ...(workspace ? { workspace } : {}) }
    await mkdir(this.options.homeDir, { recursive: true })
    // 没选工作文件夹时在数据存放位置里的默认文件夹启动（以前是用户主文件夹）
    const cwd = workspace && existsSync(workspace) ? workspace : await this.ensureDefaultWorkDir()
    this.workspace = cwd
    this.url = undefined
    await this.setState('starting')
    let launch: Awaited<ReturnType<DshCore['launchSpec']>>
    try {
      launch = await this.launchSpec()
    } catch (error) {
      await this.setState('error', error instanceof Error ? error.message : String(error))
      return this.status()
    }
    const patchFile = await this.writePatch()
    return new Promise<DshStatus>((resolve) => {
      let settled = false
      const settle = async () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve(await this.status())
        }
      }
      const timer = setTimeout(() => {
        void this.setState('error', 'dsh web did not start within 180 seconds').then(settle)
        void this.stop()
      }, 180_000)
      const run = (patch: string | undefined) => {
        const args = [
          ...launch.args,
          'web',
          // --patch 是 dsh 启动器自己的参数，必须紧跟在 web 后面
          ...(patch ? ['--patch', patch] : []),
          '--no-open',
          '--host',
          '127.0.0.1',
          '--port',
          '0',
        ]
        const child = spawn(launch.command, args, {
          cwd,
          env: { ...launch.env, DEEPSEEK_API_KEY: apiKey },
          windowsHide: true,
        })
        this.child = child
        let patchRejected = false
        const onData = (data: Buffer) => {
          for (const line of data.toString('utf8').split(/\r?\n/)) {
            if (!line.trim()) {
              continue
            }
            if (patch && !this.url && PATCH_UNSUPPORTED.test(line)) {
              patchRejected = true
            }
            // 访问令牌只用于打开工作台，不写进日志
            this.log(line.replace(/token=[\w-]+/g, 'token=***'))
            const match = URL_PATTERN.exec(line)
            if (match && !this.url) {
              this.url = match[1]
              void this.setState('running').then(settle)
            }
          }
        }
        child.stdout?.on('data', onData)
        child.stderr?.on('data', onData)
        child.on('error', (error) => {
          this.child = null
          void this.setState('error', error.message).then(settle)
        })
        child.on('exit', (code) => {
          this.child = null
          this.url = undefined
          if (patchRejected && !this.stopping && !settled) {
            // 旧版 dsh 不支持 --patch：不设置默认工作区的位置，照常启动
            this.log('dsh does not support --patch; starting without the default workspace setting')
            run(undefined)
            return
          }
          // 用户主动停止时（taskkill 会让进程以非零退出码结束）不算出错
          const failed = !this.stopping && code !== 0 && code !== null
          void this.setState(
            failed ? 'error' : 'stopped',
            failed ? `dsh exited with code ${code}` : undefined
          ).then(settle)
        })
      }
      run(patchFile)
    })
  }

  /** 写好 dsh web --patch 用的设置文件；没设置 documentsDir 或写不了时返回 undefined（照常启动） */
  private async writePatch() {
    const dir = this.options.documentsDir
    if (!dir) {
      return undefined
    }
    const file = join(this.options.homeDir, DSH_PATCH_FILE)
    try {
      await writeFile(
        file,
        [
          '# 大肥鱼每次启动 DSH 时生成：DSH 第一次使用时把默认工作区建在数据存放位置里',
          '- id: workspace-controller',
          '  config:',
          `    documentsDirectory: ${yamlString(dir)}`,
          '',
        ].join('\n')
      )
      return file
    } catch (error) {
      this.log(`✗ ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /** 没选工作文件夹时的启动位置：数据存放位置里的 DSH 默认工作区（不存在就创建）；没设置 documentsDir 时用用户主文件夹 */
  get defaultWorkDir() {
    return this.options.documentsDir ? defaultWorkspaceIn(this.options.documentsDir) : undefined
  }

  private async ensureDefaultWorkDir() {
    const dir = this.defaultWorkDir
    if (!dir) {
      return homedir()
    }
    await mkdir(dir, { recursive: true })
    return dir
  }

  /** DSH 正在运行（或正在启动） */
  get isRunning() {
    return this.child !== null
  }

  /**
   * 停止 DSH：连同它派生的所有进程（工具、终端等）一起结束，等它们真的都结束了才返回。
   * 以前只结束 DSH 本身、最多等 5 秒：留下的进程会一直占着 DSH 的文件（电脑上已有的 DSH 因此没法更新）。
   */
  async stop(): Promise<DshStatus> {
    const child = this.child
    if (child?.pid) {
      this.stopping = true
      try {
        const left = await stopProcessTree(child, { platform: this.platform })
        if (left.length) {
          this.log(`✗ ${left.length} DSH process(es) could not be ended: ${left.map((entry) => entry.pid).join(', ')}`)
        }
      } catch (error) {
        this.log(`✗ ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    this.stopping = false
    if (this.child === child) {
      this.child = null
    }
    this.url = undefined
    if (child && child.exitCode === null && child.signalCode === null) {
      await this.setState('error', `dsh (pid ${child.pid}) did not stop`)
    }
    return this.status()
  }

  get currentUrl() {
    return this.url
  }
}
