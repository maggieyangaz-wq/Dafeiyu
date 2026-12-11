/**
 * 远程操控连接器（不依赖 Electron，便于在 CI 中用普通 Node.js 测试）：
 * 主动连到中转 Worker 并保持一条 WebSocket，把手机发来的请求转给本机 DSH，再把结果传回去。
 *
 * 安全约定：
 *   - 只请求本机 DSH 的那一个端口（127.0.0.1），不会被借道去访问别的地址
 *   - DSH 的访问令牌只在这里用来登录，拿到的 Cookie 由这里补到每个请求上，手机拿不到
 *   - DSH 只接受 Host / Origin 是本机的请求，这里把它们改成本机地址，DSH 不需要放宽安全设置
 */
import http, { type IncomingHttpHeaders } from 'node:http'
import net from 'node:net'
import tls from 'node:tls'
import WebSocket from 'ws'
import {
  CONTROL_PREFIX,
  decodeFrame,
  encodeFrame,
  encodeWsMessage,
  FEATURE_WS_PARTS,
  FRAME,
  MAX_CHUNK,
  PING,
  PONG,
  PROTOCOL_VERSION,
  type HeaderList,
  type PairOffer,
  type PcToRelay,
  type RelayToPc,
  type RemoteDevice,
  type RemoteDshInfo,
  WsAssembler,
} from '../../remote/src/protocol.js'

export type RemoteLinkStatus = 'connecting' | 'online' | 'offline' | 'unauthorized' | 'stopped'

/** 正在用远程操控的手机 */
export type ActiveDevice = {
  id: string
  name: string
  platform: string
  sockets: number
  lastAt: number
}

export type RemoteLinkState = {
  status: RemoteLinkStatus
  error?: string
  pcName?: string
  devices: RemoteDevice[]
  active: ActiveDevice[]
}

export type PairRequest = { pairId: string; name: string; platform: string; expiresAt: number }

export type RemoteLinkOptions = {
  /** 中转地址，例如 https://dafeiyu-remote.your-subdomain.workers.dev */
  relay: string
  /** 电脑凭证 pc.<电脑编号>.<密钥> */
  credential: string
  name: string
  appVersion: string
  dsh: {
    /** DSH 运行中时带 token 的地址（http://127.0.0.1:端口/?token=…） */
    url(): string | undefined
    info(): Promise<RemoteDshInfo>
    start(): Promise<RemoteDshInfo>
    stop(): Promise<RemoteDshInfo>
  }
  onState(state: RemoteLinkState): void
  onPairRequest(request: PairRequest): void
  onPairClosed?(pairId: string): void
  /** 某台手机开始使用远程操控 */
  onActive?(device: ActiveDevice): void
  /** 系统代理（HTTP CONNECT），没有就直连 */
  proxy?: () => Promise<{ host: string; port: number } | null>
  log?: (line: string) => void
  /** 测试用：心跳间隔与等待时间 */
  pingIntervalMs?: number
}

/** 手机停止活动多久后不再算「正在远程操控」 */
const ACTIVE_WINDOW = 3 * 60_000
/** 响应体合并发送：攒够这么多或等这么久就发一次，减少消息数 */
const COALESCE_BYTES = 64 * 1024
const COALESCE_MS = 20
const RETRY_DELAYS = [1000, 2000, 5000, 10_000, 30_000]

/** 不转给 DSH 的请求头 */
const DROP_LOCAL =
  /^(host|origin|referer|cookie|connection|upgrade|keep-alive|transfer-encoding|te|trailer|accept-encoding|proxy-.*|sec-fetch-.*|sec-websocket-.*|x-dfy-.*)$/i
/** 不传回手机的响应头 */
const DROP_BACK = /^(connection|keep-alive|transfer-encoding|upgrade|set-cookie|proxy-.*)$/i

type LocalTarget = { authority: string; port: number; cookie: string }

type LocalRequest = { request: http.ClientRequest; response?: http.IncomingMessage }

/** 还在登录 DSH、尚未发出的请求：先收下手机传来的请求体 */
type EarlyRequest = { chunks: Uint8Array[]; ended: boolean }

export class RemoteLink {
  private socket: WebSocket | null = null
  private stopped = true
  private retry = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private pongTimer: ReturnType<typeof setTimeout> | null = null
  private activeTimer: ReturnType<typeof setInterval> | null = null
  private requests = new Map<number, LocalRequest>()
  private early = new Map<number, EarlyRequest>()
  private sockets = new Map<number, WebSocket>()
  /** 中转切段发来的手机 WebSocket 消息：拼好整条再交给 DSH */
  private wsParts = new WsAssembler()
  /** 中转能收切段的 WebSocket 消息（welcome 里声明）；旧版中转不认，只能整条发 */
  private relayParts = false
  private rpcs = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >()
  private nextRpc = 1
  private login: { url: string; target: Promise<LocalTarget> } | null = null
  private activity = new Map<string, ActiveDevice>()
  private wasActive = new Set<string>()
  private current: RemoteLinkState = { status: 'stopped', devices: [], active: [] }

  constructor(private readonly options: RemoteLinkOptions) {}

  get state() {
    return this.current
  }

  start() {
    if (!this.stopped) {
      return
    }
    this.stopped = false
    this.retry = 0
    this.activeTimer = setInterval(() => this.refreshActive(), 30_000)
    void this.connect()
  }

  stop() {
    this.stopped = true
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    if (this.activeTimer) {
      clearInterval(this.activeTimer)
      this.activeTimer = null
    }
    this.socket?.close(1000, 'stopped')
    this.cleanup()
    this.socket = null
    this.activity.clear()
    this.wasActive.clear()
    this.setState({ status: 'stopped', error: undefined, active: [] })
  }

  /** DSH 状态变了：告诉中转（手机上显示） */
  dshChanged(dsh: RemoteDshInfo) {
    this.send({ t: 'dsh', dsh })
    if (dsh.state !== 'running') {
      this.login = null
    }
  }

  answerPair(pairId: string, allow: boolean) {
    this.send({ t: 'pair-answer', pairId, allow })
  }

  pairOffer() {
    return this.rpc<PairOffer>({ op: 'pair-offer' })
  }

  revoke(deviceId: string) {
    return this.rpc({ op: 'revoke', deviceId })
  }

  revokeAll() {
    return this.rpc({ op: 'revoke-all' })
  }

  rename(name: string) {
    return this.rpc({ op: 'rename', name })
  }

  /** 在中转上删除这台电脑的全部记录（所有手机都要重新配对） */
  forget() {
    return this.rpc({ op: 'forget' })
  }

  // ---------- 与中转的连接 ----------

  private setState(change: Partial<RemoteLinkState>) {
    this.current = { ...this.current, ...change }
    this.options.onState(this.current)
  }

  private log(line: string) {
    this.options.log?.(line)
  }

  private async connect() {
    if (this.stopped) {
      return
    }
    this.setState({ status: 'connecting' })
    const url = `${this.options.relay.replace(/\/+$/, '').replace(/^http/, 'ws')}${CONTROL_PREFIX}connect`
    let proxy: { host: string; port: number } | null = null
    try {
      proxy = (await this.options.proxy?.()) ?? null
    } catch {
      proxy = null
    }
    const target = new URL(url)
    const socket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${this.options.credential}` },
      perMessageDeflate: false,
      handshakeTimeout: 20_000,
      ...(proxy && target.protocol === 'wss:'
        ? {
            createConnection: ((
              _options: unknown,
              callback: (error: Error | null, socket?: net.Socket) => void
            ) => {
              tunnel(proxy, target.hostname, Number(target.port) || 443)
                .then((tlsSocket) => callback(null, tlsSocket))
                .catch((error: Error) => callback(error))
              return undefined
            }) as never,
          }
        : {}),
    })
    socket.binaryType = 'nodebuffer'
    this.socket = socket
    let unauthorized = false
    socket.on('unexpected-response', (_request, response) => {
      unauthorized = response.statusCode === 401
      this.log(`relay refused: ${response.statusCode}`)
      socket.terminate()
    })
    socket.on('open', () => {
      this.retry = 0
      void this.options.dsh.info().then((dsh) =>
        this.send({
          t: 'hello',
          version: PROTOCOL_VERSION,
          appVersion: this.options.appVersion,
          name: this.options.name,
          dsh,
          features: [FEATURE_WS_PARTS],
        })
      )
      this.startPing(socket)
    })
    socket.on('message', (data, isBinary) => {
      if (!isBinary) {
        const text = data.toString()
        if (text === PONG) {
          if (this.pongTimer) {
            clearTimeout(this.pongTimer)
            this.pongTimer = null
          }
          return
        }
        try {
          this.onMessage(JSON.parse(text) as RelayToPc)
        } catch (error) {
          this.log(`bad message: ${error instanceof Error ? error.message : String(error)}`)
        }
        return
      }
      const frame = decodeFrame(data as Buffer)
      if (frame) {
        this.onFrame(frame.kind, frame.id, frame.payload)
      }
    })
    socket.on('error', (error) => {
      this.log(`relay error: ${error.message}`)
    })
    socket.on('close', (code, reason) => {
      if (this.socket !== socket) {
        return
      }
      this.socket = null
      this.cleanup()
      if (this.stopped) {
        return
      }
      if (unauthorized || code === 4001) {
        // 中转上没有这台电脑了（被删除或换了注册），重新开启远程操控时会重新登记
        this.setState({
          status: 'unauthorized',
          error: code === 4001 ? 'forgotten' : 'unauthorized',
          active: [],
        })
        this.stopped = true
        return
      }
      this.setState({
        status: 'offline',
        error: code === 4000 ? 'replaced' : reason.toString() || undefined,
        active: [],
      })
      const delay = RETRY_DELAYS[Math.min(this.retry, RETRY_DELAYS.length - 1)]!
      this.retry += 1
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        void this.connect()
      }, delay)
    })
  }

  private startPing(socket: WebSocket) {
    const interval = this.options.pingIntervalMs ?? 25_000
    this.pingTimer = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) {
        return
      }
      socket.send(PING)
      if (!this.pongTimer) {
        this.pongTimer = setTimeout(
          () => {
            this.log('relay did not answer the heartbeat')
            socket.terminate()
          },
          Math.max(5000, interval * 0.6)
        )
      }
    }, interval)
  }

  /** 连接断了：结束所有转发中的请求 */
  private cleanup() {
    this.wsParts.clear()
    this.relayParts = false
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer)
      this.pongTimer = null
    }
    for (const { request } of this.requests.values()) {
      request.destroy()
    }
    this.requests.clear()
    this.early.clear()
    for (const local of this.sockets.values()) {
      local.terminate()
    }
    this.sockets.clear()
    for (const rpc of this.rpcs.values()) {
      rpc.reject(new Error('relay disconnected'))
    }
    this.rpcs.clear()
  }

  private send(message: PcToRelay) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message))
    }
  }

  /**
   * DSH 的一条 WebSocket 消息转给手机。超过 MAX_CHUNK 要切段：中转认切段时用「后面还有」的帧，
   * 中转拼好整条再发给手机；以前每段都当成一条完整消息发，手机收到半截 JSON 就断开重连
   */
  private sendWsMessage(binary: boolean, id: number, payload: Uint8Array) {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return
    }
    for (const frame of encodeWsMessage(binary, id, payload, this.relayParts)) {
      this.socket.send(frame)
    }
  }

  private sendFrame(kind: (typeof FRAME)[keyof typeof FRAME], id: number, payload: Uint8Array) {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return
    }
    for (let offset = 0; offset < payload.byteLength || offset === 0; offset += MAX_CHUNK) {
      this.socket.send(encodeFrame(kind, id, payload.subarray(offset, offset + MAX_CHUNK)))
      if (payload.byteLength === 0) {
        break
      }
    }
  }

  private rpc<T = unknown>(request: Record<string, unknown> & { op: string }): Promise<T> {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('relay not connected'))
    }
    const id = this.nextRpc++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.rpcs.delete(id)
        reject(new Error('relay timeout'))
      }, 20_000)
      this.rpcs.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value as T)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.send({ t: 'rpc', id, ...request } as PcToRelay)
    })
  }

  private onMessage(message: RelayToPc) {
    switch (message.t) {
      case 'welcome':
        this.relayParts = message.features?.includes(FEATURE_WS_PARTS) === true
        this.setState({
          status: 'online',
          error: undefined,
          pcName: message.pcName,
          devices: message.devices,
        })
        return
      case 'devices':
        this.setState({ devices: message.devices })
        for (const id of [...this.activity.keys()]) {
          if (!message.devices.some((device) => device.id === id)) {
            this.activity.delete(id)
          }
        }
        this.refreshActive()
        return
      case 'req':
        void this.onRequest(message)
        return
      case 'req-end': {
        const early = this.early.get(message.id)
        if (early) {
          early.ended = true
        } else {
          this.requests.get(message.id)?.request.end()
        }
        return
      }
      case 'cancel': {
        this.early.delete(message.id)
        const local = this.requests.get(message.id)
        this.requests.delete(message.id)
        local?.request.destroy()
        return
      }
      case 'ws-open':
        void this.onWebSocketOpen(message)
        return
      case 'ws-close': {
        const local = this.sockets.get(message.id)
        this.sockets.delete(message.id)
        this.wsParts.drop(message.id)
        if (local) {
          closeQuietly(local, message.code, message.reason)
        }
        return
      }
      case 'cmd':
        void this.onCommand(message)
        return
      case 'pair-request':
        this.options.onPairRequest({
          pairId: message.pairId,
          name: message.name,
          platform: message.platform,
          expiresAt: message.expiresAt,
        })
        return
      case 'pair-closed':
        this.options.onPairClosed?.(message.pairId)
        return
      case 'activity':
        this.activity.set(message.deviceId, {
          id: message.deviceId,
          name: message.name,
          platform: message.platform,
          sockets: message.sockets,
          lastAt: Date.now(),
        })
        this.refreshActive()
        return
      case 'rpc-result': {
        const rpc = this.rpcs.get(message.id)
        this.rpcs.delete(message.id)
        if (rpc) {
          if (message.ok) {
            rpc.resolve(message.data)
          } else {
            rpc.reject(new Error(message.error ?? 'failed'))
          }
        }
        return
      }
    }
  }

  private refreshActive() {
    const now = Date.now()
    const active = [...this.activity.values()].filter(
      (device) => device.sockets > 0 || now - device.lastAt < ACTIVE_WINDOW
    )
    for (const device of active) {
      if (!this.wasActive.has(device.id)) {
        this.options.onActive?.(device)
      }
    }
    this.wasActive = new Set(active.map((device) => device.id))
    const same =
      active.length === this.current.active.length &&
      active.every((device, index) => {
        const before = this.current.active[index]
        return before?.id === device.id && before.sockets === device.sockets
      })
    if (!same) {
      this.setState({ active })
    }
  }

  private async onCommand(message: Extract<RelayToPc, { t: 'cmd' }>) {
    try {
      const dsh =
        message.op === 'start-dsh' ? await this.options.dsh.start() : await this.options.dsh.stop()
      this.send({ t: 'cmd-result', id: message.id, ok: true, dsh })
    } catch (error) {
      this.send({
        t: 'cmd-result',
        id: message.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // ---------- 本机 DSH ----------

  /** 用 DSH 打印的带 token 地址登录一次，记下 DSH 发的 Cookie */
  private target(): Promise<LocalTarget> | null {
    const url = this.options.dsh.url()
    if (!url) {
      this.login = null
      return null
    }
    if (this.login?.url === url) {
      return this.login.target
    }
    const target = dshLogin(url)
    this.login = { url, target }
    target.catch(() => {
      if (this.login?.target === target) {
        this.login = null
      }
    })
    return target
  }

  private async onRequest(message: Extract<RelayToPc, { t: 'req' }>) {
    const { id } = message
    if (!message.path.startsWith('/')) {
      this.send({ t: 'error', id, status: 400, message: 'bad path' })
      return
    }
    const pending = this.target()
    if (!pending) {
      this.send({ t: 'error', id, status: 503, message: 'DSH is not running on the computer.' })
      return
    }
    const early: EarlyRequest = { chunks: [], ended: !message.body }
    this.early.set(id, early)
    let target: LocalTarget
    try {
      target = await pending
    } catch (error) {
      if (this.early.delete(id)) {
        this.send({ t: 'error', id, status: 502, message: `DSH login failed: ${errorText(error)}` })
      }
      return
    }
    if (!this.early.delete(id)) {
      // 等待期间手机取消了，或与中转的连接断了
      return
    }
    const request = http.request({
      host: '127.0.0.1',
      port: target.port,
      method: message.method,
      path: message.path,
      headers: localHeaders(message.headers, target),
    })
    const local: LocalRequest = { request }
    this.requests.set(id, local)
    request.on('response', (response) => {
      if (!this.requests.has(id)) {
        response.destroy()
        return
      }
      local.response = response
      this.send({
        t: 'res',
        id,
        status: response.statusCode ?? 502,
        headers: backHeaders(response.headers, target),
      })
      let buffered: Buffer[] = []
      let size = 0
      let timer: ReturnType<typeof setTimeout> | null = null
      const flush = () => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        if (size > 0) {
          this.sendFrame(FRAME.responseBody, id, Buffer.concat(buffered, size))
          buffered = []
          size = 0
        }
      }
      response.on('data', (chunk: Buffer) => {
        buffered.push(chunk)
        size += chunk.byteLength
        if (size >= COALESCE_BYTES) {
          flush()
        } else if (!timer) {
          timer = setTimeout(flush, COALESCE_MS)
        }
      })
      response.on('end', () => {
        flush()
        if (this.requests.delete(id)) {
          this.send({ t: 'end', id })
        }
      })
      response.on('error', (error) => {
        flush()
        if (this.requests.delete(id)) {
          this.send({ t: 'error', id, message: errorText(error) })
        }
      })
    })
    request.on('error', (error) => {
      if (this.requests.delete(id)) {
        this.send({
          t: 'error',
          id,
          status: 502,
          message: `DSH did not answer: ${errorText(error)}`,
        })
      }
    })
    for (const chunk of early.chunks) {
      request.write(chunk)
    }
    if (early.ended) {
      request.end()
    }
  }

  private async onWebSocketOpen(message: Extract<RelayToPc, { t: 'ws-open' }>) {
    const { id } = message
    const pending = this.target()
    if (!pending || !message.path.startsWith('/')) {
      this.send({ t: 'ws-close', id, code: 1011, reason: 'DSH is not running' })
      return
    }
    let target: LocalTarget
    try {
      target = await pending
    } catch {
      this.send({ t: 'ws-close', id, code: 1011, reason: 'DSH login failed' })
      return
    }
    const local = new WebSocket(`ws://${target.authority}${message.path}`, message.protocols, {
      headers: localHeaders(message.headers, target),
      origin: `http://${target.authority}`,
      perMessageDeflate: false,
    })
    local.binaryType = 'nodebuffer'
    this.sockets.set(id, local)
    local.on('open', () => {
      this.send({ t: 'ws-accept', id, protocol: local.protocol || undefined })
    })
    local.on('message', (data, isBinary) => {
      const payload = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer)
      this.sendWsMessage(isBinary, id, payload)
    })
    local.on('close', (code, reason) => {
      if (this.sockets.delete(id)) {
        this.send({ t: 'ws-close', id, code, reason: reason.toString() })
      }
    })
    local.on('error', (error) => {
      this.log(`DSH websocket error: ${error.message}`)
      if (this.sockets.delete(id)) {
        this.send({ t: 'ws-close', id, code: 1011, reason: 'DSH websocket error' })
      }
    })
  }

  private onFrame(kind: number, id: number, payload: Uint8Array) {
    if (kind === FRAME.requestBody) {
      const early = this.early.get(id)
      if (early) {
        early.chunks.push(Buffer.from(payload))
      } else {
        this.requests.get(id)?.request.write(payload)
      }
      return
    }
    if (
      kind !== FRAME.wsText &&
      kind !== FRAME.wsBinary &&
      kind !== FRAME.wsTextPart &&
      kind !== FRAME.wsBinaryPart
    ) {
      return
    }
    const local = this.sockets.get(id)
    if (!local || local.readyState !== WebSocket.OPEN) {
      this.wsParts.drop(id)
      return
    }
    // 长消息中转会切成几段：拼好整条再交给 DSH
    const message = this.wsParts.push(kind, id, payload)
    if (message === 'too-big') {
      this.sockets.delete(id)
      closeQuietly(local, 1009, 'message too big')
      this.send({ t: 'ws-close', id, code: 1009, reason: 'message too big' })
      return
    }
    if (!message) {
      return
    }
    if (message.binary) {
      local.send(message.data, { binary: true })
    } else {
      local.send(Buffer.from(message.data).toString('utf8'))
    }
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

const closeQuietly = (socket: WebSocket, code?: number, reason?: string) => {
  try {
    const valid = code !== undefined && (code === 1000 || (code >= 3000 && code <= 4999))
    socket.close(valid ? code : 1000, reason?.slice(0, 120))
  } catch {
    socket.terminate()
  }
}

/** 转给 DSH 的请求头：Host / Origin 改成本机地址，补上 DSH 的登录 Cookie，不压缩（Cloudflare 会替手机压缩） */
export const localHeaders = (list: HeaderList, target: LocalTarget): Record<string, string> => {
  const headers: Record<string, string> = {}
  let hadOrigin = false
  let referer: string | undefined
  for (const [name, value] of list) {
    const lower = name.toLowerCase()
    if (lower === 'origin') {
      hadOrigin = true
    } else if (lower === 'referer') {
      referer = value
    }
    if (!DROP_LOCAL.test(lower)) {
      headers[lower] = headers[lower] ? `${headers[lower]}, ${value}` : value
    }
  }
  headers.host = target.authority
  headers.cookie = target.cookie
  headers['accept-encoding'] = 'identity'
  if (hadOrigin) {
    headers.origin = `http://${target.authority}`
  }
  if (referer) {
    try {
      const url = new URL(referer)
      headers.referer = `http://${target.authority}${url.pathname}${url.search}`
    } catch {
      // 丢掉格式不对的 Referer
    }
  }
  return headers
}

/** 传回手机的响应头：去掉 DSH 自己的 Cookie，跳转地址里的本机地址改成相对路径 */
export const backHeaders = (headers: IncomingHttpHeaders, target: LocalTarget): HeaderList => {
  const list: HeaderList = []
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || DROP_BACK.test(name)) {
      continue
    }
    for (const item of Array.isArray(value) ? value : [value]) {
      if (name === 'location') {
        const local = `http://${target.authority}`
        list.push([name, item.startsWith(local) ? item.slice(local.length) || '/' : item])
      } else {
        list.push([name, item])
      }
    }
  }
  return list
}

/** GET /?token=… 返回 303 和 DSH 的登录 Cookie（绑定 127.0.0.1:端口） */
export const dshLogin = (url: string): Promise<LocalTarget> =>
  new Promise((resolve, reject) => {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      reject(new Error('bad DSH url'))
      return
    }
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      reject(new Error('DSH is not on this computer'))
      return
    }
    const port = Number(parsed.port) || 80
    const authority = `127.0.0.1:${port}`
    const request = http.get(
      {
        host: '127.0.0.1',
        port,
        path: `${parsed.pathname}${parsed.search}`,
        headers: { host: authority },
      },
      (response) => {
        response.resume()
        const cookies = response.headers['set-cookie'] ?? []
        const cookie = cookies
          .map((item) => item.split(';')[0]!.trim())
          .filter(Boolean)
          .join('; ')
        if (!cookie) {
          reject(new Error(`DSH login returned ${response.statusCode} without a cookie`))
          return
        }
        resolve({ authority, port, cookie })
      }
    )
    request.setTimeout(15_000, () => request.destroy(new Error('timeout')))
    request.on('error', reject)
  })

/** 通过 HTTP 代理（CONNECT）连到中转，再套上 TLS */
export const tunnel = (proxy: { host: string; port: number }, host: string, port: number) =>
  new Promise<tls.TLSSocket>((resolve, reject) => {
    const request = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${host}:${port}`,
      headers: { host: `${host}:${port}` },
    })
    request.setTimeout(15_000, () => request.destroy(new Error('proxy timeout')))
    request.on('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        reject(new Error(`proxy answered ${response.statusCode}`))
        return
      }
      const secure = tls.connect({ socket, servername: host, ALPNProtocols: ['http/1.1'] }, () =>
        resolve(secure)
      )
      secure.on('error', reject)
    })
    request.on('error', reject)
    request.end()
  })
