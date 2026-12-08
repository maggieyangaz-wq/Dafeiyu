/**
 * DSH 引擎管理（不依赖 Electron，便于在 CI 中用普通 Node.js 测试）：
 * 1. 下载便携版 Node.js 24（dsh 要求 Node >= 24.9）
 * 2. 用其中的 npm 安装官方发布的 @deepseek-ai/dsh
 * 3. 以 `dsh web --no-open --port 0` 启动 Web 工作台，解析带 token 的访问地址
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { DshEvent, DshInstallOptions, DshStatus } from '../../src/platform/desktopApi.js'
import { extractAll } from './zip.js'

export type FetchLike = (url: string) => Promise<Response>

export type DshCoreOptions = {
  /** 引擎安装目录（Node.js 运行时与 dsh 包） */
  baseDir: string
  /** DSH_HOME：dsh 的配置、凭据与会话 */
  homeDir: string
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
const URL_PATTERN = /dsh web:\s*(https?:\/\/\S+)/

export class DshCore {
  private child: ChildProcess | null = null
  private state: DshStatus['state'] = 'not-installed'
  private url: string | undefined
  private error: string | undefined
  private workspace: string | undefined
  private installing = false
  private stopping = false
  private readonly platform: NodeJS.Platform
  private readonly arch: string

  constructor(private readonly options: DshCoreOptions) {
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
  }

  get nodeDir() {
    return join(this.options.baseDir, 'node')
  }

  get pkgDir() {
    return join(this.options.baseDir, 'pkg')
  }

  get nodeBinary() {
    return this.platform === 'win32' ? join(this.nodeDir, 'node.exe') : join(this.nodeDir, 'bin', 'node')
  }

  get npmCli() {
    return this.platform === 'win32'
      ? join(this.nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
      : join(this.nodeDir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  }

  get dshPackageDir() {
    return join(this.pkgDir, 'node_modules', '@deepseek-ai', 'dsh')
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
    const nodeInfo = await this.readJson(join(this.options.baseDir, 'node-version.json'))
    const dshPackage = await this.readJson(join(this.dshPackageDir, 'package.json'))
    const installed = existsSync(this.nodeBinary) && dshPackage !== null
    if (!installed && !this.installing && this.state !== 'error') {
      this.state = 'not-installed'
    } else if (installed && this.state === 'not-installed') {
      this.state = 'installed'
    }
    return {
      state: this.installing ? 'installing' : this.state,
      dshVersion: typeof dshPackage?.version === 'string' ? dshPackage.version : undefined,
      nodeVersion: typeof nodeInfo?.version === 'string' ? nodeInfo.version : undefined,
      url: this.url,
      workspace: this.workspace,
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

  async install({ registry, nodeMirror }: DshInstallOptions): Promise<DshStatus> {
    if (this.installing) {
      return this.status()
    }
    await this.stop()
    this.installing = true
    await this.setState('installing')
    try {
      const mirror = nodeMirror.replace(/\/+$/, '')
      await mkdir(this.options.baseDir, { recursive: true })
      // 1. Node.js 运行时
      this.progress('Node.js')
      const version = await this.resolveNodeVersion(mirror)
      const archive = this.nodeArchiveName(version)
      const archivePath = join(this.options.baseDir, archive.file)
      this.log(`↓ ${mirror}/${version}/${archive.file}`)
      await this.download(`${mirror}/${version}/${archive.file}`, archivePath, 'Node.js')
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
      await writeFile(join(this.options.baseDir, 'node-version.json'), JSON.stringify({ version }))
      this.log(`✓ Node.js ${version}`)

      // 2. dsh
      this.progress('npm install @deepseek-ai/dsh')
      await mkdir(this.pkgDir, { recursive: true })
      // allowScripts：dsh 依赖的原生模块（终端 node-pty、FFI koffi 等）需要运行安装脚本，
      // 新版 npm 会默认拦截未登记的安装脚本
      const existing = (await this.readJson(join(this.pkgDir, 'package.json'))) ?? {}
      await writeFile(
        join(this.pkgDir, 'package.json'),
        JSON.stringify({ ...existing, name: 'dafeiyu-dsh-engine', private: true, allowScripts: DSH_ALLOW_SCRIPTS }, null, 2)
      )
      const spec = `@deepseek-ai/dsh@${this.options.dshSpec ?? 'latest'}`
      this.log(`↓ ${spec} (${registry})`)
      await this.run(
        this.nodeBinary,
        [this.npmCli, 'install', spec, '--prefix', this.pkgDir, '--registry', registry, '--no-audit', '--no-fund', '--omit=dev', '--loglevel=http'],
        this.envWithNode({ npm_config_update_notifier: 'false' }),
        this.pkgDir
      )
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

  async uninstall(): Promise<DshStatus> {
    await this.stop()
    await rm(this.options.baseDir, { recursive: true, force: true })
    this.url = undefined
    await this.setState('not-installed')
    return this.status()
  }

  private async binPath() {
    const pkg = await this.readJson(join(this.dshPackageDir, 'package.json'))
    const bin = pkg?.bin
    const relative = typeof bin === 'string' ? bin : (bin as Record<string, string> | undefined)?.dsh
    return join(this.dshPackageDir, relative ?? 'lib/bin.js')
  }

  async start({ apiKey, workspace }: { apiKey: string; workspace?: string }): Promise<DshStatus> {
    if (this.child) {
      return this.status()
    }
    const current = await this.status()
    if (current.state === 'not-installed') {
      throw new Error('DSH engine is not installed')
    }
    await mkdir(this.options.homeDir, { recursive: true })
    this.workspace = workspace
    this.url = undefined
    await this.setState('starting')
    const bin = await this.binPath()
    const child = spawn(this.nodeBinary, [bin, 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'], {
      cwd: workspace && existsSync(workspace) ? workspace : homedir(),
      env: this.envWithNode({ DEEPSEEK_API_KEY: apiKey }),
      windowsHide: true,
    })
    this.child = child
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
      const onData = (data: Buffer) => {
        for (const line of data.toString('utf8').split(/\r?\n/)) {
          if (!line.trim()) {
            continue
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
        // 用户主动停止时（taskkill 会让进程以非零退出码结束）不算出错
        const failed = !this.stopping && code !== 0 && code !== null
        void this.setState(failed ? 'error' : 'stopped', failed ? `dsh exited with code ${code}` : undefined).then(settle)
      })
    })
  }

  async stop(): Promise<DshStatus> {
    const child = this.child
    if (child?.pid) {
      this.stopping = true
      if (this.platform === 'win32') {
        // 结束整个进程树（dsh 会派生终端与工具子进程）
        spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true })
      } else {
        child.kill('SIGTERM')
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5000)
        child.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    this.stopping = false
    this.child = null
    this.url = undefined
    return this.status()
  }

  get currentUrl() {
    return this.url
  }
}
