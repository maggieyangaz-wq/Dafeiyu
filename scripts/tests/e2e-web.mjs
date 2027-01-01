// Web 端到端测试：用 Playwright 打开 dist/，模拟 DeepSeek 接口，验证对话界面、智能体工具循环、
// 智能体联网搜索与附件、备用看图模型、账户余额与版本信息、latest_reminder 格式、安卓附件三选一菜单。
//   node scripts/tests/e2e-web.mjs [--screenshots <dir>]
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { ROOT, readVersion } from '../lib/version.mjs'
import { checkSiderBottomAlign } from './lib/sider-align.mjs'

const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright')

const DIST = join(ROOT, 'dist')
const shotsArg = process.argv.indexOf('--screenshots')
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null
if (SHOTS) {
  mkdirSync(SHOTS, { recursive: true })
}
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
}

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  let file = normalize(join(DIST, decodeURIComponent(url.pathname)))
  if (!file.startsWith(DIST)) {
    res.writeHead(403).end()
    return
  }
  if (!existsSync(file) || statSync(file).isDirectory()) {
    file = join(DIST, 'index.html')
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' })
  res.end(readFileSync(file))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}/`

const sse = (events) =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')

const start = (id) => ({
  type: 'message_start',
  message: { id, model: 'deepseek-flash', usage: { input_tokens: 10, output_tokens: 0 } },
})
const toolUse = (index, id, name, input) => [
  { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } },
  {
    type: 'content_block_delta',
    index,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify(input).slice(0, 10) },
  },
  {
    type: 'content_block_delta',
    index,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify(input).slice(10) },
  },
  { type: 'content_block_stop', index },
]
const text = (index, value) => [
  { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index, delta: { type: 'text_delta', text: value } },
  { type: 'content_block_stop', index },
]
const thinking = (index, value) => [
  { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: value } },
  { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig-1' } },
  { type: 'content_block_stop', index },
]
const finish = (reason) => [
  { type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 5 } },
  { type: 'message_stop' },
]

const searchResult = (title, url, snippet, enc) => ({
  type: 'web_search_result',
  title,
  url,
  snippet,
  site_icon: null,
  site_name: 'Example',
  encrypted_content: enc,
  page_age: null,
})
/** 服务端联网搜索：调用块与结果块都在 content_block_start 中完整下发 */
const webSearch = (index, id, query) => [
  {
    type: 'content_block_start',
    index,
    content_block: {
      type: 'server_tool_use',
      id,
      name: 'deepseek_web_search',
      input: { action: 'search', query, queries: [query] },
      caller: { type: 'direct' },
      kind: 'search',
    },
  },
  { type: 'content_block_stop', index },
  {
    type: 'content_block_start',
    index: index + 1,
    content_block: {
      type: 'web_search_tool_result',
      tool_use_id: id,
      kind: 'search',
      content: [
        searchResult('大肥鱼官网', 'https://example.com/dafeiyu', '大肥鱼是一个跨平台 AI 助手', 'enc-1'),
        searchResult('DeepSeek 文档', 'https://example.com/deepseek', 'DeepSeek API 文档', 'enc-2'),
      ],
    },
  },
  { type: 'content_block_stop', index: index + 1 },
]
const citedText = (index, value, url, title) => [
  { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index, delta: { type: 'text_delta', text: value } },
  {
    type: 'content_block_delta',
    index,
    delta: {
      type: 'citations_delta',
      citation: { type: 'web_search_result_location', url, title, cited_text: value, encrypted_index: '' },
    },
  },
  { type: 'content_block_stop', index },
]

/** 智能体联网搜索 + 附件：第一步搜索并更新计划，第二步带引用回答 */
const searchReplies = [
  [
    start('s1'),
    ...thinking(0, '先搜索一下'),
    ...webSearch(1, 'srvtoolu_s_1_abc', '大肥鱼 是什么'),
    ...text(3, '查到了资料，先记录计划。'),
    ...toolUse(4, 'toolu_s1', 'todo_write', { todos: [{ content: '阅读附件并搜索', status: 'completed' }] }),
    ...finish('tool_use'),
  ],
  [
    start('s2'),
    ...citedText(0, '大肥鱼是一个跨平台 AI 助手。', 'https://example.com/dafeiyu', '大肥鱼官网'),
    ...text(1, '\n\n附件里的笔记已读完。'),
    ...finish('end_turn'),
  ],
]

/** 主模型 V4 Pro 不能看图：看图模型先识别，主模型根据识别结果回答 */
const visionMainReplies = [[start('v1'), ...text(0, '图片上写的是「大肥鱼 2026」。'), ...finish('end_turn')]]

/** 长任务：以前做到第 40 步会报「已达到单个任务的最大步数」，现在一直做到完成 */
const LONG_TASK_STEPS = 60
const longTaskReply = (step) =>
  step < LONG_TASK_STEPS
    ? [
        start(`l${step}`),
        ...toolUse(0, `toolu_l${step}`, 'write_file', { path: `long/${step}.txt`, content: `第 ${step} 份` }),
        ...finish('tool_use'),
      ]
    : [start('l-end'), ...text(0, `${LONG_TASK_STEPS} 份文件都写好了。`), ...finish('end_turn')]

/** 卡住的任务：每一步都读同一个不存在的文件，重复 10 遍后自动停下；发送「继续」可以接着做 */
const loopReply = (body, step) =>
  userText(body.messages.at(-1)).includes('继续')
    ? [start('r-end'), ...text(0, '换了个办法，做完了。'), ...finish('end_turn')]
    : [
        start(`r${step}`),
        ...thinking(0, `第 ${step} 次尝试`),
        ...toolUse(1, `toolu_r${step}`, 'read_file', { path: 'missing.txt' }),
        ...finish('tool_use'),
      ]

// 1×1 PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)

const userText = (message) =>
  (typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content)
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')

const agentReplies = [
  [
    start('a1'),
    ...thinking(0, '需要先制定计划'),
    ...text(1, '好的，我来处理。'),
    ...toolUse(2, 'toolu_1', 'todo_write', {
      todos: [
        { content: '写入问候文件', status: 'in_progress' },
        { content: '计算结果', status: 'pending' },
      ],
    }),
    ...finish('tool_use'),
  ],
  [
    start('a2'),
    ...toolUse(0, 'toolu_2', 'write_file', { path: 'notes/hello.txt', content: '你好，大肥鱼！\n' }),
    ...toolUse(1, 'toolu_3', 'run_javascript', { code: 'console.log("sum", 1 + 2); return 6 * 7' }),
    ...finish('tool_use'),
  ],
  [start('a3'), ...text(0, '任务完成：已创建 **notes/hello.txt**，计算结果为 42。'), ...finish('end_turn')],
]

/**
 * 按官方文档（https://api-docs.deepseek.com/guides/latest_reminder/）检查 latest_reminder：
 * `<日期>,<星期>,<位置>,<平台>,<语言>`，平台只能是 App 或 Web，后面必须紧跟 user 消息，
 * deepseek-v4-pro 不接受。故意不复用应用里的实现，测试才能发现应用本身写错。
 */
const REMINDER_LANGUAGES = ['中文', 'English']
const checkReminders = (body) => {
  const messages = body?.messages ?? []
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'latest_reminder') {
      continue
    }
    if (body.model !== 'deepseek-flash') {
      return `The latest_reminder message is unavailable for model ${body.model}.`
    }
    if (typeof message.content !== 'string') {
      return `Invalid 'messages.${index}.content': must be a string`
    }
    const parts = message.content.split(',')
    const [date, weekday] = parts
    const platform = parts.at(-2)
    const language = parts.at(-1)
    if (parts.length < 5 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !weekday) {
      return `Invalid 'messages.${index}.content': bad date or weekday in '${message.content}'`
    }
    if (platform !== 'App' && platform !== 'Web') {
      return `Invalid 'messages.${index}.content': unknown platform '${platform}'`
    }
    if (!REMINDER_LANGUAGES.includes(language)) {
      return `Invalid 'messages.${index}.content': unknown language '${language}'`
    }
    if (messages[index + 1]?.role !== 'user') {
      return `Invalid 'messages.${index}': latest_reminder must be followed by a user message`
    }
  }
  return null
}

/** 「文件」选项的 accept：与 src/services/uploadExts.ts 的扩展名清单一致 */
const ACCEPT_ATTR = [...readFileSync(join(ROOT, 'src/services/uploadExts.ts'), 'utf8').matchAll(/^  '([^']+)',$/gm)]
  .map((match) => `.${match[1]}`)
  .join(',')

/** 手机上打开的侧边栏铺满整个屏幕宽度 */
const assertSiderFullScreen = async (page, label) => {
  const box = await page.getByRole('tablist').first().evaluate((element) => {
    // 模式切换条的父元素就是侧边栏本身
    const rect = element.parentElement.getBoundingClientRect()
    return { left: rect.left, right: rect.right }
  })
  const width = page.viewportSize().width
  assert.ok(
    Math.abs(box.left) < 1 && Math.abs(box.right - width) < 1,
    `${label}: sidebar should fill the screen (${box.left}–${box.right} of ${width})`,
  )
}

const requests = []
const browser = await chromium.launch()
const failures = []
try {
  for (const [label, options] of [
    ['desktop', { viewport: { width: 1280, height: 820 } }],
    ['mobile', { ...devices['iPhone 13'] }],
  ]) {
    const context = await browser.newContext({ ...options, locale: 'zh-CN' })
    await context.addInitScript(() => {
      localStorage.setItem('dafeiyu:api-key', 'sk-test')
      localStorage.setItem('dafeiyu:locale', 'zh-CN')
    })
    let fileIndex = 0
    await context.route('https://api.deepseek.com/**', async (route) => {
      const request = route.request()
      let body = null
      try {
        body = request.postDataJSON?.() ?? null
      } catch {
        // 上传文件是 multipart，不是 JSON
      }
      requests.push({ url: request.url(), body, headers: request.headers(), label })
      const fulfillSse = (events) =>
        route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: sse(events) })
      if (request.url().endsWith('/user/balance')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            is_available: true,
            balance_infos: [
              { currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' },
              { currency: 'USD', total_balance: '0.33', granted_balance: '0.00', topped_up_balance: '0.33' },
            ],
          }),
        })
        return
      }
      if (request.url().endsWith('/anthropic/v1/files')) {
        fileIndex++
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: `file-api-${label}-${fileIndex}`,
            type: 'file',
            size_bytes: 10,
            created_at: new Date().toISOString(),
            filename: `f${fileIndex}`,
            mime_type: 'application/octet-stream',
          }),
        })
        return
      }
      if (request.url().endsWith('/anthropic/v1/messages') && body?.system?.includes('看图助手')) {
        await fulfillSse([start('vision'), ...text(0, '图片里写着：大肥鱼 2026'), ...finish('end_turn')])
        return
      }
      if (request.url().endsWith('/anthropic/v1/messages') && body?.tools?.some((tool) => tool.name === 'todo_write')) {
        // 按任务开头的文字选择剧本，按已有 assistant 消息数确定第几步
        const first = userText(body.messages[0])
        const step = body.messages.filter((message) => message.role === 'assistant').length
        if (first.includes('长任务测试') || first.includes('卡住测试')) {
          await fulfillSse(first.includes('长任务测试') ? longTaskReply(step) : loopReply(body, step))
          return
        }
        const script = first.includes('附件测试')
          ? searchReplies
          : first.includes('看图测试')
            ? visionMainReplies
            : agentReplies
        await fulfillSse(script[step] ?? script.at(-1))
        return
      }
      if (request.url().endsWith('/anthropic/v1/messages')) {
        // 与真实服务端一样校验 latest_reminder，格式不对就整轮报 400（v1.0.2 曾发出 iOS/Windows/Android）
        const reminderError = checkReminders(body)
        if (reminderError) {
          failures.push(`${label} latest_reminder: ${reminderError}`)
          await route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: reminderError } }),
          })
          return
        }
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
          body: sse([start('c1'), ...text(0, '你好！我是大肥鱼。'), ...finish('end_turn')]),
        })
        return
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' })
    })
    const page = await context.newPage()
    page.on('pageerror', (error) => failures.push(`${label} pageerror: ${error.message}`))
    const SAFE_TOP = 48
    if (label === 'mobile') {
      // 模拟安卓全面屏 / 刘海屏的安全区：顶部状态栏 48px、底部手势条 24px
      const cdp = await context.newCDPSession(page)
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: SAFE_TOP, bottom: 24, left: 0, right: 0 } })
    }
    await page.goto(base)
    await page.waitForSelector('textarea', { timeout: 15000 })
    if (label === 'mobile') {
      // 顶部按钮不能被状态栏挡住
      const menu = await page.getByRole('button', { name: '打开边栏' }).boundingBox()
      assert.ok(menu && menu.y >= SAFE_TOP, `sidebar button is under the status bar: y=${menu?.y}`)
    }
    assert.equal(await page.evaluate(() => document.documentElement.dataset.dafeiyuVersion), readVersion())
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, `${label}-chat.png`) })
    }

    // 对话模式发送一条消息
    const chatInput = page.locator('textarea').first()
    await chatInput.fill('你好')
    await chatInput.press('Enter')
    await page.waitForSelector('text=我是大肥鱼', { timeout: 15000 })

    // 切到智能体模式
    if (label === 'mobile') {
      await page.getByRole('button', { name: '打开边栏' }).click()
      // 手机上侧边栏铺满整个屏幕，不露出右边的对话页
      await assertSiderFullScreen(page, 'iPhone')
      if (SHOTS) {
        await page.screenshot({ path: join(SHOTS, `${label}-sider.png`) })
      }
    }
    await page.getByRole('tab', { name: '智能体' }).click()
    if (label === 'mobile') {
      await page.getByRole('button', { name: '收起边栏' }).click()
    }
    await page.waitForSelector('text=交给大肥鱼智能体')
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, `${label}-agent-welcome.png`) })
    }
    const agentInput = page.getByPlaceholder('描述要完成的任务', { exact: false })
    await agentInput.fill('写一个问候文件并算一下 6*7')
    await agentInput.press('Enter')
    await page.waitForSelector('text=任务完成', { timeout: 20000 })
    await page.waitForSelector('text=计划 0/2')
    await page.getByText('计划 0/2').click()
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, `${label}-agent-done.png`) })
    }
    // 展开运行代码的结果
    await page.getByRole('button', { name: /运行代码/ }).click()
    await page.waitForSelector('text=return value')
    // 工作区文件
    await page.getByRole('button', { name: '工作区文件' }).click()
    await page.waitForSelector('text=notes/hello.txt')
    await page.getByRole('button', { name: 'notes/hello.txt', exact: true }).click()
    await page.waitForSelector('text=你好，大肥鱼！')
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, `${label}-agent-files.png`) })
    }
    await page.keyboard.press('Escape')

    if (label === 'desktop') {
      // 智能体：联网搜索 + 附件（图片和文本文件）
      await page.getByRole('button', { name: '新建任务' }).click()
      await page.waitForSelector('text=交给大肥鱼智能体')
      await page.getByRole('button', { name: '联网搜索', pressed: true }).waitFor()
      const fileInput = page.locator('input[type=file][accept]')
      await fileInput.setInputFiles([
        { name: 'pic.png', mimeType: 'image/png', buffer: PNG },
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('会议笔记：周五发版') },
      ])
      await page.waitForSelector('text=notes.txt')
      await agentInput.fill('附件测试：总结附件，并搜索大肥鱼是什么')
      await page.locator('button[aria-label="发送"]:not([disabled])').waitFor({ timeout: 10000 })
      await agentInput.press('Enter')
      await page.waitForSelector('text=附件里的笔记已读完', { timeout: 20000 })
      await page.waitForSelector('img[alt="pic.png"]')
      // 搜索卡片：点击后右侧显示搜索结果
      await page.getByRole('button', { name: /联网搜索.*大肥鱼 是什么/ }).click()
      await page.waitForSelector('text=搜索结果')
      await page.waitForSelector('text=大肥鱼官网')
      if (SHOTS) {
        await page.screenshot({ path: join(SHOTS, `${label}-agent-search.png`) })
      }

      // 主模型选 V4 Pro 时发图片：先由备用看图模型 DeepSeek Flash 识别
      await page.getByRole('button', { name: '新建任务' }).click()
      await page.getByRole('button', { name: '模型', exact: true }).click()
      await page.getByRole('option', { name: 'DeepSeek V4 Pro' }).click()
      await fileInput.setInputFiles([{ name: 'chart.png', mimeType: 'image/png', buffer: PNG }])
      await page.waitForSelector('text=DeepSeek V4 Pro 不能直接看图')
      await agentInput.fill('看图测试：图里写了什么？')
      await page.locator('button[aria-label="发送"]:not([disabled])').waitFor({ timeout: 10000 })
      await agentInput.press('Enter')
      await page.waitForSelector('text=图片上写的是', { timeout: 20000 })
      await page.waitForSelector('text=DeepSeek Flash 识别了 1 张图片')
      await page.getByRole('button', { name: /看图/ }).click()
      await page.waitForSelector('text=图片里写着：大肥鱼 2026')
      if (SHOTS) {
        await page.screenshot({ path: join(SHOTS, `${label}-agent-vision.png`) })
      }
      await page.getByRole('button', { name: '模型', exact: true }).click()
      await page.getByRole('option', { name: 'DeepSeek Flash' }).click()

      // 长任务没有步数上限，做到完成为止
      await page.getByRole('button', { name: '新建任务' }).click()
      await agentInput.fill('长任务测试：写 60 份文件')
      await agentInput.press('Enter')
      await page.waitForSelector(`text=${LONG_TASK_STEPS} 份文件都写好了`, { timeout: 60000 })
      assert.equal(await page.getByText('出错了').count(), 0, 'long task should finish without an error')

      // 原地重复同样的操作时自动停下，说明原因；发送「继续」可以接着做
      await page.getByRole('button', { name: '新建任务' }).click()
      await agentInput.fill('卡住测试：读一个文件')
      await agentInput.press('Enter')
      await page.waitForSelector('text=智能体把同样的操作重复了 10 遍', { timeout: 30000 })
      if (SHOTS) {
        await page.screenshot({ path: join(SHOTS, `${label}-agent-loop.png`) })
      }
      await agentInput.fill('继续')
      await agentInput.press('Enter')
      await page.waitForSelector('text=换了个办法，做完了', { timeout: 20000 })
    }

    // 侧边栏底部显示余额：美元、人民币都有余额时一行显示，不用点
    if (label === 'mobile') {
      await page.getByRole('button', { name: '打开边栏' }).click()
    }
    await page.waitForSelector('[data-testid="sider-balance"]:has-text("$0.33 + ¥110.00")')
    // 金额行和「设置」在同一高度，「余额」小字在金额正上方
    await checkSiderBottomAlign(page, label)
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, `${label}-balance.png`) })
    }
    // 手机上点「DSH 引擎」直接收起边栏进入页面；点「对话」边栏留着选会话。电脑上边栏一直在
    await page.getByRole('tab', { name: 'DSH 引擎' }).click()
    if (label === 'mobile') {
      await page.getByRole('tablist').first().waitFor({ state: 'detached', timeout: 5000 })
      await page.getByRole('button', { name: '打开边栏' }).click()
    }
    assert.equal(await page.getByRole('tab', { name: 'DSH 引擎' }).getAttribute('aria-selected'), 'true')
    await page.getByRole('tab', { name: '对话' }).click()
    await page.waitForTimeout(300)
    assert.ok(await page.getByRole('tablist').first().isVisible(), `${label}: sidebar should stay open after choosing 对话`)
    assert.equal(await page.getByRole('tab', { name: '对话' }).getAttribute('aria-selected'), 'true')
    // 设置 → 数据管理：余额明细
    await page.getByText('设置', { exact: true }).click()
    await page.getByRole('tab', { name: '数据管理' }).click()
    await page.waitForSelector('text=$0.33 + ¥110.00（充值 $0.33 + ¥100.00，赠送 ¥10.00）')
    await page.getByRole('tab', { name: '通用设置' }).click()
    await page.waitForSelector('text=备用看图模型')
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, `${label}-settings-vision.png`) })
    }

    // 设置 → 关于与更新
    await page.getByRole('tab', { name: '关于与更新' }).click()
    await page.waitForSelector(`[data-testid="app-version"]:has-text("${readVersion()}")`)
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, `${label}-about.png`) })
    }
    await context.close()
  }

  // 安卓应用：回形针先弹出「拍照 / 照片 / 文件」，各自打开对应的文件选择框（对话和智能体都一样）
  {
    const context = await browser.newContext({ ...devices['Pixel 7'], locale: 'zh-CN' })
    await context.addInitScript(() => {
      localStorage.setItem('dafeiyu:api-key', 'sk-test')
      localStorage.setItem('dafeiyu:locale', 'zh-CN')
      // 让 Capacitor 认为运行在安卓应用里；原生插件调用发到这里，不会有回应
      window.androidBridge = { postMessage: () => {} }
    })
    let uploads = 0
    await context.route('https://api.deepseek.com/**', async (route) => {
      if (route.request().url().endsWith('/anthropic/v1/files')) {
        uploads++
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: `file-android-${uploads}`, type: 'file', filename: `f${uploads}` }),
        })
        return
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    })
    const page = await context.newPage()
    page.on('pageerror', (error) => failures.push(`android pageerror: ${error.message}`))
    await page.goto(base)
    await page.waitForSelector('textarea', { timeout: 15000 })
    const expected = {
      拍照: { accept: 'image/*', capture: 'environment', multiple: false },
      照片: { accept: 'image/*', capture: null, multiple: true },
      文件: { accept: ACCEPT_ATTR, capture: null, multiple: true },
    }
    for (const mode of ['chat', 'agent']) {
      if (mode === 'agent') {
        await page.getByRole('button', { name: '打开边栏' }).click()
        await assertSiderFullScreen(page, 'Android')
        await page.getByRole('tab', { name: '智能体' }).click()
        await page.getByRole('button', { name: '收起边栏' }).click()
        await page.waitForSelector('text=交给大肥鱼智能体')
      }
      const attach = page.getByRole('button', { name: '上传文件' })
      await attach.click()
      const menu = page.getByRole('menu')
      await menu.waitFor()
      assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['拍照', '照片', '文件'])
      // 菜单在回形针上方展开，不能超出屏幕
      const menuBox = await menu.boundingBox()
      const attachBox = await attach.boundingBox()
      assert.ok(menuBox.y + menuBox.height <= attachBox.y, `${mode}: menu should open above the paperclip`)
      assert.ok(menuBox.x >= 0 && menuBox.x + menuBox.width <= page.viewportSize().width, `${mode}: menu off screen`)
      if (SHOTS) {
        await page.screenshot({ path: join(SHOTS, `android-${mode}-attach-menu.png`) })
      }
      for (const [name, want] of Object.entries(expected)) {
        if (!(await menu.isVisible())) {
          await attach.click()
        }
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser'),
          page.getByRole('menuitem', { name }).click(),
        ])
        const input = chooser.element()
        // 不用 assert.equal 直接比：「文件」的 accept 很长，出错时打印不下
        assert.ok((await input.getAttribute('accept')) === want.accept, `${mode} ${name}: unexpected accept`)
        assert.equal(await input.getAttribute('capture'), want.capture, `${mode} ${name} capture`)
        assert.equal(chooser.isMultiple(), want.multiple, `${mode} ${name} multiple`)
        assert.equal(await menu.isVisible(), false, `${mode} ${name}: menu should close`)
        if (name === '照片') {
          // 相册给的文件名可能没有扩展名，按图片类型补上，不能被当成不支持的格式
          await chooser.setFiles({ name: `IMG_${mode}`, mimeType: 'image/png', buffer: PNG })
          await page.waitForSelector(`img[alt="IMG_${mode}.png"]`, { timeout: 10000 })
        }
      }
    }
    await context.close()
  }

  // 校验智能体请求：第二、三次请求带上前一步的 tool_result，且回传思考签名
  const agentRequests = requests.filter(
    (item) =>
      item.body?.tools?.some((tool) => tool.name === 'todo_write') &&
      userText(item.body.messages[0]).includes('问候文件')
  )
  assert.ok(agentRequests.length >= 3, `expected 3 agent requests, got ${agentRequests.length}`)
  const second = agentRequests[1].body
  assert.equal(second.max_tokens > 0, true)
  const lastUser = second.messages.at(-1)
  assert.equal(lastUser.role, 'user')
  assert.equal(lastUser.content[0].type, 'tool_result')
  assert.equal(lastUser.content[0].tool_use_id, 'toolu_1')
  const assistant = second.messages.at(-2)
  assert.deepEqual(assistant.content[0], { type: 'thinking', thinking: '需要先制定计划', signature: 'sig-1' })
  const third = agentRequests[2].body
  const results = third.messages.at(-1).content
  assert.deepEqual(
    results.map((block) => block.tool_use_id),
    ['toolu_2', 'toolu_3']
  )
  assert.match(results[1].content[0].text, /return value:\n42/)
  assert.match(results[1].content[0].text, /sum 3/)

  // 智能体联网搜索 + 附件
  const searchRequests = requests.filter(
    (item) => item.body?.tools && userText(item.body.messages[0]).includes('附件测试')
  )
  assert.equal(searchRequests.length, 2, `expected 2 search-task requests, got ${searchRequests.length}`)
  const [firstSearch, secondSearch] = searchRequests.map((item) => item.body)
  const toolTypes = firstSearch.tools.map((tool) => tool.type ?? 'custom')
  assert.ok(toolTypes.includes('deepseek_web_search'), 'agent request declares deepseek_web_search')
  assert.ok(toolTypes.includes('deepseek_read_url'), 'agent request declares deepseek_read_url')
  assert.equal(searchRequests[0].headers['anthropic-beta'], 'files-api-2025-04-14')
  const attachmentBlocks = firstSearch.messages[0].content.filter((block) => block.source?.type === 'file')
  assert.deepEqual(
    attachmentBlocks.map((block) => block.type),
    ['image', 'document']
  )
  assert.ok(attachmentBlocks.every((block) => block.source.file_id.startsWith('file-api-desktop-')))
  // 同一任务的下一步：原样回传联网搜索的调用与结果（含加密摘要），调用块不带 caller
  const searchAssistant = secondSearch.messages[1]
  assert.equal(searchAssistant.role, 'assistant')
  const serverUse = searchAssistant.content.find((block) => block.type === 'server_tool_use')
  assert.deepEqual(serverUse, {
    type: 'server_tool_use',
    id: 'srvtoolu_s_1_abc',
    name: 'deepseek_web_search',
    input: { action: 'search', query: '大肥鱼 是什么', queries: ['大肥鱼 是什么'] },
    kind: 'search',
  })
  const serverResult = searchAssistant.content.find((block) => block.type === 'web_search_tool_result')
  assert.equal(serverResult.tool_use_id, 'srvtoolu_s_1_abc')
  assert.deepEqual(
    serverResult.content.map((item) => item.encrypted_content),
    ['enc-1', 'enc-2']
  )
  assert.equal(secondSearch.messages[2].content[0].tool_use_id, 'toolu_s1')

  // 长任务每一步都发出了请求；卡住的任务在第 10 次后停下，不再花钱，「继续」后再发 1 次
  const countRequests = (name) =>
    requests.filter((item) => item.body?.tools && userText(item.body.messages[0]).includes(name)).length
  assert.equal(countRequests('长任务测试'), LONG_TASK_STEPS + 1)
  assert.equal(countRequests('卡住测试'), 11)

  // 备用看图模型
  const visionRequests = requests.filter((item) => item.body?.system?.includes('看图助手'))
  assert.equal(visionRequests.length, 1, `expected 1 vision request, got ${visionRequests.length}`)
  const vision = visionRequests[0].body
  assert.equal(vision.model, 'deepseek-flash')
  assert.equal(vision.tools, undefined)
  assert.equal(vision.messages[0].content[0].type, 'image')
  assert.equal(visionRequests[0].headers['anthropic-beta'], 'files-api-2025-04-14')
  const visionMain = requests.find(
    (item) => item.body?.tools && userText(item.body.messages[0]).includes('看图测试')
  ).body
  assert.equal(visionMain.model, 'deepseek-v4-pro')
  assert.ok(
    visionMain.messages[0].content.every((block) => block.type !== 'image'),
    'V4 Pro request must not contain image blocks'
  )
  assert.match(userText(visionMain.messages[0]), /图片里写着：大肥鱼 2026/)

  // 对话模式的 latest_reminder：平台只能是 App / Web，iPhone 的 Safari 里也是 Web
  for (const label of ['desktop', 'mobile']) {
    const chat = requests.find(
      (item) =>
        item.label === label &&
        item.url.endsWith('/anthropic/v1/messages') &&
        !item.body?.system?.includes('看图助手') &&
        !item.body?.tools?.some((tool) => tool.name === 'todo_write')
    )
    const reminder = chat?.body?.messages?.find((message) => message.role === 'latest_reminder')
    assert.ok(reminder, `${label} chat request has no latest_reminder`)
    assert.match(reminder.content, /^\d{4}-\d{2}-\d{2},星期.,,Web,中文$/, `${label}: ${reminder.content}`)
  }

  // 余额接口用 Bearer 鉴权
  const balanceRequest = requests.find((item) => item.url.endsWith('/user/balance'))
  assert.equal(balanceRequest.headers.authorization, 'Bearer sk-test')

  assert.deepEqual(failures, [])
  console.log(
    `✓ web e2e passed (${agentRequests.length} agent requests, ${searchRequests.length} search requests, ${requests.length} total)`
  )
} finally {
  await browser.close()
  server.close()
}
