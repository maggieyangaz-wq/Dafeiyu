/**
 * 大肥鱼远程操控中转（dafeiyu-remote）：
 *   - 电脑上的大肥鱼通过 /_dfy/connect 主动连进来并保持连接
 *   - 手机 App 通过 /_dfy/api/* 配对、查电脑状态、拿进入票据
 *   - 手机里嵌入的 DSH 工作台在 /_dfy/s/<会话>/ 下面，会话后面的路径原样转给电脑上的 DSH
 */
import { randomId, randomSecret, sameSecret, sha256 } from './crypto.js'
import type { Env } from './env.js'
import { notFoundPage, notSignedInPage, pairInBrowserPage } from './pages.js'
import { appOrigins, type ApiResult } from './pcRelay.js'
import {
  CONTROL_PREFIX,
  isPcId,
  normalizePairCode,
  parseToken,
  PROTOCOL_VERSION,
  sessionPath,
  splitSessionPath,
} from './protocol.js'

export { PairingIndex, PcRelay } from './pcRelay.js'

const stub = (env: Env, pcId: string) => env.PC.get(env.PC.idFromName(pcId))

const corsHeaders = (request: Request, env: Env): Record<string, string> => {
  const origin = request.headers.get('Origin')
  if (!origin || !appOrigins(env).includes(origin)) {
    return {}
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

const json = (request: Request, env: Env, result: ApiResult) =>
  new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(request, env),
    },
  })

const error = (status: number, code: string): ApiResult => ({
  status,
  body: { ok: false, error: code },
})

const bearer = (request: Request) =>
  request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? null

/** 设备令牌里带着电脑编号，按它找到那台电脑 */
const deviceStub = (request: Request, env: Env) => {
  const token = bearer(request)
  const parsed = parseToken(token, 'dev', 3)
  return parsed ? { token, pc: stub(env, parsed.pcId) } : null
}

const readJson = async (request: Request): Promise<Record<string, unknown>> => {
  try {
    const body = (await request.json()) as unknown
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '')

const api = async (request: Request, env: Env, path: string): Promise<ApiResult> => {
  const method = request.method
  if (path === 'register' && method === 'POST') {
    const body = await readJson(request)
    if (!env.REGISTER_KEY) {
      return error(503, 'registration-disabled')
    }
    if (!(await sameSecret(text(body.key, 200), env.REGISTER_KEY))) {
      return error(403, 'bad-key')
    }
    const pcId = randomId()
    const secret = randomSecret()
    const created = await stub(env, pcId).init(
      pcId,
      await sha256(secret),
      text(body.name, 60) || 'Windows'
    )
    if (!created) {
      return error(409, 'exists')
    }
    return { status: 200, body: { ok: true, pcId, pcSecret: `pc.${pcId}.${secret}` } }
  }
  if (path === 'pair' && method === 'POST') {
    const body = await readJson(request)
    const name = text(body.name, 40)
    const platform = text(body.platform, 20)
    if (isPcId(body.pcId) && typeof body.secret === 'string') {
      return stub(env, body.pcId).pairStart({ secret: text(body.secret, 100), name, platform })
    }
    const code = normalizePairCode(text(body.code, 20))
    if (!code) {
      return error(400, 'invalid')
    }
    const pcId = await env.PAIRING.get(env.PAIRING.idFromName('index')).find(code)
    if (!pcId) {
      return error(403, 'invalid')
    }
    return stub(env, pcId).pairStart({ code, name, platform })
  }
  if (path === 'pair' && method === 'GET') {
    const handle = new URL(request.url).searchParams.get('h')
    const parsed = parseToken(handle, 'pr', 3)
    return parsed ? stub(env, parsed.pcId).pairPoll(handle!) : error(404, 'not-found')
  }
  const device = deviceStub(request, env)
  if (!device) {
    return error(401, 'unpaired')
  }
  if (path === 'status' && method === 'GET') {
    return device.pc.status(device.token)
  }
  if (path === 'ticket' && method === 'POST') {
    return device.pc.ticket(device.token)
  }
  if (path === 'dsh/start' && method === 'POST') {
    return device.pc.command(device.token, 'start-dsh')
  }
  if (path === 'dsh/stop' && method === 'POST') {
    return device.pc.command(device.token, 'stop-dsh')
  }
  if (path === 'unpair' && method === 'POST') {
    return device.pc.unpair(device.token)
  }
  return error(404, 'not-found')
}

const control = async (request: Request, env: Env, url: URL): Promise<Response> => {
  const path = url.pathname.slice(CONTROL_PREFIX.length)
  if (path === 'health') {
    // 任何网页都能查：确认这是大肥鱼的中转，以及这个网页版 / App 在不在 APP_ORIGINS 里
    const origin = request.headers.get('Origin')
    return new Response(
      JSON.stringify({
        ok: true,
        protocol: PROTOCOL_VERSION,
        appAllowed: origin ? appOrigins(env).includes(origin) : null,
      }),
      {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        },
      }
    )
  }
  if (path === 'connect') {
    const parsed = parseToken(bearer(request), 'pc', 2)
    if (!parsed) {
      return new Response('unauthorized', { status: 401 })
    }
    const forwarded = new Request(request)
    forwarded.headers.set('x-dfy-op', 'connect')
    return stub(env, parsed.pcId).fetch(forwarded)
  }
  if (path === 'enter') {
    const ticket = url.searchParams.get('t')
    const parsed = parseToken(ticket, 'tk', 3)
    const session = parsed ? await stub(env, parsed.pcId).enter(ticket!) : null
    if (!session) {
      return notSignedInPage()
    }
    // 会话放在路径里（不用 Cookie）：iPhone 不允许嵌入的页面使用第三方 Cookie
    return new Response(null, {
      status: 302,
      headers: {
        Location: sessionPath(session),
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    })
  }
  if (path.startsWith('s/')) {
    return proxy(request, env, url)
  }
  if (path === 'pair' && request.method === 'GET') {
    return pairInBrowserPage()
  }
  if (path.startsWith('api/')) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) })
    }
    return json(request, env, await api(request, env, path.slice(4)))
  }
  return notFoundPage()
}

/** /_dfy/s/<会话>/… 是 DSH 工作台：按会话找到那台电脑，把会话后面的路径转给电脑上的 DSH */
const proxy = async (request: Request, env: Env, url: URL): Promise<Response> => {
  const split = splitSessionPath(url.pathname)
  const parsed = parseToken(split?.session, 'ss', 3)
  if (!split || !parsed) {
    return notSignedInPage()
  }
  if (split.path === null) {
    // 缺了结尾的斜杠：DSH 的相对地址要以会话路径为基准
    return Response.redirect(
      new URL(`${sessionPath(split.session)}${url.search}`, url).toString(),
      301
    )
  }
  const forwarded = new Request(request)
  forwarded.headers.set('x-dfy-op', 'proxy')
  forwarded.headers.set('x-dfy-session', split.session)
  forwarded.headers.set('x-dfy-path', `${split.path}${url.search}`)
  const response = await stub(env, parsed.pcId).fetch(forwarded)
  return response.status === 401 && !response.body ? notSignedInPage() : response
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    try {
      if (url.pathname.startsWith(CONTROL_PREFIX)) {
        return await control(request, env, url)
      }
      return notSignedInPage()
    } catch (failure) {
      console.error(failure)
      return new Response('relay error', { status: 500, headers: corsHeaders(request, env) })
    }
  },
} satisfies ExportedHandler<Env>
