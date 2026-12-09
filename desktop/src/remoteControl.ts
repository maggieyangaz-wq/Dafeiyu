/**
 * 远程操控（主进程部分）：登记电脑、开关、配对确认、通知、防睡眠，以及手机发来的启动 / 停止 DSH。
 * 与中转之间的连接和转发在 remoteLink.ts。
 *
 * 安装包里不带任何中转地址：每个人部署自己的中转（docs/remote-relay-guide.md），
 * 在设置里填中转地址和注册口令，电脑先在中转上登记，之后才能添加手机。
 *
 * 保存在数据文件夹的 remote.json：电脑凭证和 API Key 用 Windows 的 DPAPI（safeStorage）加密后保存，
 * 换一台电脑或换一个 Windows 用户都解不开。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import {
  dialog,
  net,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  safeStorage,
  session,
  type BrowserWindow,
} from 'electron'
import { PROTOCOL_VERSION, type RemoteDshInfo } from '../../remote/src/protocol.js'
import type {
  DshStatus,
  PairOffer,
  RemoteEvent,
  RemoteInfo,
  RemoteRegisterError,
} from '../../src/platform/desktopApi.js'
import {
  RemoteLink,
  type ActiveDevice,
  type PairRequest,
  type RemoteLinkState,
} from './remoteLink.js'

/**
 * 整理用户填的中转地址：没写 https:// 就补上，只保留 协议://主机[:端口]；
 * 只接受 https（本机测试用的 http://127.0.0.1、http://localhost 除外）。不合格返回 null
 */
export const normalizeRelay = (input: string): string | null => {
  let text = String(input ?? '').trim()
  if (!text) {
    return null
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    text = `https://${text}`
  }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return null
  }
  if (url.username || url.password || (!url.hostname.includes('.') && !local)) {
    return null
  }
  return url.origin
}

type LaunchOptions = { apiKey: string; workspace?: string }

type StoredConfig = {
  enabled?: boolean
  relay?: string
  /** 加密后的电脑凭证 pc.<编号>.<密钥> */
  credential?: string
  pcName?: string
  keepAwake?: boolean
  notify?: boolean
  /** 上次在电脑上启动 DSH 用的 API Key（加密）和工作文件夹：手机启动 DSH 时沿用 */
  launch?: { apiKey: string; workspace?: string }
}

export type RemoteControlDeps = {
  dataDir(): string
  appVersion: string
  zh(): boolean
  /** 配对确认框挂在哪个窗口上（窗口隐藏时为 null，弹出独立的对话框） */
  window(): BrowserWindow | null
  dsh: {
    status(): Promise<DshStatus>
    url(): string | undefined
    start(options: LaunchOptions): Promise<DshStatus>
    stop(): Promise<DshStatus>
    /** 工作文件夹必须是用户在电脑上选过的；不是就抛错 */
    checkWorkspace(workspace: string): void
  }
  broadcast(event: RemoteEvent): void
  /** 状态变了（托盘菜单要刷新） */
  changed(): void
}

const seal = (text: string) =>
  safeStorage.isEncryptionAvailable()
    ? `dpapi:${safeStorage.encryptString(text).toString('base64')}`
    : `plain:${text}`

const unseal = (value: string | undefined) => {
  if (!value) {
    return undefined
  }
  try {
    if (value.startsWith('dpapi:')) {
      return safeStorage.decryptString(Buffer.from(value.slice(6), 'base64'))
    }
    if (value.startsWith('plain:')) {
      return value.slice(6)
    }
  } catch {
    // 换了 Windows 用户或系统重装：解不开就当没有
  }
  return undefined
}

const defaultPcName = () => {
  const name = hostname().trim()
  return (name || 'Windows').slice(0, 60)
}

/** 系统代理设置里的 HTTP 代理（PROXY host:port）；直连或其它代理类型返回 null */
const resolveProxy = async (url: string) => {
  const rule = await session.defaultSession.resolveProxy(url)
  for (const item of rule.split(';')) {
    const match = /^\s*PROXY\s+([^:\s]+):(\d+)\s*$/i.exec(item)
    if (match) {
      return { host: match[1]!, port: Number(match[2]) }
    }
  }
  return null
}

export class RemoteControl {
  private link: RemoteLink | null = null
  private state: RemoteLinkState = { status: 'stopped', devices: [], active: [] }
  private blocker: number | null = null
  private pending = new Map<string, AbortController>()
  /** 还没登记时，记在内存里的启动参数（登记后再保存） */
  private memoryLaunch: LaunchOptions | null = null

  constructor(private readonly deps: RemoteControlDeps) {
    powerMonitor.on('on-ac', () => this.updateKeepAwake())
    powerMonitor.on('on-battery', () => this.updateKeepAwake())
  }

  // ---------- 配置 ----------

  private file() {
    return join(this.deps.dataDir(), 'remote.json')
  }

  private read(): StoredConfig {
    try {
      return existsSync(this.file())
        ? (JSON.parse(readFileSync(this.file(), 'utf8')) as StoredConfig)
        : {}
    } catch {
      return {}
    }
  }

  private write(change: Partial<StoredConfig>) {
    const next = { ...this.read(), ...change }
    for (const key of Object.keys(next) as (keyof StoredConfig)[]) {
      if (next[key] === undefined) {
        delete next[key]
      }
    }
    writeFileSync(this.file(), `${JSON.stringify(next, null, 2)}\n`)
    return next
  }

  private credential(config = this.read()) {
    return unseal(config.credential)
  }

  private launch(config = this.read()): LaunchOptions | null {
    if (this.memoryLaunch) {
      return this.memoryLaunch
    }
    const apiKey = unseal(config.launch?.apiKey)
    return apiKey ? { apiKey, workspace: config.launch?.workspace } : null
  }

  info(): RemoteInfo {
    const config = this.read()
    return {
      relay: config.relay,
      registered: Boolean(this.credential(config) && config.relay),
      enabled: Boolean(config.enabled && this.credential(config)),
      status: this.state.status,
      error: this.state.error,
      pcName: this.state.pcName ?? config.pcName ?? defaultPcName(),
      devices: this.state.devices,
      active: this.state.active.map(({ id, name, platform }) => ({ id, name, platform })),
      keepAwake: config.keepAwake !== false,
      onBattery: powerMonitor.isOnBatteryPower(),
      notify: config.notify !== false,
      canStartDsh: this.launch(config) !== null,
    }
  }

  private emit() {
    this.deps.broadcast({ type: 'info', info: this.info() })
    this.deps.changed()
  }

  // ---------- 开关 ----------

  /** 应用启动时：上次开着就连上中转 */
  start() {
    const config = this.read()
    if (config.enabled && this.credential(config)) {
      this.startLink()
    }
  }

  /** 退出时断开（手机会看到「电脑不在线」） */
  shutdown() {
    this.link?.stop()
    this.link = null
    this.updateKeepAwake()
  }

  private startLink() {
    const config = this.read()
    const credential = this.credential(config)
    const relay = config.relay
    if (!credential || !relay) {
      return
    }
    this.link?.stop()
    const link = new RemoteLink({
      relay,
      credential,
      name: config.pcName || defaultPcName(),
      appVersion: this.deps.appVersion,
      dsh: {
        url: () => this.deps.dsh.url(),
        info: async () => this.remoteDsh(await this.deps.dsh.status()),
        start: () => this.startRemembered(),
        stop: async () => this.remoteDsh(await this.deps.dsh.stop()),
      },
      onState: (state) => {
        this.state = state
        this.updateKeepAwake()
        this.emit()
      },
      onPairRequest: (request) => void this.askPair(request),
      onPairClosed: (pairId) => {
        this.pending.get(pairId)?.abort()
        this.pending.delete(pairId)
      },
      onActive: (device) => this.notifyActive(device),
      proxy: () => resolveProxy(relay),
      log: (line) => console.log(`[remote] ${line}`),
    })
    this.link = link
    link.start()
  }

  /** 填好中转地址和注册口令：先确认那是大肥鱼的中转，再登记这台电脑 */
  async register(relayInput: string, key: string): Promise<RemoteInfo> {
    const relay = normalizeRelay(relayInput)
    if (!relay) {
      throw new Error('bad-relay' satisfies RemoteRegisterError)
    }
    try {
      const health = await net.fetch(`${relay}/_dfy/health`, { cache: 'no-store' })
      const body = (await health.json().catch(() => null)) as {
        ok?: boolean
        protocol?: number
      } | null
      if (!health.ok || body?.ok !== true || body.protocol !== PROTOCOL_VERSION) {
        throw new Error('bad-relay' satisfies RemoteRegisterError)
      }
    } catch (error) {
      throw new Error(
        error instanceof Error && error.message === 'bad-relay'
          ? 'bad-relay'
          : ('network' satisfies RemoteRegisterError)
      )
    }
    const name = this.read().pcName || defaultPcName()
    let response: Response
    try {
      response = await net.fetch(`${relay}/_dfy/api/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: String(key ?? '').trim(), name }),
      })
    } catch {
      throw new Error('network' satisfies RemoteRegisterError)
    }
    const body = (await response.json().catch(() => ({}))) as { pcSecret?: string; error?: string }
    if (!response.ok || !body.pcSecret) {
      const reason: RemoteRegisterError =
        body.error === 'bad-key'
          ? 'bad-key'
          : body.error === 'registration-disabled'
            ? 'registration-disabled'
            : 'network'
      throw new Error(reason)
    }
    // 以前登记过（例如被删除后重新开启）：旧记录已经没用了，尽量在中转上删掉
    if (this.link && this.state.status === 'online') {
      await this.link.forget().catch(() => {})
    }
    const launch = this.launch()
    this.write({
      enabled: true,
      relay,
      credential: seal(body.pcSecret),
      pcName: name,
      launch: launch ? { apiKey: seal(launch.apiKey), workspace: launch.workspace } : undefined,
    })
    this.memoryLaunch = null
    this.startLink()
    this.emit()
    return this.info()
  }

  setEnabled(enabled: boolean): RemoteInfo {
    const config = this.read()
    if (enabled && !(this.credential(config) && config.relay)) {
      throw new Error('not-registered')
    }
    this.write({ enabled })
    if (enabled) {
      this.startLink()
    } else {
      this.link?.stop()
      this.link = null
      this.state = { status: 'stopped', devices: this.state.devices, active: [] }
      // 关闭时不再弹出配对确认
      for (const controller of this.pending.values()) {
        controller.abort()
      }
      this.pending.clear()
    }
    this.updateKeepAwake()
    this.emit()
    return this.info()
  }

  private online() {
    if (!this.link || this.state.status !== 'online') {
      throw new Error('offline')
    }
    return this.link
  }

  pairOffer(): Promise<PairOffer> {
    return this.online().pairOffer()
  }

  async revoke(deviceId: string) {
    await this.online().revoke(String(deviceId))
  }

  async revokeAll() {
    await this.online().revokeAll()
  }

  async rename(name: string): Promise<RemoteInfo> {
    const clean = String(name).trim().slice(0, 60)
    if (!clean) {
      throw new Error('empty name')
    }
    this.write({ pcName: clean })
    if (this.link && this.state.status === 'online') {
      await this.link.rename(clean)
      this.state = { ...this.state, pcName: clean }
    }
    this.emit()
    return this.info()
  }

  /** 在中转上删除这台电脑，本机也忘掉凭证（重新开启要再输入注册口令） */
  async forget(): Promise<RemoteInfo> {
    if (this.link && this.state.status === 'online') {
      await this.link.forget()
    }
    this.link?.stop()
    this.link = null
    this.state = { status: 'stopped', devices: [], active: [] }
    // 中转地址留着，重新开启时不用再填
    this.write({ enabled: false, credential: undefined, launch: undefined })
    this.updateKeepAwake()
    this.emit()
    return this.info()
  }

  setOptions(options: { keepAwake?: boolean; notify?: boolean }): RemoteInfo {
    const change: Partial<StoredConfig> = {}
    if (typeof options.keepAwake === 'boolean') {
      change.keepAwake = options.keepAwake
    }
    if (typeof options.notify === 'boolean') {
      change.notify = options.notify
    }
    this.write(change)
    this.updateKeepAwake()
    this.emit()
    return this.info()
  }

  // ---------- DSH ----------

  /** 在电脑上启动 DSH 时记下参数，手机启动 DSH 时沿用（只在登记过的电脑上保存到磁盘） */
  rememberLaunch(options: LaunchOptions) {
    const launch = { apiKey: options.apiKey, workspace: options.workspace || undefined }
    if (this.credential()) {
      this.memoryLaunch = null
      this.write({ launch: { apiKey: seal(launch.apiKey), workspace: launch.workspace } })
    } else {
      this.memoryLaunch = launch
    }
  }

  /** DSH 状态变了：告诉手机 */
  dshChanged(status: DshStatus) {
    this.link?.dshChanged(this.remoteDsh(status))
    this.deps.changed()
  }

  private remoteDsh(status: DshStatus): RemoteDshInfo {
    return {
      state: status.state,
      dshVersion: status.dshVersion,
      error: status.error,
      canStart: this.launch() !== null,
    }
  }

  /** 手机上（或托盘菜单）点「启动 DSH」：用电脑上次启动时的 API Key 和工作文件夹；不等启动完成就先回复 */
  async startRemembered(): Promise<RemoteDshInfo> {
    const status = await this.deps.dsh.status()
    if (status.state === 'running' || status.state === 'starting') {
      return this.remoteDsh(status)
    }
    if (status.state === 'not-installed') {
      throw new Error('not-installed')
    }
    if (status.state === 'installing' || status.state === 'moving') {
      throw new Error('busy')
    }
    const launch = this.launch()
    if (!launch) {
      throw new Error('never-started')
    }
    if (launch.workspace) {
      this.deps.dsh.checkWorkspace(launch.workspace)
    }
    void this.deps.dsh.start(launch).catch((error: unknown) => {
      console.error('[remote] start DSH failed', error)
    })
    return { ...this.remoteDsh(status), state: 'starting' }
  }

  // ---------- 配对确认、通知、防睡眠 ----------

  private async askPair(request: PairRequest) {
    const zh = this.deps.zh()
    const controller = new AbortController()
    this.pending.set(request.pairId, controller)
    const platform =
      request.platform === 'ios'
        ? 'iPhone'
        : request.platform === 'android'
          ? 'Android'
          : request.platform
    const options = {
      type: 'question' as const,
      title: zh ? '大肥鱼 · 远程操控' : 'Dafeiyu · Remote control',
      message: zh
        ? `允许「${request.name}」远程操控这台电脑吗？`
        : `Allow "${request.name}" to control this computer remotely?`,
      detail: zh
        ? `${platform} 刚刚扫了配对二维码或输入了配对码。\n\n允许后，这台手机可以使用这台电脑上的 DSH：查看和修改工作文件夹里的文件、运行命令。不是你自己的手机请点「拒绝」。\n\n以后可以在 设置 → 远程操控 里移除它。`
        : `A ${platform} device just scanned the pairing QR code or entered the pairing code.\n\nIf you allow it, this phone can use DSH on this computer: read and change files in the workspace and run commands. Click Deny if this is not your phone.\n\nYou can remove it later in Settings → Remote control.`,
      buttons: zh ? ['允许', '拒绝'] : ['Allow', 'Deny'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      signal: controller.signal,
    }
    const parent = this.deps.window()
    try {
      const { response } = parent
        ? await dialog.showMessageBox(parent, options)
        : await dialog.showMessageBox(options)
      if (controller.signal.aborted) {
        return
      }
      const allow = response === 0
      this.link?.answerPair(request.pairId, allow)
      if (allow) {
        this.deps.broadcast({ type: 'paired', name: request.name })
      }
    } finally {
      this.pending.delete(request.pairId)
    }
  }

  private notifyActive(device: ActiveDevice) {
    if (this.read().notify === false || !Notification.isSupported()) {
      return
    }
    const zh = this.deps.zh()
    new Notification({
      title: zh ? '大肥鱼 · 远程操控' : 'Dafeiyu · Remote control',
      body: zh
        ? `「${device.name}」正在远程操控这台电脑`
        : `"${device.name}" is controlling this computer remotely`,
      silent: true,
    }).show()
  }

  /** 远程操控开着、连上了中转、接通电源时：不让电脑自动睡眠（屏幕照常关闭） */
  private updateKeepAwake() {
    const config = this.read()
    const want =
      Boolean(this.link) &&
      config.enabled === true &&
      config.keepAwake !== false &&
      this.state.status !== 'unauthorized' &&
      !powerMonitor.isOnBatteryPower()
    if (want && this.blocker === null) {
      this.blocker = powerSaveBlocker.start('prevent-app-suspension')
    } else if (!want && this.blocker !== null) {
      powerSaveBlocker.stop(this.blocker)
      this.blocker = null
    }
  }

  get activeDevices() {
    return this.state.active
  }
}
