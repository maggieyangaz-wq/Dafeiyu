import { DurableObject } from 'cloudflare:workers'
import { randomId, randomPairCode, randomSecret, sameHash, sha256 } from './crypto.js'
import { pcOfflinePage } from './pages.js'
import {
  decodeFrame,
  encodeFrame,
  encodeWsMessage,
  FEATURE_WS_PARTS,
  FRAME,
  MAX_CHUNK,
  pairUrl,
  parseToken,
  PING,
  PONG,
  PROTOCOL_VERSION,
  sessionPath,
  type HeaderList,
  type PairOffer,
  type PcToRelay,
  type RelayToPc,
  type RemoteDevice,
  type RemoteDshInfo,
  WsAssembler,
} from './protocol.js'
import type { Env } from './env.js'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** 手机 30 天没连过，设备令牌作废 */
export const DEVICE_TTL = 30 * DAY
/** 进入工作台的会话 */
export const SESSION_TTL = 12 * 60 * MINUTE
/** 进入票据：App 拿到后马上用 */
const TICKET_TTL = MINUTE
/** 配对码 */
const OFFER_TTL = 5 * MINUTE
/** 等电脑点「允许」 */
const PAIR_TTL = 2 * MINUTE
const OFFER_ATTEMPTS = 5
/** 电脑多久没回 DSH 响应头算超时 */
const HEAD_TIMEOUT = 60_000
/** 电脑心跳间隔 25 秒；超过这个时间没有心跳，当作电脑已经断开 */
const PC_STALE = 75_000

type Meta = {
  pcId: string
  secretHash: string
  name: string
  createdAt: number
  origin?: string
  appVersion?: string
  dsh: RemoteDshInfo
  lastSeen: number
}

type DeviceRecord = RemoteDevice & { hash: string }
type GrantRecord = { deviceId: string; hash: string; expiresAt: number }
type OfferRecord = {
  sHash: string
  cHash: string
  code: string
  expiresAt: number
  attempts: number
}
type PairRecord = {
  hash: string
  name: string
  platform: string
  status: 'waiting' | 'approved' | 'denied'
  token?: string
  deviceId?: string
  expiresAt: number
}

type Attachment =
  /** parts：电脑能收切段的 WebSocket 消息（hello 里声明的） */
  | { kind: 'pc'; connectedAt: number; parts?: boolean }
  | { kind: 'phone'; id: number; deviceId: string }

type HttpStream = {
  writer: WritableStreamDefaultWriter<Uint8Array>
  resolve: (response: Response) => void
  answered: boolean
  timer: ReturnType<typeof setTimeout>
  deviceId: string
  /** 会话路径 /_dfy/s/<会话>/，用来改写跳转地址 */
  base: string
}

type Waiter<T> = { resolve: (value: T) => void; timer: ReturnType<typeof setTimeout> }

export type ApiResult = { status: number; body: Record<string, unknown> }

const ok = (body: Record<string, unknown> = {}): ApiResult => ({
  status: 200,
  body: { ok: true, ...body },
})
const fail = (status: number, error: string): ApiResult => ({ status, body: { ok: false, error } })

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** 不转给电脑的请求头：Cloudflare 自己加的、连接相关的、中转内部的、带着会话路径的 Referer */
const DROP_REQUEST =
  /^(host|cookie|referer|connection|keep-alive|upgrade|transfer-encoding|te|trailer|proxy-.*|cf-.*|cdn-loop|x-forwarded-.*|x-real-ip|true-client-ip|sec-websocket-.*|accept-encoding|x-dfy-.*)$/i
/** 不转给手机的响应头 */
const DROP_RESPONSE =
  /^(connection|keep-alive|transfer-encoding|upgrade|set-cookie|x-frame-options|content-length|content-encoding)$/i

export const requestHeaders = (headers: Headers): HeaderList => {
  const list: HeaderList = []
  headers.forEach((value, name) => {
    if (!DROP_REQUEST.test(name)) {
      list.push([name, value])
    }
  })
  return list
}

/**
 * 页面文件（网页、脚本、样式、字体、图标）交给 Cloudflare 压缩，手机上打开更快；
 * 其余响应（接口返回、流式输出）加 no-transform：压缩会把一段段输出攒在一起，回复就不是逐字出来了
 */
const COMPRESSIBLE =
  /^(text\/(html|css|javascript)|application\/(javascript|wasm|manifest\+json)|image\/svg\+xml|font\/)/i

/**
 * 传给手机的响应头：只允许大肥鱼（网页版、安卓 App）把工作台嵌进页面；
 * 以 / 开头的跳转地址补上会话路径；不带 Referer 出去（地址里有会话）
 */
export const responseHeaders = (list: HeaderList, appOrigins: string[], base: string): Headers => {
  const headers = new Headers()
  const ancestors = `frame-ancestors ${appOrigins.length ? appOrigins.join(' ') : "'none'"}`
  let hasCsp = false
  let compressible = false
  for (const [name, value] of list) {
    if (DROP_RESPONSE.test(name)) {
      continue
    }
    const lower = name.toLowerCase()
    if (lower === 'content-type') {
      compressible = COMPRESSIBLE.test(value.trim())
    }
    if (lower === 'referrer-policy') {
      continue
    }
    if (lower === 'location' && value.startsWith('/') && !value.startsWith('//')) {
      headers.append(name, `${base}${value.slice(1)}`)
      continue
    }
    if (name.toLowerCase() === 'content-security-policy') {
      hasCsp = true
      const directives = value
        .split(';')
        .map((item) => item.trim())
        .filter((item) => item && !/^frame-ancestors\b/i.test(item))
      headers.append(name, [...directives, ancestors].join('; '))
      continue
    }
    headers.append(name, value)
  }
  if (!hasCsp) {
    headers.set('Content-Security-Policy', ancestors)
  }
  if (!compressible) {
    const cache = headers.get('Cache-Control')
    if (!cache?.toLowerCase().includes('no-transform')) {
      headers.set('Cache-Control', cache ? `${cache}, no-transform` : 'no-transform')
    }
  }
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('X-Robots-Tag', 'noindex')
  return headers
}

/** 安卓 App 的来源（Capacitor）。中转没有设置 APP_ORIGINS 时只允许它 */
export const DEFAULT_APP_ORIGINS = 'https://localhost'

export const appOrigins = (env: Env) =>
  (env.APP_ORIGINS?.trim() || DEFAULT_APP_ORIGINS)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

const publicDevice = (record: DeviceRecord): RemoteDevice => ({
  id: record.id,
  name: record.name,
  platform: record.platform,
  createdAt: record.createdAt,
  lastSeen: record.lastSeen,
})

/**
 * 一台电脑一个 Durable Object：保持电脑的连接、记录配对的手机、把手机的请求转给电脑。
 * 电脑与手机的 WebSocket 都用可休眠的方式接收，没人用时不计运行时间。
 */
export class PcRelay extends DurableObject<Env> {
  private streams = new Map<number, HttpStream>()
  private wsWaiters = new Map<number, Waiter<{ protocol?: string } | null>>()
  private cmdWaiters = new Map<number, Waiter<Extract<PcToRelay, { t: 'cmd-result' }> | null>>()
  private activitySent = new Map<string, { at: number; sockets: number }>()
  private seenWritten = new Map<string, number>()
  /** 电脑切段发来的 DSH WebSocket 消息：拼好整条再交给手机 */
  private wsParts = new WsAssembler()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG))
  }

  // ---------- 登记 ----------

  async init(pcId: string, secretHash: string, name: string): Promise<boolean> {
    if (await this.ctx.storage.get('meta')) {
      return false
    }
    const meta: Meta = {
      pcId,
      secretHash,
      name,
      createdAt: Date.now(),
      dsh: { state: 'not-installed' },
      lastSeen: Date.now(),
    }
    await this.ctx.storage.put('meta', meta)
    return true
  }

  private meta() {
    return this.ctx.storage.get<Meta>('meta')
  }

  // ---------- 电脑的连接 ----------

  private pcSocket(): WebSocket | null {
    for (const ws of this.ctx.getWebSockets('pc')) {
      const attachment = ws.deserializeAttachment() as Attachment | null
      const lastPing = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0
      const since = Math.max(lastPing, attachment?.kind === 'pc' ? attachment.connectedAt : 0)
      if (ws.readyState === WebSocket.OPEN && Date.now() - since < PC_STALE) {
        return ws
      }
    }
    return null
  }

  private sendPc(message: RelayToPc, ws = this.pcSocket()) {
    try {
      ws?.send(JSON.stringify(message))
      return ws !== null
    } catch {
      return false
    }
  }

  private sendPcFrame(frame: Uint8Array) {
    const ws = this.pcSocket()
    try {
      ws?.send(frame)
      return ws !== null
    } catch {
      return false
    }
  }

  /** 手机的一条 WebSocket 消息转给电脑：太长就切段（电脑不认切段时整条发） */
  private sendPcWsMessage(binary: boolean, id: number, payload: Uint8Array) {
    const ws = this.pcSocket()
    if (!ws) {
      return false
    }
    const attachment = ws.deserializeAttachment() as Attachment | null
    const parts = attachment?.kind === 'pc' && attachment.parts === true
    try {
      if (!parts) {
        ws.send(encodeFrame(binary ? FRAME.wsBinary : FRAME.wsText, id, payload))
        return true
      }
      for (const frame of encodeWsMessage(binary, id, payload)) {
        ws.send(frame)
      }
      return true
    } catch {
      return false
    }
  }

  /** 关掉手机那头某条 WebSocket */
  private closePhone(id: number, code: number, reason: string) {
    this.wsParts.drop(id)
    for (const phone of this.ctx.getWebSockets(`ws:${id}`)) {
      try {
        phone.close(code, reason)
      } catch {
        // 已经关闭
      }
    }
  }

  private newStreamId() {
    for (;;) {
      const id = crypto.getRandomValues(new Uint32Array(1))[0]! >>> 1
      if (
        id &&
        !this.streams.has(id) &&
        !this.wsWaiters.has(id) &&
        this.ctx.getWebSockets(`ws:${id}`).length === 0
      ) {
        return id
      }
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const op = request.headers.get('x-dfy-op')
    if (op === 'connect') {
      return this.acceptPc(request)
    }
    if (op === 'proxy') {
      return this.proxy(request)
    }
    return new Response('bad op', { status: 400 })
  }

  private async acceptPc(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('expected websocket', { status: 426 })
    }
    const meta = await this.meta()
    const token = parseToken(
      request.headers.get('Authorization')?.replace(/^Bearer\s+/i, ''),
      'pc',
      2
    )
    if (
      !meta ||
      !token ||
      token.pcId !== meta.pcId ||
      !sameHash(await sha256(token.secret), meta.secretHash)
    ) {
      return new Response('unauthorized', { status: 401 })
    }
    // 同一台电脑重新连上：断开旧的连接
    for (const old of this.ctx.getWebSockets('pc')) {
      try {
        old.close(4000, 'replaced')
      } catch {
        // 已经断开
      }
    }
    this.failAll('replaced')
    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]
    this.ctx.acceptWebSocket(server, ['pc'])
    server.serializeAttachment({ kind: 'pc', connectedAt: Date.now() } satisfies Attachment)
    meta.origin = new URL(request.url).origin
    meta.lastSeen = Date.now()
    await this.ctx.storage.put('meta', meta)
    await this.purgeExpired()
    return new Response(null, { status: 101, webSocket: client })
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const attachment = ws.deserializeAttachment() as Attachment | null
    if (attachment?.kind === 'phone') {
      this.fromPhone(attachment, message)
      return
    }
    if (attachment?.kind !== 'pc') {
      return
    }
    if (typeof message === 'string') {
      if (message === PING) {
        ws.send(PONG)
        return
      }
      let parsed: PcToRelay
      try {
        parsed = JSON.parse(message) as PcToRelay
      } catch {
        return
      }
      await this.fromPc(ws, parsed)
      return
    }
    const frame = decodeFrame(message)
    if (!frame) {
      return
    }
    if (frame.kind === FRAME.responseBody) {
      const stream = this.streams.get(frame.id)
      stream?.writer.write(frame.payload).catch(() => this.cancelStream(frame.id, false))
    } else if (
      frame.kind === FRAME.wsText ||
      frame.kind === FRAME.wsBinary ||
      frame.kind === FRAME.wsTextPart ||
      frame.kind === FRAME.wsBinaryPart
    ) {
      // 一条长消息电脑会切成几段发来：拼好整条再发给手机，手机那头必须收到和 DSH 发出的一模一样的一条消息
      const message = this.wsParts.push(frame.kind, frame.id, frame.payload)
      if (message === 'too-big') {
        this.closePhone(frame.id, 1009, 'message too big')
        this.sendPc({ t: 'ws-close', id: frame.id, code: 1009, reason: 'message too big' })
        return
      }
      if (!message) {
        return
      }
      for (const phone of this.ctx.getWebSockets(`ws:${frame.id}`)) {
        try {
          phone.send(message.binary ? message.data : decoder.decode(message.data))
        } catch {
          // 手机那头已经断开
        }
      }
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string) {
    const attachment = ws.deserializeAttachment() as Attachment | null
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason)
    } catch {
      // 已经关闭
    }
    if (attachment?.kind === 'phone') {
      this.wsParts.drop(attachment.id)
      this.sendPc({ t: 'ws-close', id: attachment.id, code, reason })
      this.noteActivity(attachment.deviceId)
    } else if (attachment?.kind === 'pc' && !this.pcSocket()) {
      this.failAll('pc offline')
    }
  }

  override async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws, 1011, 'error')
  }

  /** 电脑断开：手机那头的请求和 WebSocket 全部结束 */
  private failAll(reason: string) {
    this.wsParts.clear()
    for (const [id, stream] of this.streams) {
      clearTimeout(stream.timer)
      if (!stream.answered) {
        stream.answered = true
        stream.resolve(pcOfflinePage())
      } else {
        stream.writer.abort(reason).catch(() => {})
      }
      this.streams.delete(id)
    }
    for (const [id, waiter] of this.wsWaiters) {
      clearTimeout(waiter.timer)
      waiter.resolve(null)
      this.wsWaiters.delete(id)
    }
    for (const [id, waiter] of this.cmdWaiters) {
      clearTimeout(waiter.timer)
      waiter.resolve(null)
      this.cmdWaiters.delete(id)
    }
    for (const phone of this.ctx.getWebSockets('phone')) {
      try {
        phone.close(1012, 'pc offline')
      } catch {
        // 已经关闭
      }
    }
  }

  private async fromPc(ws: WebSocket, message: PcToRelay) {
    switch (message.t) {
      case 'hello': {
        const meta = await this.meta()
        if (!meta) {
          return
        }
        if (message.features?.includes(FEATURE_WS_PARTS)) {
          const current = ws.deserializeAttachment() as Attachment | null
          if (current?.kind === 'pc') {
            ws.serializeAttachment({ ...current, parts: true } satisfies Attachment)
          }
        }
        meta.appVersion = message.appVersion
        meta.dsh = message.dsh
        meta.lastSeen = Date.now()
        if (message.name && !meta.name) {
          meta.name = message.name
        }
        await this.ctx.storage.put('meta', meta)
        this.sendPc(
          {
            t: 'welcome',
            pcName: meta.name,
            devices: await this.devices(),
            features: [FEATURE_WS_PARTS],
          },
          ws
        )
        if (message.version !== PROTOCOL_VERSION) {
          console.warn(`pc protocol ${message.version}, relay ${PROTOCOL_VERSION}`)
        }
        return
      }
      case 'dsh': {
        const meta = await this.meta()
        if (meta) {
          meta.dsh = message.dsh
          meta.lastSeen = Date.now()
          await this.ctx.storage.put('meta', meta)
        }
        return
      }
      case 'res': {
        const stream = this.streams.get(message.id)
        if (!stream || stream.answered) {
          return
        }
        stream.answered = true
        clearTimeout(stream.timer)
        const nullBody = [101, 204, 205, 304].includes(message.status)
        stream.resolve(
          new Response(nullBody ? null : (this.readables.get(message.id) ?? null), {
            status: message.status,
            headers: responseHeaders(message.headers, appOrigins(this.env), stream.base),
          })
        )
        this.readables.delete(message.id)
        if (nullBody) {
          stream.writer.close().catch(() => {})
          this.streams.delete(message.id)
        }
        return
      }
      case 'end': {
        const stream = this.streams.get(message.id)
        if (stream) {
          this.streams.delete(message.id)
          stream.writer.close().catch(() => {})
        }
        return
      }
      case 'error': {
        const stream = this.streams.get(message.id)
        if (!stream) {
          return
        }
        this.streams.delete(message.id)
        clearTimeout(stream.timer)
        if (!stream.answered) {
          stream.answered = true
          stream.resolve(
            new Response(message.message, {
              status: message.status ?? 502,
              headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
            })
          )
          this.readables.delete(message.id)
        } else {
          stream.writer.abort(message.message).catch(() => {})
        }
        return
      }
      case 'ws-accept': {
        const waiter = this.wsWaiters.get(message.id)
        if (waiter) {
          clearTimeout(waiter.timer)
          this.wsWaiters.delete(message.id)
          waiter.resolve({ protocol: message.protocol })
        }
        return
      }
      case 'ws-close': {
        const waiter = this.wsWaiters.get(message.id)
        if (waiter) {
          clearTimeout(waiter.timer)
          this.wsWaiters.delete(message.id)
          waiter.resolve(null)
        }
        this.closePhone(message.id, validCloseCode(message.code), message.reason ?? '')
        return
      }
      case 'cmd-result': {
        const waiter = this.cmdWaiters.get(message.id)
        if (waiter) {
          clearTimeout(waiter.timer)
          this.cmdWaiters.delete(message.id)
          waiter.resolve(message)
        }
        if (message.dsh) {
          const meta = await this.meta()
          if (meta) {
            meta.dsh = message.dsh
            await this.ctx.storage.put('meta', meta)
          }
        }
        return
      }
      case 'pair-answer':
        await this.answerPair(message.pairId, message.allow)
        return
      case 'rpc':
        await this.rpc(ws, message)
        return
    }
  }

  private async rpc(ws: WebSocket, message: Extract<PcToRelay, { t: 'rpc' }>) {
    const reply = (ok: boolean, data?: unknown, error?: string) =>
      this.sendPc({ t: 'rpc-result', id: message.id, ok, data, error }, ws)
    try {
      switch (message.op) {
        case 'pair-offer':
          reply(true, await this.createOffer())
          return
        case 'revoke':
          await this.revoke((device) => device.id === message.deviceId)
          reply(true)
          return
        case 'revoke-all':
          await this.revoke(() => true)
          reply(true)
          return
        case 'rename': {
          const meta = await this.meta()
          if (meta) {
            meta.name = String(message.name).slice(0, 60)
            await this.ctx.storage.put('meta', meta)
          }
          reply(true)
          return
        }
        case 'forget':
          reply(true)
          this.failAll('forgotten')
          await this.dropCode()
          await this.ctx.storage.deleteAll()
          try {
            ws.close(4001, 'forgotten')
          } catch {
            // 已经关闭
          }
          return
      }
    } catch (error) {
      reply(false, undefined, error instanceof Error ? error.message : String(error))
    }
  }

  // ---------- 手机的请求 ----------

  private readables = new Map<number, ReadableStream<Uint8Array>>()

  /** Worker 已经拆好：x-dfy-session 是会话，x-dfy-path 是 DSH 的路径（含查询参数） */
  private async proxy(request: Request): Promise<Response> {
    const token = request.headers.get('x-dfy-session')
    const path = request.headers.get('x-dfy-path') ?? '/'
    const session = await this.checkSession(token)
    if (!session || !token || !path.startsWith('/')) {
      return new Response(null, { status: 401 })
    }
    const pc = this.pcSocket()
    if (!pc) {
      return pcOfflinePage()
    }
    this.noteActivity(session.id, session)
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      return this.proxyWebSocket(request, path, session)
    }
    const base = sessionPath(token)
    const id = this.newStreamId()
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const writer = writable.getWriter()
    const hasBody = request.body !== null && request.method !== 'GET' && request.method !== 'HEAD'
    const response = new Promise<Response>((resolve) => {
      const timer = setTimeout(() => {
        const stream = this.streams.get(id)
        if (stream && !stream.answered) {
          stream.answered = true
          this.streams.delete(id)
          this.readables.delete(id)
          this.sendPc({ t: 'cancel', id })
          resolve(new Response('The computer did not answer in time.', { status: 504 }))
        }
      }, HEAD_TIMEOUT)
      this.streams.set(id, {
        writer,
        resolve,
        answered: false,
        timer,
        deviceId: session.id,
        base,
      })
      // 手机关掉页面或取消请求时，可写端会报错：马上通知电脑，不必等到下一段数据
      writer.closed.catch(() => this.cancelStream(id, false))
    })
    this.readables.set(id, readable)
    this.sendPc({
      t: 'req',
      id,
      method: request.method,
      path,
      headers: requestHeaders(request.headers),
      body: hasBody,
    })
    if (hasBody && request.body) {
      this.ctx.waitUntil(this.pumpBody(id, request.body))
    }
    return response
  }

  private async pumpBody(id: number, body: ReadableStream<Uint8Array>) {
    const reader = body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        if (!this.streams.has(id)) {
          await reader.cancel()
          return
        }
        for (let offset = 0; offset < value.byteLength; offset += MAX_CHUNK) {
          this.sendPcFrame(
            encodeFrame(FRAME.requestBody, id, value.subarray(offset, offset + MAX_CHUNK))
          )
        }
      }
      this.sendPc({ t: 'req-end', id })
    } catch {
      this.cancelStream(id)
    }
  }

  /** 手机不要这个响应了（断开或取消）：让电脑停下对应的请求 */
  private cancelStream(id: number, abort = true) {
    const stream = this.streams.get(id)
    if (!stream) {
      return
    }
    this.streams.delete(id)
    this.readables.delete(id)
    clearTimeout(stream.timer)
    if (abort) {
      stream.writer.abort(new Error('cancelled')).catch(() => {})
    }
    this.sendPc({ t: 'cancel', id })
  }

  private async proxyWebSocket(
    request: Request,
    path: string,
    device: DeviceRecord
  ): Promise<Response> {
    const id = this.newStreamId()
    const protocols = (request.headers.get('Sec-WebSocket-Protocol') ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    const accepted = await new Promise<{ protocol?: string } | null>((resolve) => {
      const timer = setTimeout(() => {
        this.wsWaiters.delete(id)
        this.sendPc({ t: 'ws-close', id, code: 1001, reason: 'timeout' })
        resolve(null)
      }, 20_000)
      this.wsWaiters.set(id, { resolve, timer })
      this.sendPc({
        t: 'ws-open',
        id,
        path,
        headers: requestHeaders(request.headers),
        protocols,
      })
    })
    if (!accepted) {
      return new Response('The computer refused the connection.', { status: 502 })
    }
    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]
    this.ctx.acceptWebSocket(server, ['phone', `ws:${id}`])
    server.serializeAttachment({ kind: 'phone', id, deviceId: device.id } satisfies Attachment)
    this.noteActivity(device.id, device)
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: accepted.protocol ? { 'Sec-WebSocket-Protocol': accepted.protocol } : {},
    })
  }

  private fromPhone(
    attachment: Extract<Attachment, { kind: 'phone' }>,
    message: string | ArrayBuffer
  ) {
    const sent =
      typeof message === 'string'
        ? this.sendPcWsMessage(false, attachment.id, encoder.encode(message))
        : this.sendPcWsMessage(true, attachment.id, new Uint8Array(message))
    if (!sent) {
      this.closePhone(attachment.id, 1012, 'pc offline')
    }
  }

  /** 告诉电脑哪台手机正在用（电脑上显示「正在远程操控」） */
  private noteActivity(deviceId: string, device?: DeviceRecord) {
    const sockets = this.ctx
      .getWebSockets('phone')
      .filter((ws) => (ws.deserializeAttachment() as Attachment | null)?.kind === 'phone')
      .filter(
        (ws) =>
          (ws.deserializeAttachment() as Extract<Attachment, { kind: 'phone' }>).deviceId ===
          deviceId
      )
      .filter((ws) => ws.readyState === WebSocket.OPEN).length
    const last = this.activitySent.get(deviceId)
    const now = Date.now()
    if (last && last.sockets === sockets && now - last.at < 30_000) {
      return
    }
    this.activitySent.set(deviceId, { at: now, sockets })
    const send = (record: DeviceRecord | undefined) => {
      if (record) {
        this.sendPc({
          t: 'activity',
          deviceId,
          name: record.name,
          platform: record.platform,
          sockets,
        })
      }
    }
    if (device) {
      send(device)
    } else {
      void this.ctx.storage.get<DeviceRecord>(`device:${deviceId}`).then(send)
    }
  }

  // ---------- 手机的身份 ----------

  private async touch(device: DeviceRecord) {
    const now = Date.now()
    if (now - (this.seenWritten.get(device.id) ?? device.lastSeen) > 5 * MINUTE) {
      this.seenWritten.set(device.id, now)
      device.lastSeen = now
      await this.ctx.storage.put(`device:${device.id}`, device)
    }
  }

  /** 设备令牌：dev.<电脑编号>.<设备编号>.<密钥> */
  private async checkDevice(token: string | null | undefined): Promise<DeviceRecord | null> {
    const parsed = parseToken(token, 'dev', 3)
    const meta = await this.meta()
    if (!parsed || !meta || parsed.pcId !== meta.pcId) {
      return null
    }
    const device = await this.ctx.storage.get<DeviceRecord>(`device:${parsed.id}`)
    if (!device || !sameHash(await sha256(parsed.secret), device.hash)) {
      return null
    }
    if (Date.now() - Math.max(device.lastSeen, this.seenWritten.get(device.id) ?? 0) > DEVICE_TTL) {
      await this.ctx.storage.delete(`device:${device.id}`)
      return null
    }
    await this.touch(device)
    return device
  }

  /** 进入工作台的会话 Cookie：ss.<电脑编号>.<会话编号>.<密钥> */
  private async checkSession(value: string | null): Promise<DeviceRecord | null> {
    const parsed = parseToken(value, 'ss', 3)
    const meta = await this.meta()
    if (!parsed || !meta || parsed.pcId !== meta.pcId) {
      return null
    }
    const grant = await this.ctx.storage.get<GrantRecord>(`session:${parsed.id}`)
    if (
      !grant ||
      grant.expiresAt < Date.now() ||
      !sameHash(await sha256(parsed.secret), grant.hash)
    ) {
      return null
    }
    const device = await this.ctx.storage.get<DeviceRecord>(`device:${grant.deviceId}`)
    if (!device) {
      return null
    }
    await this.touch(device)
    return device
  }

  // ---------- 给手机 App 的接口（由 Worker 调用） ----------

  async status(token: string | null): Promise<ApiResult> {
    const device = await this.checkDevice(token)
    const meta = await this.meta()
    if (!device || !meta) {
      return fail(401, 'unpaired')
    }
    this.noteActivity(device.id, device)
    return ok({
      pcName: meta.name,
      online: this.pcSocket() !== null,
      lastSeen: meta.lastSeen,
      dsh: meta.dsh,
      deviceId: device.id,
    })
  }

  async ticket(token: string | null): Promise<ApiResult> {
    const device = await this.checkDevice(token)
    const meta = await this.meta()
    if (!device || !meta) {
      return fail(401, 'unpaired')
    }
    const id = randomId()
    const secret = randomSecret()
    await this.ctx.storage.put(`ticket:${id}`, {
      deviceId: device.id,
      hash: await sha256(secret),
      expiresAt: Date.now() + TICKET_TTL,
    } satisfies GrantRecord)
    return ok({ ticket: `tk.${meta.pcId}.${id}.${secret}` })
  }

  /** 用进入票据换会话 Cookie 的值（票据只能用一次） */
  async enter(ticket: string): Promise<string | null> {
    const parsed = parseToken(ticket, 'tk', 3)
    const meta = await this.meta()
    if (!parsed || !meta || parsed.pcId !== meta.pcId) {
      return null
    }
    const grant = await this.ctx.storage.get<GrantRecord>(`ticket:${parsed.id}`)
    await this.ctx.storage.delete(`ticket:${parsed.id}`)
    if (
      !grant ||
      grant.expiresAt < Date.now() ||
      !sameHash(await sha256(parsed.secret), grant.hash)
    ) {
      return null
    }
    if (!(await this.ctx.storage.get(`device:${grant.deviceId}`))) {
      return null
    }
    const id = randomId()
    const secret = randomSecret()
    await this.ctx.storage.put(`session:${id}`, {
      deviceId: grant.deviceId,
      hash: await sha256(secret),
      expiresAt: Date.now() + SESSION_TTL,
    } satisfies GrantRecord)
    return `ss.${meta.pcId}.${id}.${secret}`
  }

  async command(token: string | null, op: 'start-dsh' | 'stop-dsh'): Promise<ApiResult> {
    const device = await this.checkDevice(token)
    if (!device) {
      return fail(401, 'unpaired')
    }
    if (!this.pcSocket()) {
      return fail(409, 'offline')
    }
    const id = this.newStreamId()
    const result = await new Promise<Extract<PcToRelay, { t: 'cmd-result' }> | null>((resolve) => {
      const timer = setTimeout(() => {
        this.cmdWaiters.delete(id)
        resolve(null)
      }, 30_000)
      this.cmdWaiters.set(id, { resolve, timer })
      this.sendPc({ t: 'cmd', id, op })
    })
    if (!result) {
      return fail(504, 'timeout')
    }
    return result.ok ? ok({ dsh: result.dsh }) : fail(409, result.error ?? 'failed')
  }

  async unpair(token: string | null): Promise<ApiResult> {
    const device = await this.checkDevice(token)
    if (!device) {
      return fail(401, 'unpaired')
    }
    await this.revoke((item) => item.id === device.id)
    return ok()
  }

  // ---------- 配对 ----------

  private async createOffer(): Promise<PairOffer> {
    const meta = await this.meta()
    if (!meta?.origin) {
      throw new Error('not connected')
    }
    await this.dropCode()
    const secret = randomSecret()
    const code = randomPairCode()
    const expiresAt = Date.now() + OFFER_TTL
    await this.ctx.storage.put('offer', {
      sHash: await sha256(secret),
      cHash: await sha256(code),
      code,
      expiresAt,
      attempts: 0,
    } satisfies OfferRecord)
    await this.env.PAIRING.get(this.env.PAIRING.idFromName('index')).put(code, meta.pcId, expiresAt)
    return { url: pairUrl(meta.origin, meta.pcId, secret), code, expiresAt }
  }

  private async dropCode() {
    const offer = await this.ctx.storage.get<OfferRecord>('offer')
    if (offer) {
      await this.ctx.storage.delete('offer')
      await this.env.PAIRING.get(this.env.PAIRING.idFromName('index'))
        .drop(offer.code)
        .catch(() => {})
    }
  }

  async pairStart(input: {
    secret?: string
    code?: string
    name: string
    platform: string
  }): Promise<ApiResult> {
    const meta = await this.meta()
    const offer = await this.ctx.storage.get<OfferRecord>('offer')
    if (!meta || !offer || offer.expiresAt < Date.now() || offer.attempts >= OFFER_ATTEMPTS) {
      return fail(410, 'expired')
    }
    const matches = input.secret
      ? sameHash(await sha256(input.secret), offer.sHash)
      : input.code
        ? sameHash(await sha256(input.code), offer.cHash)
        : false
    if (!matches) {
      offer.attempts += 1
      await this.ctx.storage.put('offer', offer)
      return fail(403, 'invalid')
    }
    if (!this.pcSocket()) {
      return fail(409, 'offline')
    }
    await this.dropCode()
    const pairId = randomId()
    const secret = randomSecret()
    const expiresAt = Date.now() + PAIR_TTL
    const name = String(input.name || 'Phone').slice(0, 40)
    const platform = String(input.platform || 'web').slice(0, 20)
    await this.ctx.storage.put(`pair:${pairId}`, {
      hash: await sha256(secret),
      name,
      platform,
      status: 'waiting',
      expiresAt,
    } satisfies PairRecord)
    this.sendPc({ t: 'pair-request', pairId, name, platform, expiresAt })
    return ok({ handle: `pr.${meta.pcId}.${pairId}.${secret}`, pcName: meta.name, expiresAt })
  }

  async pairPoll(handle: string): Promise<ApiResult> {
    const parsed = parseToken(handle, 'pr', 3)
    const meta = await this.meta()
    if (!parsed || !meta || parsed.pcId !== meta.pcId) {
      return fail(404, 'not-found')
    }
    const key = `pair:${parsed.id}`
    const record = await this.ctx.storage.get<PairRecord>(key)
    if (!record || !sameHash(await sha256(parsed.secret), record.hash)) {
      return fail(404, 'not-found')
    }
    if (record.status === 'waiting') {
      if (record.expiresAt < Date.now()) {
        await this.ctx.storage.delete(key)
        this.sendPc({ t: 'pair-closed', pairId: parsed.id })
        return ok({ status: 'expired' })
      }
      return ok({ status: 'waiting' })
    }
    // 结果只给一次
    await this.ctx.storage.delete(key)
    if (record.status === 'denied') {
      return ok({ status: 'denied' })
    }
    return ok({
      status: 'approved',
      token: record.token,
      deviceId: record.deviceId,
      pcName: meta.name,
    })
  }

  private async answerPair(pairId: string, allow: boolean) {
    const key = `pair:${pairId}`
    const record = await this.ctx.storage.get<PairRecord>(key)
    const meta = await this.meta()
    if (!record || !meta || record.status !== 'waiting' || record.expiresAt < Date.now()) {
      return
    }
    if (!allow) {
      record.status = 'denied'
      await this.ctx.storage.put(key, record)
      return
    }
    const deviceId = randomId()
    const secret = randomSecret()
    const now = Date.now()
    const device: DeviceRecord = {
      id: deviceId,
      name: record.name,
      platform: record.platform,
      createdAt: now,
      lastSeen: now,
      hash: await sha256(secret),
    }
    await this.ctx.storage.put(`device:${deviceId}`, device)
    record.status = 'approved'
    record.deviceId = deviceId
    record.token = `dev.${meta.pcId}.${deviceId}.${secret}`
    // 手机来取之前多留一会儿
    record.expiresAt = now + PAIR_TTL
    await this.ctx.storage.put(key, record)
    this.sendPc({ t: 'devices', devices: await this.devices() })
  }

  // ---------- 设备列表 ----------

  private async devices(): Promise<RemoteDevice[]> {
    const map = await this.ctx.storage.list<DeviceRecord>({ prefix: 'device:' })
    const now = Date.now()
    return [...map.values()]
      .filter((device) => now - device.lastSeen <= DEVICE_TTL)
      .map(publicDevice)
      .sort((a, b) => b.lastSeen - a.lastSeen)
  }

  private async revoke(match: (device: DeviceRecord) => boolean) {
    const devices = await this.ctx.storage.list<DeviceRecord>({ prefix: 'device:' })
    const removed = new Set<string>()
    for (const [key, device] of devices) {
      if (match(device)) {
        removed.add(device.id)
        await this.ctx.storage.delete(key)
      }
    }
    if (removed.size === 0) {
      return
    }
    for (const prefix of ['session:', 'ticket:']) {
      const grants = await this.ctx.storage.list<GrantRecord>({ prefix })
      for (const [key, grant] of grants) {
        if (removed.has(grant.deviceId)) {
          await this.ctx.storage.delete(key)
        }
      }
    }
    for (const phone of this.ctx.getWebSockets('phone')) {
      const attachment = phone.deserializeAttachment() as Attachment | null
      if (attachment?.kind === 'phone' && removed.has(attachment.deviceId)) {
        try {
          phone.close(4003, 'revoked')
        } catch {
          // 已经关闭
        }
      }
    }
    for (const [id, stream] of this.streams) {
      if (removed.has(stream.deviceId)) {
        this.cancelStream(id)
      }
    }
    this.sendPc({ t: 'devices', devices: await this.devices() })
  }

  private async purgeExpired() {
    const now = Date.now()
    for (const prefix of ['session:', 'ticket:']) {
      const grants = await this.ctx.storage.list<GrantRecord>({ prefix })
      for (const [key, grant] of grants) {
        if (grant.expiresAt < now) {
          await this.ctx.storage.delete(key)
        }
      }
    }
    const pairs = await this.ctx.storage.list<PairRecord>({ prefix: 'pair:' })
    for (const [key, record] of pairs) {
      if (record.expiresAt < now) {
        await this.ctx.storage.delete(key)
      }
    }
    const devices = await this.ctx.storage.list<DeviceRecord>({ prefix: 'device:' })
    for (const [key, device] of devices) {
      if (now - device.lastSeen > DEVICE_TTL) {
        await this.ctx.storage.delete(key)
      }
    }
  }
}

/** 手动输入的配对码 → 哪台电脑（全局只有一个实例） */
export class PairingIndex extends DurableObject<Env> {
  async put(code: string, pcId: string, expiresAt: number) {
    await this.ctx.storage.put(`code:${code}`, { pcId, expiresAt })
    // 顺便清理过期的码
    const all = await this.ctx.storage.list<{ pcId: string; expiresAt: number }>({
      prefix: 'code:',
    })
    for (const [key, value] of all) {
      if (value.expiresAt < Date.now()) {
        await this.ctx.storage.delete(key)
      }
    }
  }

  async find(code: string): Promise<string | null> {
    const value = await this.ctx.storage.get<{ pcId: string; expiresAt: number }>(`code:${code}`)
    return value && value.expiresAt >= Date.now() ? value.pcId : null
  }

  async drop(code: string) {
    await this.ctx.storage.delete(`code:${code}`)
  }
}

const validCloseCode = (code: number | undefined) =>
  code !== undefined && (code === 1000 || (code >= 3000 && code <= 4999)) ? code : 1000
