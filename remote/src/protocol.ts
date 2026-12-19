/**
 * 远程操控中转协议：电脑上的大肥鱼（连接器）与中转 Worker 的 Durable Object 之间只有一条 WebSocket。
 * 手机的每个 HTTP 请求、每条 WebSocket 都分配一个流编号，在这条连接里来回传。
 *
 * 控制消息是 JSON 文本帧；请求体、响应体、WebSocket 消息是二进制帧：
 *   [1 字节类型][4 字节流编号（大端）][内容]
 *
 * 一条 WebSocket 消息超过 MAX_CHUNK 时切成几段：前面几段用 wsTextPart / wsBinaryPart（「后面还有」），
 * 最后一段用 wsText / wsBinary。收的一方拼好整条再交出去，手机和 DSH 看到的仍是原来那一条消息。
 *
 * 这个文件同时被 Worker（remote/src）和 Windows 端（desktop/src/remoteLink.ts）使用，只能用两边都有的 API。
 */

export const PROTOCOL_VERSION = 1

/** 电脑保持连接用的心跳：中转自动回复，不唤醒 Durable Object */
export const PING = 'dfy-ping'
export const PONG = 'dfy-pong'

/** 二进制帧类型 */
export const FRAME = {
  /** 中转 → 电脑：手机请求体的一段 */
  requestBody: 1,
  /** 电脑 → 中转：DSH 响应体的一段 */
  responseBody: 2,
  /** 双向：WebSocket 文本消息（切段时是最后一段） */
  wsText: 3,
  /** 双向：WebSocket 二进制消息（切段时是最后一段） */
  wsBinary: 4,
  /** 双向：WebSocket 文本消息的一段，后面还有 */
  wsTextPart: 5,
  /** 双向：WebSocket 二进制消息的一段，后面还有 */
  wsBinaryPart: 6,
} as const

export type FrameKind = (typeof FRAME)[keyof typeof FRAME]

/** 能收切段的 WebSocket 消息（wsTextPart / wsBinaryPart）：电脑在 hello、中转在 welcome 里声明 */
export const FEATURE_WS_PARTS = 'ws-parts'

/** 一段内容的上限，留足 WebSocket 单条消息的余量 */
export const MAX_CHUNK = 256 * 1024

export const encodeFrame = (kind: FrameKind, id: number, payload: Uint8Array): Uint8Array => {
  const frame = new Uint8Array(5 + payload.byteLength)
  frame[0] = kind
  new DataView(frame.buffer).setUint32(1, id >>> 0)
  frame.set(payload, 5)
  return frame
}

export const decodeFrame = (
  data: ArrayBuffer | Uint8Array
): { kind: number; id: number; payload: Uint8Array } | null => {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  if (bytes.byteLength < 5) {
    return null
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { kind: bytes[0]!, id: view.getUint32(1), payload: bytes.subarray(5) }
}

/**
 * 把一条 WebSocket 消息编成帧：不超过 MAX_CHUNK 就是一帧；超过时切段，
 * parts 为 false（对方是不认切段的旧版本）时退回旧做法，每段都当成完整消息
 */
export const encodeWsMessage = (
  binary: boolean,
  id: number,
  payload: Uint8Array,
  parts = true
): Uint8Array[] => {
  const last = binary ? FRAME.wsBinary : FRAME.wsText
  const more = parts ? (binary ? FRAME.wsBinaryPart : FRAME.wsTextPart) : last
  const frames: Uint8Array[] = []
  let offset = 0
  do {
    const end = Math.min(offset + MAX_CHUNK, payload.byteLength)
    frames.push(
      encodeFrame(end < payload.byteLength ? more : last, id, payload.subarray(offset, end))
    )
    offset = end
  } while (offset < payload.byteLength)
  return frames
}

/** 拼好的整条 WebSocket 消息上限：超过就断开这条连接（1009），不在内存里无限攒 */
export const MAX_WS_MESSAGE = 32 * 1024 * 1024

export type WsMessage = { binary: boolean; data: Uint8Array }

/** 按流编号把切段的 WebSocket 消息拼回整条 */
export class WsAssembler {
  private pending = new Map<number, { binary: boolean; chunks: Uint8Array[]; size: number }>()

  /**
   * 收到一帧 wsText / wsBinary / wsTextPart / wsBinaryPart：
   * 整条到齐返回消息；还没到齐返回 null；超过上限返回 'too-big'（已丢掉攒着的内容）
   */
  push(kind: number, id: number, payload: Uint8Array): WsMessage | null | 'too-big' {
    const binary = kind === FRAME.wsBinary || kind === FRAME.wsBinaryPart
    const final = kind === FRAME.wsText || kind === FRAME.wsBinary
    const entry = this.pending.get(id)
    if (!entry) {
      if (final) {
        return { binary, data: payload }
      }
      if (payload.byteLength > MAX_WS_MESSAGE) {
        return 'too-big'
      }
      // 帧的内容是 WebSocket 消息的一部分，可能是收到的整个缓冲区的视图：复制一份再攒
      this.pending.set(id, { binary, chunks: [payload.slice()], size: payload.byteLength })
      return null
    }
    entry.size += payload.byteLength
    if (entry.size > MAX_WS_MESSAGE) {
      this.pending.delete(id)
      return 'too-big'
    }
    if (!final) {
      entry.chunks.push(payload.slice())
      return null
    }
    this.pending.delete(id)
    const data = new Uint8Array(entry.size)
    let offset = 0
    for (const chunk of [...entry.chunks, payload]) {
      data.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { binary: entry.binary, data }
  }

  /** 这条 WebSocket 关了：丢掉没拼完的内容 */
  drop(id: number) {
    this.pending.delete(id)
  }

  clear() {
    this.pending.clear()
  }
}

export type HeaderList = [string, string][]

/** 电脑上 DSH 的状态（手机端显示用） */
export type RemoteDshState =
  | 'not-installed'
  | 'installing'
  | 'moving'
  | 'installed'
  | 'starting'
  | 'running'
  | 'stopped'
  | 'error'

export type RemoteDshInfo = {
  state: RemoteDshState
  dshVersion?: string
  error?: string
  /** 能不能从手机启动：电脑上启动过一次（有 API Key） */
  canStart?: boolean
  /**
   * 电脑上 DSH 里第三方模型的额度（结构是 src/platform/desktopApi.ts 的 DshQuotaSnapshot，不带 Key）。
   * 中转原样保存、原样交给手机，所以旧版中转也能转；旧版电脑没有这一项
   */
  quotas?: unknown
}

export type RemoteDevice = {
  id: string
  name: string
  platform: string
  createdAt: number
  lastSeen: number
}

/** 中转 → 电脑 */
export type RelayToPc =
  | {
      t: 'welcome'
      pcName: string
      devices: RemoteDevice[]
      /** 中转支持的能力，例如 FEATURE_WS_PARTS；旧版本中转没有这一项 */
      features?: string[]
    }
  | { t: 'req'; id: number; method: string; path: string; headers: HeaderList; body: boolean }
  | { t: 'req-end'; id: number }
  | { t: 'cancel'; id: number }
  | { t: 'ws-open'; id: number; path: string; headers: HeaderList; protocols: string[] }
  | { t: 'ws-close'; id: number; code?: number; reason?: string }
  | { t: 'cmd'; id: number; op: 'start-dsh' | 'stop-dsh' }
  | { t: 'pair-request'; pairId: string; name: string; platform: string; expiresAt: number }
  | { t: 'pair-closed'; pairId: string }
  | { t: 'activity'; deviceId: string; name: string; platform: string; sockets: number }
  | { t: 'devices'; devices: RemoteDevice[] }
  | { t: 'rpc-result'; id: number; ok: boolean; data?: unknown; error?: string }

/** 电脑 → 中转 */
export type PcToRelay =
  | {
      t: 'hello'
      version: number
      appVersion: string
      name: string
      dsh: RemoteDshInfo
      /** 支持的能力，例如 FEATURE_WS_PARTS；旧版本没有这一项 */
      features?: string[]
    }
  | { t: 'dsh'; dsh: RemoteDshInfo }
  | { t: 'res'; id: number; status: number; headers: HeaderList }
  | { t: 'end'; id: number }
  | { t: 'error'; id: number; status?: number; message: string }
  | { t: 'ws-accept'; id: number; protocol?: string }
  | { t: 'ws-close'; id: number; code?: number; reason?: string }
  | { t: 'cmd-result'; id: number; ok: boolean; dsh?: RemoteDshInfo; error?: string }
  | { t: 'pair-answer'; pairId: string; allow: boolean }
  | { t: 'rpc'; id: number; op: 'pair-offer' }
  | { t: 'rpc'; id: number; op: 'revoke'; deviceId: string }
  | { t: 'rpc'; id: number; op: 'revoke-all' }
  | { t: 'rpc'; id: number; op: 'rename'; name: string }
  | { t: 'rpc'; id: number; op: 'forget' }

/** pair-offer 的结果：二维码里放 url，手动输入用 code */
export type PairOffer = { url: string; code: string; expiresAt: number }

// ---------- 令牌格式 ----------

/** 中转自己的路径前缀 */
export const CONTROL_PREFIX = '/_dfy/'

/**
 * DSH 工作台挂在 /_dfy/s/<会话>/ 下面：DSH 的页面只用相对地址（按 document.baseURI 拼接口和 WebSocket 地址），
 * 所以会话放在路径里就够了，不需要 Cookie。这样中转和网页版不在同一个网站时（iPhone 不允许第三方 Cookie）也能用
 */
export const SESSION_PREFIX = `${CONTROL_PREFIX}s/`

export const sessionPath = (session: string) => `${SESSION_PREFIX}${session}/`

/** /_dfy/s/<会话>/<DSH 路径> → { session, path: '/<DSH 路径>' }；没有结尾斜杠时 path 为 null */
export const splitSessionPath = (
  pathname: string
): { session: string; path: string | null } | null => {
  if (!pathname.startsWith(SESSION_PREFIX)) {
    return null
  }
  const rest = pathname.slice(SESSION_PREFIX.length)
  const slash = rest.indexOf('/')
  const session = slash < 0 ? rest : rest.slice(0, slash)
  if (!session) {
    return null
  }
  return { session, path: slash < 0 ? null : rest.slice(slash) }
}

const ID = /^[0-9a-f]{32}$/
const SECRET = /^[A-Za-z0-9_-]{43}$/

/** `<前缀>.<电脑编号>.<编号>.<密钥>` 或 `<前缀>.<电脑编号>.<密钥>` */
export const parseToken = (
  value: string | null | undefined,
  prefix: string,
  parts: 2 | 3
): { pcId: string; id: string; secret: string } | null => {
  if (!value) {
    return null
  }
  const items = value.split('.')
  if (items.length !== parts + 1 || items[0] !== prefix) {
    return null
  }
  const pcId = items[1]!
  const id = parts === 3 ? items[2]! : pcId
  const secret = items[parts]!
  if (!ID.test(pcId) || !ID.test(id) || !SECRET.test(secret)) {
    return null
  }
  return { pcId, id, secret }
}

export const isPcId = (value: unknown): value is string =>
  typeof value === 'string' && ID.test(value)

/** 手动输入的配对码：8 位，不含容易看错的 I L O U */
export const PAIR_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export const normalizePairCode = (input: string): string | null => {
  const code = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return code.length === 8 && [...code].every((char) => PAIR_CODE_ALPHABET.includes(char))
    ? code
    : null
}

export const formatPairCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`

/** 二维码内容：`https://中转/_dfy/pair#p=<电脑编号>&s=<密钥>`；系统相机扫到会打开提示页 */
export const pairUrl = (relay: string, pcId: string, secret: string) =>
  `${relay.replace(/\/+$/, '')}${CONTROL_PREFIX}pair#p=${pcId}&s=${secret}`

export const parsePairUrl = (
  text: string
): { relay: string; pcId: string; secret: string } | null => {
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    return null
  }
  if (!/^https?:$/.test(url.protocol) || url.pathname !== `${CONTROL_PREFIX}pair`) {
    return null
  }
  const params = new URLSearchParams(url.hash.slice(1))
  const pcId = params.get('p')
  const secret = params.get('s')
  if (!isPcId(pcId) || !secret || !SECRET.test(secret)) {
    return null
  }
  return { relay: url.origin, pcId, secret }
}

// ---------- 中转地址 ----------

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
