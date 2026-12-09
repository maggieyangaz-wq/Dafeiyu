/**
 * 手机端远程操控：和自己电脑上的大肥鱼配对，查看电脑和 DSH 的状态，打开电脑上的 DSH 工作台。
 * 配对结果（中转地址、设备令牌）只存在这台手机的 localStorage 里；中转地址来自电脑上的二维码，
 * 或手动输入配对码时一起填写。
 */
import { create } from 'zustand'
import {
  normalizePairCode,
  normalizeRelay,
  parsePairUrl,
  PROTOCOL_VERSION,
  type RemoteDshInfo,
} from '../../remote/src/protocol.js'
import { getPlatform } from '../platform/index.js'

export type Pairing = {
  relay: string
  pcName: string
  deviceId: string
  token: string
  pairedAt: number
}

export type RemotePcStatus = {
  pcName: string
  online: boolean
  lastSeen?: number
  dsh?: RemoteDshInfo
}

/**
 * bad-qr 不是大肥鱼的配对二维码；bad-relay 中转地址不对；app-not-allowed 中转没有允许这个网页版 / App；
 * invalid 配对码不对；expired 配对码过期或用过了；offline 电脑不在线；denied 电脑上点了拒绝；
 * unpaired 这台手机已被移除；network 连不上中转
 */
export type RemoteError =
  | 'bad-qr'
  | 'bad-relay'
  | 'app-not-allowed'
  | 'invalid'
  | 'expired'
  | 'offline'
  | 'denied'
  | 'unpaired'
  | 'never-started'
  | 'not-installed'
  | 'busy'
  | 'timeout'
  | 'network'

export class RemoteFailure extends Error {
  readonly code: RemoteError

  constructor(code: RemoteError) {
    super(code)
    this.code = code
  }
}

const PAIRING_KEY = 'dafeiyu:remote-pairing'
const RELAY_KEY = 'dafeiyu:remote-relay'

const loadPairing = (): Pairing | null => {
  try {
    const value = JSON.parse(localStorage.getItem(PAIRING_KEY) ?? 'null') as Pairing | null
    return value && typeof value.token === 'string' && typeof value.relay === 'string'
      ? value
      : null
  } catch {
    return null
  }
}

type RemoteState = {
  pairing: Pairing | null
  status: RemotePcStatus | null
  /** 最近一次查询状态失败的原因 */
  error: RemoteError | null
  loading: boolean
  /** 被电脑移除后提示一次 */
  removed: boolean
}

export const useRemote = create<RemoteState>(() => ({
  pairing: loadPairing(),
  status: null,
  error: null,
  loading: false,
  removed: false,
}))

/** 上次填的中转地址（手动输入配对码时预先填好） */
export const lastRelay = () => {
  try {
    return localStorage.getItem(RELAY_KEY) ?? ''
  } catch {
    return ''
  }
}

const savePairing = (pairing: Pairing | null) => {
  try {
    if (pairing) {
      localStorage.setItem(PAIRING_KEY, JSON.stringify(pairing))
      localStorage.setItem(RELAY_KEY, pairing.relay)
    } else {
      localStorage.removeItem(PAIRING_KEY)
    }
  } catch {
    // 忽略
  }
  useRemote.setState({ pairing, status: null, error: null })
}

/** 在电脑上显示的这台手机的名字 */
export const deviceName = () => {
  const platform = getPlatform()
  if (platform === 'ios') {
    return /iPad/.test(navigator.userAgent) ||
      (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))
      ? 'iPad'
      : 'iPhone'
  }
  if (platform === 'android') {
    const model = /Android [\d.]+; ([^;)]+)/.exec(navigator.userAgent)?.[1]?.trim()
    return model && model !== 'K' ? model.slice(0, 40) : 'Android'
  }
  return 'Browser'
}

const devicePlatform = () => {
  const platform = getPlatform()
  return platform === 'ios' || platform === 'android' ? platform : 'web'
}

type Json = Record<string, unknown>

const call = async (
  relay: string,
  path: string,
  { method = 'GET', token, body }: { method?: string; token?: string; body?: Json } = {}
): Promise<{ status: number; body: Json }> => {
  let response: Response
  try {
    response = await fetch(`${relay}/_dfy/api/${path}`, {
      method,
      cache: 'no-store',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new RemoteFailure(await diagnose(relay))
  }
  const json = (await response.json().catch(() => ({}))) as Json
  return { status: response.status, body: json }
}

/** 请求失败时查明原因：地址不对、中转没允许这个 App，还是网络问题 */
const diagnose = async (relay: string): Promise<RemoteError> => {
  try {
    const response = await fetch(`${relay}/_dfy/health`, { cache: 'no-store' })
    const body = (await response.json()) as {
      ok?: boolean
      protocol?: number
      appAllowed?: boolean | null
    }
    if (body.ok !== true || body.protocol !== PROTOCOL_VERSION) {
      return 'bad-relay'
    }
    return body.appAllowed === false ? 'app-not-allowed' : 'network'
  } catch {
    return 'network'
  }
}

const errorOf = (body: Json, fallback: RemoteError): RemoteError => {
  const code = body.error
  return typeof code === 'string' &&
    [
      'invalid',
      'expired',
      'offline',
      'unpaired',
      'never-started',
      'not-installed',
      'busy',
      'timeout',
    ].includes(code)
    ? (code as RemoteError)
    : fallback
}

// ---------- 配对 ----------

export type PairStart = { relay: string; handle: string; pcName: string; expiresAt: number }

/** 扫到的二维码是不是大肥鱼的配对二维码（扫码时用来决定停下还是继续扫） */
export const isPairQr = (text: string): boolean => {
  const parsed = parsePairUrl(text)
  return Boolean(parsed && normalizeRelay(parsed.relay))
}

/** 扫到的二维码内容 */
export const pairWithQr = async (text: string): Promise<PairStart> => {
  const parsed = parsePairUrl(text)
  const relay = parsed ? normalizeRelay(parsed.relay) : null
  if (!parsed || !relay) {
    throw new RemoteFailure('bad-qr')
  }
  return startPair(relay, { pcId: parsed.pcId, secret: parsed.secret })
}

/** 手动输入的中转地址和配对码 */
export const pairWithCode = async (relayInput: string, codeInput: string): Promise<PairStart> => {
  const relay = normalizeRelay(relayInput)
  if (!relay) {
    throw new RemoteFailure('bad-relay')
  }
  const code = normalizePairCode(codeInput)
  if (!code) {
    throw new RemoteFailure('invalid')
  }
  return startPair(relay, { code })
}

const startPair = async (relay: string, credential: Json): Promise<PairStart> => {
  const { status, body } = await call(relay, 'pair', {
    method: 'POST',
    body: { ...credential, name: deviceName(), platform: devicePlatform() },
  })
  if (status === 404 || (status >= 400 && typeof body.error !== 'string')) {
    throw new RemoteFailure(status === 404 ? 'bad-relay' : 'network')
  }
  if (status !== 200) {
    throw new RemoteFailure(errorOf(body, status === 403 ? 'invalid' : 'network'))
  }
  return {
    relay,
    handle: String(body.handle),
    pcName: String(body.pcName ?? ''),
    expiresAt: Number(body.expiresAt) || Date.now() + 120_000,
  }
}

/** 等电脑上点「允许」：允许后保存配对，拒绝或过期时抛出原因 */
export const waitForApproval = async (start: PairStart, signal: AbortSignal): Promise<Pairing> => {
  for (;;) {
    if (signal.aborted) {
      throw new DOMException('aborted', 'AbortError')
    }
    const { status, body } = await call(start.relay, `pair?h=${encodeURIComponent(start.handle)}`)
    if (status !== 200) {
      throw new RemoteFailure('expired')
    }
    if (body.status === 'approved' && typeof body.token === 'string') {
      const pairing: Pairing = {
        relay: start.relay,
        pcName: String(body.pcName ?? start.pcName),
        deviceId: String(body.deviceId ?? ''),
        token: body.token,
        pairedAt: Date.now(),
      }
      savePairing(pairing)
      useRemote.setState({ removed: false })
      void refreshRemote()
      return pairing
    }
    if (body.status === 'denied') {
      throw new RemoteFailure('denied')
    }
    if (body.status === 'expired') {
      throw new RemoteFailure('expired')
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
}

// ---------- 配对之后 ----------

const paired = () => {
  const pairing = useRemote.getState().pairing
  if (!pairing) {
    throw new RemoteFailure('unpaired')
  }
  return pairing
}

/** 中转说这台手机没配对（被电脑移除了）：清掉本地记录 */
const forgetIfRemoved = (status: number) => {
  if (status === 401) {
    savePairing(null)
    useRemote.setState({ removed: true })
    throw new RemoteFailure('unpaired')
  }
}

export const refreshRemote = async (): Promise<RemotePcStatus | null> => {
  const pairing = useRemote.getState().pairing
  if (!pairing) {
    return null
  }
  useRemote.setState({ loading: true })
  try {
    const { status, body } = await call(pairing.relay, 'status', { token: pairing.token })
    forgetIfRemoved(status)
    if (status !== 200) {
      throw new RemoteFailure('network')
    }
    const next: RemotePcStatus = {
      pcName: String(body.pcName ?? pairing.pcName),
      online: body.online === true,
      lastSeen: typeof body.lastSeen === 'number' ? body.lastSeen : undefined,
      dsh: (body.dsh as RemoteDshInfo | undefined) ?? undefined,
    }
    useRemote.setState({ status: next, error: null })
    return next
  } catch (error) {
    useRemote.setState({ error: error instanceof RemoteFailure ? error.code : 'network' })
    return null
  } finally {
    useRemote.setState({ loading: false })
  }
}

/** 从手机启动 / 停止电脑上的 DSH */
export const remoteDsh = async (op: 'start' | 'stop') => {
  const pairing = paired()
  const { status, body } = await call(pairing.relay, `dsh/${op}`, {
    method: 'POST',
    token: pairing.token,
  })
  forgetIfRemoved(status)
  if (status !== 200) {
    throw new RemoteFailure(errorOf(body, 'network'))
  }
  await refreshRemote()
}

/** 打开工作台用的地址：每次换一张一次性的进入票据 */
export const workbenchUrl = async () => {
  const pairing = paired()
  const { status, body } = await call(pairing.relay, 'ticket', {
    method: 'POST',
    token: pairing.token,
  })
  forgetIfRemoved(status)
  if (status !== 200 || typeof body.ticket !== 'string') {
    throw new RemoteFailure('network')
  }
  return `${pairing.relay}/_dfy/enter?t=${encodeURIComponent(body.ticket)}`
}

/** 取消配对：中转上删掉这台手机（连不上也在本地删掉） */
export const unpair = async () => {
  const pairing = useRemote.getState().pairing
  if (pairing) {
    await call(pairing.relay, 'unpair', { method: 'POST', token: pairing.token }).catch(
      () => undefined
    )
  }
  savePairing(null)
}

export const dismissRemoved = () => useRemote.setState({ removed: false })
