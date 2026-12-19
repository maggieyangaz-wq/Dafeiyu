import assert from 'node:assert/strict'
import { test } from 'node:test'
// 这几个模块不依赖其他文件，Node 可以直接去掉类型后运行
import { enQuota, zhQuota } from '../../src/i18n/quota.ts'
import {
  detectQuotaTarget,
  fetchQuota,
  needsNativeRequest,
  parseQuota,
  QUOTA_CHOICES,
  quotaRequest,
} from '../../src/services/quota/providers.ts'
import { quotaEntries } from '../../src/services/quota/entries.ts'
import {
  CORS_BLOCKED,
  describeQuotaEntry,
  formatQuotaDetail,
  formatQuotaShort,
  isQuotaLow,
  quotaChoiceLabel,
  quotaFailureMessage,
  quotaProviderLabel,
} from '../../src/services/quota/format.ts'

const translator = (messages) => (key, params) =>
  messages[key].replace(/\{(\w+)\}/g, (placeholder, name) =>
    params?.[name] !== undefined ? String(params[name]) : placeholder
  )
const t = translator(zhQuota)
const tEn = translator(enQuota)

const moonshotCn = { provider: 'moonshot', region: 'cn' }

test('请求：各家的地址和 Authorization 写法', () => {
  assert.deepEqual(quotaRequest(moonshotCn, 'sk-1'), {
    url: 'https://api.moonshot.cn/v1/users/me/balance',
    headers: { Authorization: 'Bearer sk-1', Accept: 'application/json' },
  })
  assert.equal(
    quotaRequest({ provider: 'moonshot', region: 'intl' }, 'k').url,
    'https://api.moonshot.ai/v1/users/me/balance'
  )
  assert.equal(
    quotaRequest({ provider: 'siliconflow', region: 'cn' }, 'k').url,
    'https://api.siliconflow.cn/v1/user/info'
  )
  assert.equal(
    quotaRequest({ provider: 'stepfun', region: 'cn' }, 'k').url,
    'https://api.stepfun.com/v1/accounts'
  )
  assert.equal(
    quotaRequest({ provider: 'openrouter', region: 'intl' }, 'k').url,
    'https://openrouter.ai/api/v1/key'
  )
  assert.equal(
    quotaRequest({ provider: 'kimi-code', region: 'cn' }, 'k').url,
    'https://api.kimi.com/coding/v1/usages'
  )
  assert.equal(
    quotaRequest({ provider: 'minimax', region: 'cn' }, 'k').url,
    'https://api.minimaxi.com/backend/account/token_plan/remains_percent'
  )
  // 智谱官方插件：Key 直接放在 Authorization 里，不带 Bearer
  const zhipu = quotaRequest({ provider: 'zhipu', region: 'cn' }, 'abc.def')
  assert.equal(zhipu.url, 'https://open.bigmodel.cn/api/monitor/usage/quota/limit')
  assert.equal(zhipu.headers.Authorization, 'abc.def')
  assert.equal(
    quotaRequest({ provider: 'zhipu', region: 'intl' }, 'k').url,
    'https://api.z.ai/api/monitor/usage/quota/limit'
  )
})

test('Kimi 开放平台：可用余额、现金、代金券；国内站人民币、国际站美元', () => {
  const body = {
    code: 0,
    data: { available_balance: 49.58894, voucher_balance: 46.58893, cash_balance: 3.00001 },
    status: true,
  }
  const outcome = parseQuota(moonshotCn, 200, body)
  assert.equal(outcome.ok, true)
  assert.equal(formatQuotaShort(outcome.result, t), '¥49.59')
  assert.equal(formatQuotaDetail(outcome.result, t, 'zh-CN'), '¥49.59（现金 ¥3.00，代金券 ¥46.59）')
  const intl = parseQuota({ provider: 'moonshot', region: 'intl' }, 200, body)
  assert.equal(formatQuotaShort(intl.result, t), '$49.59')
  assert.equal(formatQuotaDetail(intl.result, tEn, 'en-US'), '$49.59 (cash $3.00, vouchers $46.59)')
  assert.deepEqual(
    parseQuota(moonshotCn, 401, { error: { message: 'Incorrect API key provided' } }),
    {
      ok: false,
      reason: 'invalid-key',
      detail: 'Incorrect API key provided',
    }
  )
  // 欠费：现金为负，可用余额为 0
  const owing = parseQuota(moonshotCn, 200, {
    code: 0,
    data: { available_balance: 0, voucher_balance: 0, cash_balance: -1.2 },
  })
  assert.equal(formatQuotaDetail(owing.result, t, 'zh-CN'), '¥0.00（现金 -¥1.20，代金券 ¥0.00）')
  assert.equal(isQuotaLow(owing.result), true)
})

test('硅基流动：金额是字符串，显示总余额；国际站接口已停用', () => {
  const body = {
    code: 20000,
    message: 'OK',
    status: true,
    data: { balance: '0.88', chargeBalance: '88.00', totalBalance: '88.88', status: 'normal' },
  }
  const outcome = parseQuota({ provider: 'siliconflow', region: 'cn' }, 200, body)
  assert.equal(formatQuotaShort(outcome.result, t), '¥88.88')
  assert.equal(formatQuotaDetail(outcome.result, t, 'zh-CN'), '¥88.88（充值 ¥88.00，赠送 ¥0.88）')
  assert.equal(
    parseQuota({ provider: 'siliconflow', region: 'intl' }, 200, {
      code: 20092,
      message: 'This endpoint is deprecated and is no longer available.',
      data: null,
    }).reason,
    'unsupported'
  )
  assert.equal(
    parseQuota({ provider: 'siliconflow', region: 'cn' }, 401, {
      code: 30014,
      message: 'Token is invalid.',
    }).reason,
    'invalid-key'
  )
})

test('阶跃星辰：只显示当前可用余额', () => {
  const outcome = parseQuota({ provider: 'stepfun', region: 'cn' }, 200, {
    object: 'account',
    type: 'prepaid',
    balance: 12.3,
    total_cash_balance: 50,
    total_voucher_balance: 26,
  })
  assert.equal(formatQuotaShort(outcome.result, t), '¥12.30')
  assert.equal(formatQuotaDetail(outcome.result, t, 'zh-CN'), '¥12.30')
})

test('OpenRouter：Key 限额剩余；没设限额时显示已用', () => {
  const target = { provider: 'openrouter', region: 'intl' }
  const limited = parseQuota(target, 200, {
    data: { label: 'x', limit: 10, limit_remaining: 6.8, usage: 3.2 },
  })
  assert.equal(formatQuotaShort(limited.result, t), '剩 $6.80')
  assert.equal(
    formatQuotaDetail(limited.result, t, 'zh-CN'),
    '这把 Key 已用 $3.20，限额 $10.00，还剩 $6.80'
  )
  const open = parseQuota(target, 200, {
    data: { limit: null, limit_remaining: null, usage: 420.006262049 },
  })
  assert.equal(formatQuotaShort(open.result, t), '已用 $420.01')
  assert.equal(formatQuotaShort(open.result, tEn), '$420.01 used')
  assert.equal(isQuotaLow(open.result), false)
})

test('智谱 GLM Coding Plan：5 小时和每周窗口，percentage 是已用百分比，MCP 次数不显示', () => {
  const now = Date.UTC(2026, 11, 19, 8, 0)
  const body = {
    code: 200,
    msg: '操作成功',
    success: true,
    data: {
      limits: [
        {
          type: 'TIME_LIMIT',
          unit: 5,
          number: 1,
          usage: 1000,
          currentValue: 0,
          remaining: 1000,
          percentage: 0,
          nextResetTime: now + 10 * 86400000,
        },
        {
          type: 'TOKENS_LIMIT',
          unit: 6,
          number: 1,
          percentage: 20,
          nextResetTime: now + 3 * 86400000,
        },
        {
          type: 'TOKENS_LIMIT',
          unit: 3,
          number: 5,
          percentage: 38,
          nextResetTime: now + 2 * 3600000,
        },
      ],
      level: 'pro',
    },
  }
  const outcome = parseQuota({ provider: 'zhipu', region: 'cn' }, 200, body)
  assert.equal(outcome.ok, true)
  assert.deepEqual(
    outcome.result.windows.map((window) => [window.unit, window.count, window.remainingPercent]),
    [
      ['hour', 5, 62],
      ['week', 1, 80],
    ]
  )
  assert.equal(formatQuotaShort(outcome.result, t), '5 小时 62% · 本周 80%')
  assert.equal(formatQuotaShort(outcome.result, tEn), '5h 62% · Week 80%')
  assert.match(
    formatQuotaDetail(outcome.result, t, 'zh-CN', now),
    /^套餐 pro，5 小时剩 62%（\d\d:\d\d 重置）；本周剩 80%（.+ 重置）$/
  )
  // 出错时 HTTP 也是 200
  assert.equal(
    parseQuota({ provider: 'zhipu', region: 'cn' }, 200, {
      code: 1001,
      msg: 'Header中未收到Authorization参数',
      success: false,
    }).reason,
    'invalid-key'
  )
  assert.equal(
    parseQuota({ provider: 'zhipu', region: 'cn' }, 200, {
      code: 401,
      msg: 'token expired or incorrect',
      success: false,
    }).reason,
    'invalid-key'
  )
  assert.equal(
    parseQuota({ provider: 'zhipu', region: 'cn' }, 200, {
      code: 500,
      msg: '当前用户不存在coding plan',
    }).reason,
    'no-plan'
  )
})

test('Kimi Code：滚动窗口和总额度，数字是字符串', () => {
  const outcome = parseQuota({ provider: 'kimi-code', region: 'cn' }, 200, {
    usage: { limit: '2048', used: '214', remaining: '1834', resetTime: '2026-12-22T08:00:00Z' },
    limits: [
      {
        window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
        detail: { limit: '200', used: '139', remaining: '61', resetTime: '2026-12-19T10:00:00Z' },
      },
    ],
  })
  assert.equal(outcome.ok, true)
  assert.equal(formatQuotaShort(outcome.result, t), '5 小时 31% · 总额度 90%')
  assert.equal(outcome.result.windows[0].resetAt, Date.parse('2026-12-19T10:00:00Z'))
  assert.equal(
    parseQuota({ provider: 'kimi-code', region: 'cn' }, 401, {
      error: { message: 'Invalid Authentication' },
    }).reason,
    'invalid-key'
  )
  assert.equal(
    parseQuota({ provider: 'kimi-code', region: 'cn' }, 200, { something: 'else' }).reason,
    'error'
  )
})

test('MiniMax：已用百分比是字符串，status 3 表示不限量；按量付费的 Key 查不了', () => {
  const outcome = parseQuota({ provider: 'minimax', region: 'cn' }, 200, {
    model_remains: [
      {
        model_name: 'general',
        current_interval_used_percent: '8',
        current_interval_total_percent: '100',
        current_interval_status: 1,
        end_time: 1766200000000,
        current_weekly_used_percent: '19',
        current_weekly_status: 1,
        weekly_end_time: 1766600000000,
      },
    ],
    base_resp: { status_code: 0, status_msg: 'success' },
  })
  assert.equal(formatQuotaShort(outcome.result, t), '5 小时 92% · 本周 81%')
  const unlimitedWeek = parseQuota({ provider: 'minimax', region: 'intl' }, 200, {
    model_remains: [
      {
        model_name: 'general',
        current_interval_used_percent: '95',
        current_interval_status: 1,
        current_weekly_used_percent: '0',
        current_weekly_status: 3,
      },
    ],
    base_resp: { status_code: 0 },
  })
  assert.equal(formatQuotaShort(unlimitedWeek.result, t), '5 小时 5%')
  assert.equal(isQuotaLow(unlimitedWeek.result), true)
  assert.equal(
    parseQuota({ provider: 'minimax', region: 'cn' }, 200, {
      base_resp: { status_code: 1016, status_msg: 'invalid api key' },
    }).reason,
    'invalid-key'
  )
  assert.equal(
    parseQuota({ provider: 'minimax', region: 'cn' }, 200, {
      base_resp: { status_code: 1003, status_msg: 'not allowed' },
    }).reason,
    'no-plan'
  )
})

test('认出 DSH 里的提供方：自带目录的路由名，或接口地址的域名', () => {
  assert.deepEqual(detectQuotaTarget('moonshotai-cn'), moonshotCn)
  assert.deepEqual(detectQuotaTarget('moonshotai'), { provider: 'moonshot', region: 'intl' })
  assert.deepEqual(detectQuotaTarget('kimi-coding'), { provider: 'kimi-code', region: 'cn' })
  assert.deepEqual(detectQuotaTarget('zai-coding-cn'), { provider: 'zhipu', region: 'cn' })
  assert.deepEqual(detectQuotaTarget('zai'), { provider: 'zhipu', region: 'intl' })
  assert.deepEqual(detectQuotaTarget('minimax-cn'), { provider: 'minimax', region: 'cn' })
  assert.deepEqual(detectQuotaTarget('openrouter'), { provider: 'openrouter', region: 'intl' })
  // 自定义提供方：看接口地址
  assert.deepEqual(detectQuotaTarget('my-sf', 'https://api.siliconflow.cn/v1'), {
    provider: 'siliconflow',
    region: 'cn',
  })
  assert.deepEqual(detectQuotaTarget('step', 'https://api.stepfun.com/v1/'), {
    provider: 'stepfun',
    region: 'cn',
  })
  assert.deepEqual(detectQuotaTarget('glm', 'https://open.bigmodel.cn/api/anthropic'), {
    provider: 'zhipu',
    region: 'cn',
  })
  assert.deepEqual(detectQuotaTarget('kimi', 'https://api.moonshot.cn/anthropic'), moonshotCn)
  // 自带目录的路由改了地址：以地址为准
  assert.equal(detectQuotaTarget('openrouter', 'https://gateway.example/v1'), undefined)
  assert.equal(detectQuotaTarget('openai'), undefined)
  assert.equal(detectQuotaTarget('deepseek'), undefined)
  assert.equal(detectQuotaTarget('custom', 'not a url'), undefined)
})

test('网页版不能直连的平台；设置里的选项都有名字', () => {
  assert.equal(needsNativeRequest({ provider: 'kimi-code', region: 'cn' }), true)
  assert.equal(needsNativeRequest({ provider: 'stepfun', region: 'intl' }), true)
  assert.equal(needsNativeRequest({ provider: 'stepfun', region: 'cn' }), false)
  assert.equal(needsNativeRequest(moonshotCn), false)
  for (const target of QUOTA_CHOICES) {
    assert.ok(quotaChoiceLabel(target, t) && !quotaChoiceLabel(target, t).startsWith('quota'))
    assert.ok(quotaChoiceLabel(target, tEn))
  }
  assert.equal(quotaProviderLabel({ provider: 'zhipu', region: 'intl' }, t), 'Z.ai GLM')
  assert.equal(
    quotaChoiceLabel({ provider: 'zhipu', region: 'cn' }, t),
    '智谱 GLM Coding Plan（国内站）'
  )
})

test('fetchQuota：发请求、超时、连不上', async () => {
  const seen = []
  const ok = await fetchQuota(moonshotCn, 'sk-1', async (url, init) => {
    seen.push([url, init.headers.Authorization])
    return {
      status: 200,
      text: async () => JSON.stringify({ code: 0, data: { available_balance: 1 } }),
    }
  })
  assert.deepEqual(seen, [['https://api.moonshot.cn/v1/users/me/balance', 'Bearer sk-1']])
  assert.equal(ok.ok, true)
  const down = await fetchQuota(moonshotCn, 'sk-1', async () => {
    throw new TypeError('Failed to fetch')
  })
  assert.deepEqual(down, { ok: false, reason: 'network', detail: 'Failed to fetch' })
  assert.equal(quotaFailureMessage(down, t), '连不上这个平台，请检查网络')
  const slow = await fetchQuota(
    moonshotCn,
    'sk-1',
    (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal.addEventListener('abort', () => reject(new Error('aborted')))
      ),
    50
  )
  assert.equal(slow.reason, 'network')
  const html = await fetchQuota(moonshotCn, 'sk-1', async () => ({
    status: 502,
    text: async () => '<html>Bad gateway</html>',
  }))
  assert.deepEqual(html, { ok: false, reason: 'error', detail: 'HTTP 502' })
})

test('额度列表：DSH 里的在前，手动添加的在后；侧边栏不显示查不了的', () => {
  const entries = quotaEntries(
    [
      { route: 'glm', displayName: '智谱 GLM', provider: 'zhipu', region: 'cn' },
      { route: 'minimax', provider: 'minimax', region: 'cn' },
    ],
    [{ id: 'a1', provider: 'kimi-code', region: 'cn', key: 'sk-kimi' }]
  )
  assert.deepEqual(
    entries.map((entry) => [entry.id, entry.source]),
    [
      ['dsh:glm', 'dsh'],
      ['dsh:minimax', 'dsh'],
      ['manual:a1', 'manual'],
    ]
  )
  // 列表里不带 Key
  assert.equal(JSON.stringify(entries).includes('sk-kimi'), false)

  const [glm, minimax, kimi] = entries
  const done = (outcome) => ({ status: 'done', outcome, updatedAt: 1 })
  // 还没查到
  const pending = describeQuotaEntry(glm, undefined, t, 'zh-CN')
  assert.equal(pending.value, '…')
  assert.equal(pending.hidden, false)
  assert.equal(pending.source, '来自 DSH 里的「智谱 GLM」')

  const plan = describeQuotaEntry(
    glm,
    done({
      ok: true,
      result: { type: 'plan', windows: [{ unit: 'hour', count: 5, remainingPercent: 62 }] },
    }),
    t,
    'zh-CN'
  )
  assert.equal(plan.label, '智谱 GLM')
  assert.equal(plan.value, '5 小时 62%')
  assert.equal(plan.warn, false)

  // DSH 里按量付费的 MiniMax Key 查不了套餐额度：侧边栏不显示，设置里写明原因
  const noPlan = describeQuotaEntry(minimax, done({ ok: false, reason: 'no-plan' }), t, 'zh-CN')
  assert.equal(noPlan.hidden, true)
  assert.equal(noPlan.warn, false)
  assert.match(noPlan.detail, /按量付费/)
  // 手动添加的查不了照样显示，标红
  const manualNoPlan = describeQuotaEntry(
    kimi,
    done({ ok: false, reason: 'invalid-key' }),
    t,
    'zh-CN'
  )
  assert.equal(manualNoPlan.hidden, false)
  assert.equal(manualNoPlan.warn, true)
  assert.equal(manualNoPlan.value, 'Key 无效')
  assert.equal(manualNoPlan.source, '手动添加')
  // 网页版查不了的平台：不显示，说明去电脑版或安卓版看
  const blocked = describeQuotaEntry(
    kimi,
    done({ ok: false, reason: 'unsupported', detail: CORS_BLOCKED }),
    t,
    'zh-CN'
  )
  assert.equal(blocked.hidden, true)
  assert.equal(blocked.warn, false)
  assert.match(blocked.detail, /电脑版或安卓版/)
  // 刷新中：保留上一次的结果，变淡
  const empty = done({ ok: true, result: { type: 'balance', currency: 'CNY', available: 0 } })
  const loading = describeQuotaEntry(glm, { ...empty, status: 'loading' }, tEn, 'en-US')
  assert.equal(loading.loading, true)
  assert.equal(loading.value, '¥0.00')
  assert.equal(loading.warn, true)
})
