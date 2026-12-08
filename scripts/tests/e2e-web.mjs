// Web 端到端测试：用 Playwright 打开 dist/，模拟 DeepSeek 接口，验证对话界面、智能体工具循环与版本信息。
//   node scripts/tests/e2e-web.mjs [--screenshots <dir>]
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { ROOT, readVersion } from '../lib/version.mjs'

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
    let agentIndex = 0
    await context.route('https://api.deepseek.com/**', async (route) => {
      const request = route.request()
      const body = request.postDataJSON?.() ?? null
      requests.push({ url: request.url(), body })
      if (request.url().endsWith('/anthropic/v1/messages') && body?.tools?.some((tool) => tool.name === 'todo_write')) {
        const reply = agentReplies[agentIndex++] ?? agentReplies.at(-1)
        await route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: sse(reply) })
        return
      }
      if (request.url().endsWith('/anthropic/v1/messages')) {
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
    }
    await page.getByRole('tab', { name: '智能体' }).click()
    if (label === 'mobile') {
      await page.mouse.click(380, 400)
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

    // 设置 → 关于与更新
    if (label === 'mobile') {
      await page.getByRole('button', { name: '打开边栏' }).click()
    }
    await page.getByText('设置', { exact: true }).click()
    await page.getByRole('tab', { name: '关于与更新' }).click()
    await page.waitForSelector(`[data-testid="app-version"]:has-text("${readVersion()}")`)
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, `${label}-about.png`) })
    }
    await context.close()
  }

  // 校验智能体请求：第二、三次请求带上前一步的 tool_result，且回传思考签名
  const agentRequests = requests.filter((item) => item.body?.tools?.some((tool) => tool.name === 'todo_write'))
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
  assert.deepEqual(failures, [])
  console.log(`✓ web e2e passed (${agentRequests.length} agent requests, ${requests.length} total)`)
} finally {
  await browser.close()
  server.close()
}
