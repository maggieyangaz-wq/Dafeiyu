// 回复显示设置的端到端测试：思考过程默认折叠、可在设置里关掉，回复末尾实时显示字数，也可关掉。
// 对话和智能体都测，在 Windows 桌面窗口、iPhone 网页应用和安卓 App 三种视口下各跑一遍。
//   node scripts/tests/e2e-reply-display.mjs [--screenshots <dir>]
// 为了验证「实时」更新，接口用页面里的 fetch 替身返回一个由测试逐段写入的流，而不是一次性返回整段回复。
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { ROOT } from '../lib/version.mjs'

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
  '.webp': 'image/webp',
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
const thinkingStart = (index) => [
  { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } },
]
const thinkingDelta = (index, thinking) => [
  { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking } },
]
const thinkingStop = (index) => [
  { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig-1' } },
  { type: 'content_block_stop', index },
]
const textStart = (index) => [{ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }]
const textDelta = (index, text) => [{ type: 'content_block_delta', index, delta: { type: 'text_delta', text } }]
const finish = (index) => [
  { type: 'content_block_stop', index },
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
  { type: 'message_stop' },
]

const THOUGHT = '先想一想怎么回答比较好'
const failures = []
const browser = await chromium.launch()
try {
  for (const [label, options, android] of [
    ['windows', { viewport: { width: 1280, height: 820 }, deviceScaleFactor: SHOTS ? 2 : 1 }, false],
    ['iphone', { ...devices['iPhone 13'] }, false],
    ['android', { ...devices['Pixel 7'] }, true],
  ]) {
    const mobile = label !== 'windows'
    const context = await browser.newContext({ ...options, locale: 'zh-CN' })
    await context.addInitScript((isAndroid) => {
      localStorage.setItem('dafeiyu:api-key', 'sk-test')
      localStorage.setItem('dafeiyu:locale', 'zh-CN')
      // 对话打开深度思考，智能体思考强度设为高
      localStorage.setItem('dafeiyu:thinking', 'true')
      localStorage.setItem('dafeiyu:agent-effort', 'high')
      if (isAndroid) {
        // 让 Capacitor 认为运行在安卓应用里；原生插件调用发到这里，不会有回应
        window.androidBridge = { postMessage: () => {} }
      }
      const realFetch = window.fetch.bind(window)
      const encoder = new TextEncoder()
      const streams = []
      window.__dfyStream = {
        count: () => streams.length,
        push: (text) => streams.at(-1).enqueue(encoder.encode(text)),
        end: () => {
          try {
            streams.at(-1).close()
          } catch {
            // 应用读到 message_stop 后可能已经取消了读取
          }
        },
      }
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        if (url.endsWith('/anthropic/v1/messages')) {
          const body = new ReadableStream({ start: (controller) => streams.push(controller) })
          return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        }
        if (url.endsWith('/user/balance')) {
          return new Response(
            JSON.stringify({
              is_available: true,
              balance_infos: [
                { currency: 'CNY', total_balance: '10.00', granted_balance: '0.00', topped_up_balance: '10.00' },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return realFetch(input, init)
      }
    }, android)
    const page = await context.newPage()
    page.on('pageerror', (error) => failures.push(`${label} pageerror: ${error.message}`))
    const push = (events) => page.evaluate((text) => window.__dfyStream.push(text), sse(events))
    const end = () => page.evaluate(() => window.__dfyStream.end())
    const waitStream = (count) =>
      page.waitForFunction((n) => window.__dfyStream.count() === n, count, { timeout: 10000 })
    const shot = async (name) => {
      if (SHOTS) {
        await page.screenshot({ path: join(SHOTS, `${label}-${name}.png`) })
      }
    }
    const closeSider = async () => {
      const close = page.getByRole('button', { name: '收起边栏' })
      if (mobile && (await close.isVisible())) {
        await close.click()
      }
    }
    const switchMode = async (name) => {
      if (mobile) {
        await page.getByRole('button', { name: '打开边栏' }).click()
      }
      await page.getByRole('tab', { name }).click()
      await closeSider()
    }
    const openGeneralSettings = async () => {
      if (mobile) {
        await page.getByRole('button', { name: '打开边栏' }).click()
      }
      await page.getByText('设置', { exact: true }).click()
      await page.getByRole('tab', { name: '通用设置' }).click()
    }
    const closeSettings = async () => {
      await page.keyboard.press('Escape')
      await page.getByRole('tab', { name: '通用设置' }).waitFor({ state: 'detached' })
      await closeSider()
    }
    const wordCount = page.getByTestId('reply-word-count')

    await page.goto(base)
    await page.waitForSelector('textarea', { timeout: 15000 })

    // ── 对话：思考过程默认折叠，字数边生成边更新 ──
    const chatInput = page.locator('textarea').first()
    await chatInput.fill('你好')
    await chatInput.press('Enter')
    await waitStream(1)
    await push([start('c1'), ...thinkingStart(0), ...thinkingDelta(0, THOUGHT)])
    const chatTitle = page.getByRole('button', { name: /正在思考|已思考/ })
    await chatTitle.waitFor()
    assert.equal(await chatTitle.getAttribute('aria-expanded'), 'false', `${label}: chat thinking should start collapsed`)
    assert.equal(await page.getByText(THOUGHT).count(), 0, `${label}: chat thinking text should be hidden while streaming`)
    // 9 字：你好(2) ，(1) 我是大肥鱼(5) 。(1)
    await push([...thinkingStop(0), ...textStart(1), ...textDelta(1, '你好，我是大肥鱼。')])
    await page.getByText('我是大肥鱼').waitFor()
    await wordCount.filter({ hasText: /^9 字$/ }).waitFor()
    await shot('chat-streaming')
    // 再来 7 个字：很高兴见到你！
    await push(textDelta(1, '很高兴见到你！'))
    await wordCount.filter({ hasText: /^16 字$/ }).waitFor()
    await push(finish(1))
    await end()
    await page.getByRole('button', { name: /已思考/ }).waitFor()
    assert.equal(await page.getByText(THOUGHT).count(), 0, `${label}: chat thinking should stay collapsed`)
    assert.equal(await wordCount.count(), 1)
    assert.equal((await wordCount.textContent()).trim(), '16 字')
    await shot('chat-done-collapsed')
    // 点标题展开
    await page.getByRole('button', { name: /已思考/ }).click()
    await page.getByText(THOUGHT).waitFor()
    await shot('chat-expanded')

    // ── 智能体：思考过程生成时也不自动展开，字数实时更新 ──
    await switchMode('智能体')
    await page.waitForSelector('text=交给大肥鱼智能体')
    const agentInput = page.getByPlaceholder('描述要完成的任务', { exact: false })
    await agentInput.fill('写一句关于春天的话')
    await agentInput.press('Enter')
    await waitStream(2)
    await push([start('a1'), ...thinkingStart(0), ...thinkingDelta(0, THOUGHT)])
    const agentToggle = page.getByRole('button', { name: /思考中…|已思考|思考过程/ })
    await agentToggle.waitFor()
    assert.equal(await agentToggle.getAttribute('aria-expanded'), 'false', `${label}: agent thinking should start collapsed`)
    assert.equal(await page.getByText(THOUGHT).count(), 0, `${label}: agent thinking text should be hidden while live`)
    // 7 字
    await push([...thinkingStop(0), ...textStart(1), ...textDelta(1, '春风吹过湖面。')])
    await page.getByText('春风吹过湖面').waitFor()
    await wordCount.filter({ hasText: /^7 字$/ }).waitFor()
    // 英文按单词：再加 2 个
    await push(textDelta(1, ' Hello spring!'))
    await wordCount.filter({ hasText: /^9 字$/ }).waitFor()
    await shot('agent-streaming')
    await push(finish(1))
    await end()
    await page.getByRole('button', { name: /已思考/ }).waitFor()
    assert.equal(await page.getByText(THOUGHT).count(), 0, `${label}: agent thinking should stay collapsed`)
    await shot('agent-done-collapsed')
    await page.getByRole('button', { name: /已思考/ }).click()
    await page.getByText(THOUGHT).waitFor()

    // ── 设置：两个开关默认打开，关掉后对话和智能体都不再显示 ──
    await openGeneralSettings()
    const thinkingSwitch = page.getByRole('switch', { name: '显示思考过程' })
    const countSwitch = page.getByRole('switch', { name: '显示回复字数' })
    assert.equal(await thinkingSwitch.getAttribute('aria-checked'), 'true')
    assert.equal(await countSwitch.getAttribute('aria-checked'), 'true')
    await page.getByText('显示思考过程', { exact: true }).scrollIntoViewIfNeeded()
    await shot('settings-on')
    await thinkingSwitch.click()
    await countSwitch.click()
    assert.equal(await thinkingSwitch.getAttribute('aria-checked'), 'false')
    assert.equal(await countSwitch.getAttribute('aria-checked'), 'false')
    // 等开关动画结束再截图
    await page.waitForTimeout(400)
    await shot('settings-off')
    assert.deepEqual(
      await page.evaluate(() => [
        localStorage.getItem('dafeiyu:show-thinking'),
        localStorage.getItem('dafeiyu:show-word-count'),
      ]),
      ['false', 'false']
    )
    await closeSettings()

    // 智能体里已有的任务：思考和字数都不显示，正文照常
    await page.getByText('春风吹过湖面').waitFor()
    assert.equal(await page.getByRole('button', { name: /已思考|思考中…/ }).count(), 0)
    assert.equal(await page.getByText(THOUGHT).count(), 0)
    assert.equal(await wordCount.count(), 0)

    // 智能体新任务：只有思考时显示等待动画，不显示思考
    // 手机上是顶栏的「开启新对话」按钮
    await page.getByRole('button', { name: mobile ? '开启新对话' : '新建任务' }).click()
    await agentInput.fill('再写一句')
    await agentInput.press('Enter')
    await waitStream(3)
    await push([start('a2'), ...thinkingStart(0), ...thinkingDelta(0, THOUGHT)])
    await page.locator('[class^="waiting-"]').waitFor()
    assert.equal(await page.getByText(THOUGHT).count(), 0)
    assert.equal(await page.getByRole('button', { name: /思考中…/ }).count(), 0)
    await shot('agent-hidden-waiting')
    await push([...thinkingStop(0), ...textStart(1), ...textDelta(1, '夏天也很好。'), ...finish(1)])
    await end()
    await page.getByText('夏天也很好').waitFor()
    assert.equal(await wordCount.count(), 0)

    // 对话里已有的回复：不显示「已思考」和字数
    await switchMode('对话')
    await page.getByText('很高兴见到你').waitFor()
    assert.equal(await page.getByRole('button', { name: /已思考/ }).count(), 0)
    assert.equal(await page.getByText(THOUGHT).count(), 0)
    assert.equal(await wordCount.count(), 0)
    // 等侧边栏模式切换的动画结束再截图
    await page.waitForTimeout(400)
    await shot('chat-hidden')

    // 对话新消息：思考时只显示等待动画
    await chatInput.fill('再说一句')
    await chatInput.press('Enter')
    await waitStream(4)
    await push([start('c2'), ...thinkingStart(0), ...thinkingDelta(0, THOUGHT)])
    await page.locator('[class^="waitingDot-"]').first().waitFor()
    assert.equal(await page.getByRole('button', { name: /正在思考/ }).count(), 0)
    assert.equal(await page.getByText(THOUGHT).count(), 0)
    await push([...thinkingStop(0), ...textStart(1), ...textDelta(1, '好的，再见。'), ...finish(1)])
    await end()
    await page.getByText('好的，再见').waitFor()
    assert.equal(await page.locator('[class^="waitingDot-"]').count(), 0)
    assert.equal(await wordCount.count(), 0)

    // 再打开字数：已有回复的字数马上显示
    await openGeneralSettings()
    await page.getByRole('switch', { name: '显示回复字数' }).click()
    await closeSettings()
    await wordCount.filter({ hasText: /^16 字$/ }).waitFor()
    // 好的(2) ，(1) 再见(2) 。(1)
    await wordCount.filter({ hasText: /^6 字$/ }).waitFor()
    assert.equal(await page.getByRole('button', { name: /已思考/ }).count(), 0)

    // 重新打开应用后设置还在
    await page.reload()
    await page.waitForSelector('textarea', { timeout: 15000 })
    await openGeneralSettings()
    assert.equal(await page.getByRole('switch', { name: '显示思考过程' }).getAttribute('aria-checked'), 'false')
    assert.equal(await page.getByRole('switch', { name: '显示回复字数' }).getAttribute('aria-checked'), 'true')
    await closeSettings()

    await context.close()
    console.log(`✓ ${label}`)
  }
  assert.deepEqual(failures, [])
  console.log('✓ reply display e2e passed')
} finally {
  await browser.close()
  server.close()
}
