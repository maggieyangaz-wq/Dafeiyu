// 其他平台额度（电脑端）测试（纯 Node.js，Linux/Windows/Mac 均可运行）：从 DSH 的设置里认出已加的第三方模型
// （DSH 自带的提供方、自定义接口地址、provider 条目），按 DSH 的顺序找到 Key（.credentials.yaml、登录记录、
// 启动环境、.env），同一把 Key 只列一次；查额度时用当时的 Key，结果里没有 Key（交给页面和手机）；
// 主进程的定时查询：同一时间只查一次、查完通知。
// 先运行 node scripts/build.mjs 生成 test-dist/*.cjs。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const {
  DshQuotaMonitor,
  parseDotenv,
  queryDshQuotas,
  readDshQuotaRoutes,
} = require('../test-dist/dsh-quota.cjs')

const makeHome = ({ profilePatch, homePatch, credentials, dotenv }) => {
  const home = mkdtempSync(join(tmpdir(), 'dfy-dsh-quota-'))
  if (profilePatch !== undefined) {
    mkdirSync(join(home, 'profiles', 'web'), { recursive: true })
    writeFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), profilePatch)
  }
  if (homePatch !== undefined) {
    writeFileSync(join(home, 'cordis.patch.yml'), homePatch)
  }
  if (credentials !== undefined) {
    writeFileSync(join(home, '.credentials.yaml'), credentials)
  }
  if (dotenv !== undefined) {
    writeFileSync(join(home, '.env'), dotenv)
  }
  return home
}

// DSH「设置 → 模型」写的样子：自带的提供方只写 Key 的引用，自定义的写地址和模型
const PROFILE_PATCH = `# 用户自己的 patch 层
- id: workspace-controller
  config:
    documentsDirectory: /tmp/docs
- id: llm-pi-ai
  config:
    providers:
      moonshotai-cn:
        apiKeyEnv: MOONSHOT_API_KEY
      zai-coding-cn:
        apiKeyEnv: ZAI_CODING_CN_API_KEY
        displayName: 智谱 Coding
      kimi-coding: {}
      openai:
        apiKeyEnv: OPENAI_API_KEY
      sf:
        displayName: 硅基流动
        apiKeyEnv: SF_KEY
        api: openai-completions
        baseURL: https://api.siliconflow.cn/v1
        models:
          - id: deepseek-ai/DeepSeek-V3
      gateway:
        apiKeyEnv: GATEWAY_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        models:
          - id: x
      kimi-anthropic:
        apiKeyEnv: MOONSHOT_API_KEY
        api: anthropic-messages
        baseURL: https://api.moonshot.cn/anthropic
        models:
          - id: kimi-k2
`

const CREDENTIALS = `version: 1

refs:
  MOONSHOT_API_KEY: sk-moon
  ZAI_CODING_CN_API_KEY: zai.key
  SF_KEY: sk-sf
  OPENAI_API_KEY: sk-openai
  GATEWAY_KEY: sk-gw

records:
  llm-pi-ai/kimi-coding:
    kind: api-key
    key: sk-kimi-code
  llm-pi-ai/openai-codex:
    kind: grant
    payload:
      type: oauth
      access: token
`

test('认出 DSH 里能查额度的提供方，按 DSH 的顺序找到 Key，同一家同一把 Key 只列一次', async () => {
  const home = makeHome({ profilePatch: PROFILE_PATCH, credentials: CREDENTIALS })
  try {
    const routes = await readDshQuotaRoutes(home, {})
    assert.deepEqual(
      routes.map((route) => [route.route, route.target.provider, route.target.region, route.key]),
      [
        ['moonshotai-cn', 'moonshot', 'cn', 'sk-moon'],
        ['zai-coding-cn', 'zhipu', 'cn', 'zai.key'],
        // 登录记录里的 Key
        ['kimi-coding', 'kimi-code', 'cn', 'sk-kimi-code'],
        ['sf', 'siliconflow', 'cn', 'sk-sf'],
        // openai、自定义网关查不了额度；kimi-anthropic 和 moonshotai-cn 是同一家同一把 Key，只列一次
      ]
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('没写 apiKeyEnv 的自带提供方：按目录里的环境变量名在存储、启动环境、.env 里找；写了 apiKeyEnv 就只认它', async () => {
  const home = makeHome({
    profilePatch: `- id: llm-pi-ai
  config:
    providers:
      openrouter: {}
      minimax-cn:
      moonshotai:
        apiKeyEnv: MY_MOON
      zai: {}
`,
    credentials: 'version: 1\nrefs:\n  OPENROUTER_API_KEY: sk-or-stored\n',
    dotenv: '# 注释\nexport MINIMAX_CN_API_KEY="sk-mm"\nZAI_API_KEY=zai-from-dotenv # 行尾注释\n',
  })
  try {
    const routes = await readDshQuotaRoutes(home, {
      OPENROUTER_API_KEY: 'sk-or-env',
      ZAI_API_KEY: 'zai-env',
    })
    assert.deepEqual(
      routes.map((route) => [route.route, route.key]),
      [
        // 存储的 Key 优先于启动环境
        ['openrouter', 'sk-or-stored'],
        ['minimax-cn', 'sk-mm'],
        // 启动环境优先于 .env
        ['zai', 'zai-env'],
        // moonshotai 写了 MY_MOON 但没有值：不再按目录的 MOONSHOT_API_KEY 找（DSH 也会报缺少凭据）
      ]
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('后面的层：$DSH_HOME/cordis.patch.yml 的 providers 整个替换 profile 里的；provider 条目追加', async () => {
  const home = makeHome({
    profilePatch: PROFILE_PATCH,
    homePatch: `- id: llm-pi-ai
  config:
    providers:
      stepfun:
        apiKeyEnv: STEP_KEY
        api: openai-completions
        baseURL: https://api.stepfun.com/v1
        models:
          - id: step-2
- insert:
    - id: llm-pi-ai-team
      name: '@deepseek-ai/dsh-llm-pi-ai/provider'
      config:
        provider: team-glm
        displayName: Team GLM
        apiKeyEnv: TEAM_GLM
        api: anthropic-messages
        baseURL: https://open.bigmodel.cn/api/anthropic
        models:
          - id: glm-4.6
`,
    credentials: CREDENTIALS,
  })
  try {
    const routes = await readDshQuotaRoutes(home, { STEP_KEY: 'sk-step', TEAM_GLM: 'team.key' })
    assert.deepEqual(
      routes.map((route) => [route.route, route.target.provider, route.key]),
      [
        ['stepfun', 'stepfun', 'sk-step'],
        ['team-glm', 'zhipu', 'team.key'],
      ]
    )
    assert.equal(routes[1].displayName, 'Team GLM')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('没有 DSH 设置、文件坏了：当作没有，不报错', async () => {
  const empty = makeHome({})
  const broken = makeHome({
    profilePatch: '- id: llm-pi-ai\n  config: [unclosed',
    credentials: '::: not yaml',
  })
  try {
    assert.deepEqual(await readDshQuotaRoutes(empty, {}), [])
    assert.deepEqual(await readDshQuotaRoutes(broken, {}), [])
  } finally {
    rmSync(empty, { recursive: true, force: true })
    rmSync(broken, { recursive: true, force: true })
  }
})

const balanceFetch = (calls) => async (url, init) => {
  calls.push([url, init.headers.Authorization])
  return {
    status: 200,
    text: async () => JSON.stringify({ code: 0, data: { available_balance: 12.5 } }),
  }
}

test('查额度：每次重新读 DSH 的 Key，只发往认出的平台；结果里没有 Key', async () => {
  const home = makeHome({
    profilePatch: `- id: llm-pi-ai
  config:
    providers:
      moonshotai-cn:
        apiKeyEnv: MOONSHOT_API_KEY
        displayName: Kimi
      gateway:
        apiKeyEnv: GATEWAY_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        models:
          - id: x
`,
    credentials: CREDENTIALS,
  })
  try {
    const calls = []
    const items = await queryDshQuotas(home, balanceFetch(calls), {})
    assert.deepEqual(items, [
      {
        route: 'moonshotai-cn',
        displayName: 'Kimi',
        provider: 'moonshot',
        region: 'cn',
        outcome: {
          ok: true,
          result: { type: 'balance', currency: 'CNY', available: 12.5, parts: [] },
        },
      },
    ])
    assert.ok(!JSON.stringify(items).includes('sk-'))
    // DSH 里换了 Key：下一次查询就用新的
    writeFileSync(join(home, '.credentials.yaml'), CREDENTIALS.replace('sk-moon', 'sk-moon-2'))
    await queryDshQuotas(home, balanceFetch(calls), {})
    // 自定义网关查不了额度：不发请求
    assert.deepEqual(calls, [
      ['https://api.moonshot.cn/v1/users/me/balance', 'Bearer sk-moon'],
      ['https://api.moonshot.cn/v1/users/me/balance', 'Bearer sk-moon-2'],
    ])
    // DSH 里全删了：空列表
    rmSync(join(home, 'profiles'), { recursive: true, force: true })
    assert.deepEqual(await queryDshQuotas(home, balanceFetch(calls), {}), [])
    assert.equal(calls.length, 2)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('主进程的定时查询：同一时间只查一次，查完通知；定时器不挡着退出', async () => {
  const home = makeHome({ profilePatch: PROFILE_PATCH, credentials: CREDENTIALS })
  try {
    const calls = []
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const slowFetch = async (url, init) => {
      await gate
      return balanceFetch(calls)(url, init)
    }
    const changes = []
    const monitor = new DshQuotaMonitor({
      home: () => home,
      fetch: slowFetch,
      env: {},
      now: () => 1766200000000,
      changed: (snapshot) => changes.push(snapshot),
    })
    assert.equal(monitor.snapshot(), null)
    const first = monitor.refresh()
    const second = monitor.refresh()
    assert.equal(first, second, '查询中再要：等同一次的结果')
    release()
    const snapshot = await first
    assert.equal(snapshot.updatedAt, 1766200000000)
    assert.deepEqual(
      snapshot.items.map((item) => item.route),
      ['moonshotai-cn', 'zai-coding-cn', 'kimi-coding', 'sf']
    )
    assert.ok(!JSON.stringify(snapshot).includes('sk-'), '结果里没有 Key')
    assert.deepEqual(changes, [snapshot])
    assert.equal(monitor.snapshot(), snapshot)
    // 每家查一次（kimi-anthropic 和 moonshotai-cn 是同一把 Key，只查一次）
    assert.equal(calls.length, 4)
    // 查完再要：重新查
    await monitor.refresh()
    assert.equal(calls.length, 8)
    assert.equal(changes.length, 2)

    // start：马上查一次，之后按间隔查
    const timed = new DshQuotaMonitor({
      home: () => home,
      fetch: balanceFetch(calls),
      env: {},
      intervalMs: 50,
      changed: (snapshot) => changes.push(snapshot),
    })
    timed.start()
    await new Promise((resolve) => setTimeout(resolve, 180))
    // 停止时可能正好有一次查询在进行（慢的 Windows 运行器上常见）：等它查完再数
    await timed.stop()
    const count = changes.length
    assert.ok(count >= 2 + 3, `expected at least 3 timed refreshes, got ${count - 2}`)
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(changes.length, count, 'stop 之后不再查')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('.env 的写法', () => {
  assert.deepEqual(parseDotenv('A=1\n# B=2\nexport C = "x y"\nD=\'q\'\nE=v # c\n bad line\nF='), {
    A: '1',
    C: 'x y',
    D: 'q',
    E: 'v',
    F: '',
  })
})
