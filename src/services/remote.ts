/**
 * 手机端远程操控：和自己电脑上的大肥鱼配对，查看电脑和 DSH 的状态，打开电脑上的 DSH 工作台。
 * 一台手机可以和几台电脑配对，同一时间操控其中一台（「当前电脑」），随时切换。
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

/** 已配对的电脑列表 */
const PAIRINGS_KEY = 'dafeiyu:remote-pairings'
/** 当前操控的电脑（pairingKey） */
const CURRENT_KEY = 'dafeiyu:remote-current'
/** 1.8.0 及以前只存一台电脑：读到时搬进列表 */
const LEGACY_PAIRING_KEY = 'dafeiyu:remote-pairing'
const RELAY_KEY = 'dafeiyu:remote-relay'

const isPairing = (value: unknown): value is Pairing =>
  Boolean(value) &&
  typeof (value as Pairing).token === 'string' &&
  typeof (value as Pairing).relay === 'string'

/**
 * 一台电脑的标识：中转地址 + 设备令牌里的电脑编号（令牌格式 dev.电脑编号.设备编号.密钥）。
 * 同一台电脑重新配对时用它认出来，替换旧记录而不是多出一条。
 */
export const pairingKey = (pairing: Pairing) => {
  const parts = pairing.token.split('.')
  return `${pairing.relay}#${parts.length >= 4 ? parts[1] : pairing.token}`
}

const loadPairings = (): { pairings: Pairing[]; current: string | null } => {
  let pairings: Pairing[] = []
  let current: string | null = null
  try {
    const list = JSON.parse(localStorage.getItem(PAIRINGS_KEY) ?? '[]') as unknown
    pairings = Array.isArray(list) ? list.filter(isPairing) : []
    current = localStorage.getItem(CURRENT_KEY)
  } catch {
    pairings = []
  }
  try {
    const legacy = JSON.parse(localStorage.getItem(LEGACY_PAIRING_KEY) ?? 'null') as unknown
    if (isPairing(legacy)) {
      const key = pairingKey(legacy)
      if (!pairings.some((item) => pairingKey(item) === key)) {
        pairings = [...pairings, legacy]
      }
      current ??= key
      localStorage.setItem(PAIRINGS_KEY, JSON.stringify(pairings))
      localStorage.setItem(CURRENT_KEY, current)
    }
    localStorage.removeItem(LEGACY_PAIRING_KEY)
  } catch {
    // 忽略
  }
  if (!pairings.some((item) => pairingKey(item) === current)) {
    current = pairings[0] ? pairingKey(pairings[0]) : null
  }
  return { pairings, current }
}

const currentOf = (pairings: Pairing[], current: string | null) =>
  pairings.find((item) => pairingKey(item) === current) ?? null

type RemoteState = {
  /** 已配对的电脑，按配对先后 */
  pairings: Pairing[]
  /** 当前操控的电脑 */
  pairing: Pairing | null
  status: RemotePcStatus | null
  /** 最近一次查询状态失败的原因 */
  error: RemoteError | null
  loading: boolean
  /** 被电脑移除后提示一次 */
  removed: boolean
}

const initial = loadPairings()

export const useRemote = create<RemoteState>(() => ({
  pairings: initial.pairings,
  pairing: currentOf(initial.pairings, initial.current),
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

/** 保存电脑列表和当前电脑；换了当前电脑时清掉上一台的状态 */
const savePairings = (pairings: Pairing[], current: string | null) => {
  const pairing = currentOf(pairings, current) ?? pairings[0] ?? null
  try {
    localStorage.setItem(PAIRINGS_KEY, JSON.stringify(pairings))
    if (pairing) {
      localStorage.setItem(CURRENT_KEY, pairingKey(pairing))
      localStorage.setItem(RELAY_KEY, pairing.relay)
    } else {
      localStorage.removeItem(CURRENT_KEY)
    }
  } catch {
    // 忽略
  }
  const before = useRemote.getState().pairing
  const changed = !before || !pairing || pairingKey(before) !== pairingKey(pairing)
  useRemote.setState(
    changed ? { pairings, pairing, status: null, error: null } : { pairings, pairing }
  )
}

/** 新配对的电脑加进列表并切过去；同一台电脑重新配对时替换旧记录 */
const addPairing = (pairing: Pairing) => {
  const key = pairingKey(pairing)
  const old = useRemote.getState().pairings.find((item) => pairingKey(item) === key)
  if (old && old.token !== pairing.token) {
    // 旧令牌在电脑上留着也没用了，顺手删掉（连不上就算了，30 天后电脑会自动移除）
    void call(old.relay, 'unpair', { method: 'POST', token: old.token }).catch(() => undefined)
  }
  const rest = useRemote.getState().pairings.filter((item) => pairingKey(item) !== key)
  savePairings([...rest, pairing], key)
}

/** 切换当前操控的电脑 */
export const selectPairing = (key: string) => {
  const { pairings } = useRemote.getState()
  if (pairings.some((item) => pairingKey(item) === key)) {
    useRemote.setState({ removed: false })
    savePairings(pairings, key)
    void refreshRemote()
  }
}

/** 从列表里删掉一台电脑；删的是当前电脑时切到剩下的第一台 */
const dropPairing = (key: string) => {
  const { pairings, pairing } = useRemote.getState()
  const rest = pairings.filter((item) => pairingKey(item) !== key)
  const current = pairing && pairingKey(pairing) !== key ? pairingKey(pairing) : null
  savePairings(rest, current)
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
      addPairing(pairing)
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

/** 中转说这台手机没配对（被这台电脑移除了）：从列表里删掉这台电脑 */
const forgetIfRemoved = (status: number, pairing: Pairing) => {
  if (status === 401) {
    dropPairing(pairingKey(pairing))
    useRemote.setState({ removed: true })
    throw new RemoteFailure('unpaired')
  }
}

/** 查询期间换了当前电脑：丢掉上一台的结果 */
const stillCurrent = (pairing: Pairing) => useRemote.getState().pairing?.token === pairing.token

export const refreshRemote = async (): Promise<RemotePcStatus | null> => {
  const pairing = useRemote.getState().pairing
  if (!pairing) {
    return null
  }
  useRemote.setState({ loading: true })
  try {
    const { status, body } = await call(pairing.relay, 'status', { token: pairing.token })
    if (!stillCurrent(pairing)) {
      return null
    }
    forgetIfRemoved(status, pairing)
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
    if (stillCurrent(pairing)) {
      useRemote.setState({ error: error instanceof RemoteFailure ? error.code : 'network' })
    } else if (useRemote.getState().pairing) {
      // 这台电脑把手机移除了：接着查剩下的当前电脑
      window.setTimeout(() => void refreshRemote(), 0)
    }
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
  forgetIfRemoved(status, pairing)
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
  forgetIfRemoved(status, pairing)
  if (status !== 200 || typeof body.ticket !== 'string') {
    throw new RemoteFailure('network')
  }
  return `${pairing.relay}/_dfy/enter?t=${encodeURIComponent(body.ticket)}`
}

/** 取消和一台电脑的配对（默认当前电脑）：中转上删掉这台手机，连不上也在本地删掉 */
export const unpair = async (key?: string) => {
  const { pairings, pairing: current } = useRemote.getState()
  const pairing = key ? pairings.find((item) => pairingKey(item) === key) : current
  if (!pairing) {
    return
  }
  await call(pairing.relay, 'unpair', { method: 'POST', token: pairing.token }).catch(
    () => undefined
  )
  dropPairing(pairingKey(pairing))
  if (useRemote.getState().pairing) {
    void refreshRemote()
  }
}

export const dismissRemoved = () => useRemote.setState({ removed: false })
