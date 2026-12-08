// 端到端测试：界面文字不能被选中、聊天内容和输入框可以；手机上页面不能缩放。
//   node scripts/tests/e2e-select-zoom.mjs
// 先运行 pnpm run build 生成 dist/。Safari 专有的 gesture* 事件只能在 Chromium 里模拟派发；
// 无界面 Chromium 长按不会选中文字，选中行为在电脑端用双击、三击检查，手机端检查计算样式。
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { ROOT } from '../lib/version.mjs'

const require = createRequire(import.meta.url)
const { chromium, devices } = require('playwright')

const DIST = join(ROOT, 'dist')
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
const REPLY = '大肥鱼回答正文可以复制'
const replyEvents = [
  {
    type: 'message_start',
    message: { id: 'c1', model: 'deepseek-flash', usage: { input_tokens: 10, output_tokens: 0 } },
  },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } },
  { type: 'content_block_stop', index: 0 },
  {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 5 },
  },
  { type: 'message_stop' },
]

/** 页面里元素的计算样式 */
const styleOf = (locator, property) =>
  locator.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property)
const selectionText = (page) => page.evaluate(() => getSelection()?.toString() ?? '')
const clearSelection = (page) => page.evaluate(() => getSelection()?.removeAllRanges())

const browser = await chromium.launch()
const failures = []
try {
  for (const [label, options] of [
    ['desktop', { viewport: { width: 1280, height: 820 } }],
    ['iphone', { ...devices['iPhone 13'] }],
  ]) {
    const context = await browser.newContext({ ...options, locale: 'zh-CN' })
    await context.addInitScript(() => {
      localStorage.setItem('dafeiyu:api-key', 'sk-test')
      localStorage.setItem('dafeiyu:locale', 'zh-CN')
    })
    await context.route('https://api.deepseek.com/**', async (route) => {
      const url = route.request().url()
      if (url.endsWith('/user/balance')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            is_available: true,
            balance_infos: [
              {
                currency: 'CNY',
                total_balance: '1.00',
                granted_balance: '0',
                topped_up_balance: '1.00',
              },
            ],
          }),
        })
      } else if (url.endsWith('/anthropic/v1/messages')) {
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
          body: sse(replyEvents),
        })
      } else {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[]}' })
      }
    })
    const page = await context.newPage()
    page.on('pageerror', (error) => failures.push(`${label} pageerror: ${error.message}`))
    await page.goto(base)
    await page.waitForSelector('textarea', { timeout: 15000 })

    const chatInput = page.locator('textarea').first()
    await chatInput.fill('我发的消息也能复制')
    await chatInput.press('Enter')
    await page.waitForSelector(`text=${REPLY}`, { timeout: 15000 })

    // 计算样式：界面 none，输入框和聊天内容 text
    assert.equal(await styleOf(page.locator('body'), 'user-select'), 'none', `${label}: body`)
    assert.equal(await styleOf(chatInput, 'user-select'), 'text', `${label}: chat textarea`)
    const answer = page.locator('.ds-markdown', { hasText: REPLY }).first()
    assert.equal(await styleOf(answer, 'user-select'), 'text', `${label}: answer`)
    const bubble = page.getByText('我发的消息也能复制', { exact: true })
    assert.equal(await styleOf(bubble, 'user-select'), 'text', `${label}: user bubble`)
    const newChat = page.getByText('开启新对话').first()
    if (await newChat.isVisible()) {
      assert.equal(await styleOf(newChat, 'user-select'), 'none', `${label}: new chat button`)
    }

    if (label === 'desktop') {
      // 双击界面文字不会选中；双击回答正文能选中
      // （不点「开启新对话」，那会离开当前对话；开关按钮双击两次正好恢复原状）
      const toggleLabel = page.locator('button[aria-label="智能搜索"] span').last()
      for (const target of [page.getByRole('tab', { name: '对话' }), toggleLabel]) {
        await clearSelection(page)
        await target.dblclick()
        assert.equal(
          await selectionText(page),
          '',
          `desktop: UI text got selected (${await target.textContent()})`
        )
      }
      await clearSelection(page)
      await answer.click({ clickCount: 3 })
      assert.ok(
        (await selectionText(page)).includes(REPLY),
        'desktop: answer text cannot be selected'
      )
      await clearSelection(page)
      await bubble.click({ clickCount: 3 })
      assert.ok(
        (await selectionText(page)).includes('我发的消息'),
        'desktop: own message cannot be selected'
      )
      // 输入框仍可全选、编辑
      await chatInput.fill('输入框可以编辑')
      await chatInput.selectText()
      assert.equal(
        await chatInput.evaluate((element) =>
          element.value.slice(element.selectionStart, element.selectionEnd)
        ),
        '输入框可以编辑'
      )
    } else {
      // viewport 不允许缩放
      const viewport = await page.locator('meta[name=viewport]').getAttribute('content')
      assert.match(viewport, /maximum-scale=1/)
      assert.match(viewport, /user-scalable=no/)
      assert.equal(await styleOf(answer, 'touch-action'), 'pan-x pan-y', 'iphone: touch-action')

      // 所有可见输入框字号 ≥ 16px，iPhone 聚焦时不会自动放大
      const small = await page.evaluate(() =>
        [...document.querySelectorAll('input:not([type=file]), textarea')]
          .filter((element) => element.getClientRects().length > 0)
          .map((element) => [
            element.outerHTML.slice(0, 60),
            parseFloat(getComputedStyle(element).fontSize),
          ])
          .filter(([, size]) => size < 16)
      )
      assert.deepEqual(small, [], 'iphone: inputs smaller than 16px')

      // Safari 缩放手势事件、多指移动被拦截
      const prevented = await page.evaluate(() => {
        const fire = (event) => {
          document.querySelector('.ds-markdown').dispatchEvent(event)
          return event.defaultPrevented
        }
        const touch = (id, x) =>
          new Touch({ identifier: id, target: document.body, clientX: x, clientY: 300 })
        const touches = (count) => {
          const list = Array.from({ length: count }, (_, index) => touch(index, 100 + index * 50))
          return new TouchEvent('touchmove', {
            bubbles: true,
            cancelable: true,
            touches: list,
            targetTouches: list,
          })
        }
        return {
          gesturestart: fire(new Event('gesturestart', { bubbles: true, cancelable: true })),
          gesturechange: fire(new Event('gesturechange', { bubbles: true, cancelable: true })),
          twoFingers: fire(touches(2)),
        }
      })
      assert.deepEqual(prevented, { gesturestart: true, gesturechange: true, twoFingers: true })

      // 模拟双指捏合放大 2.5 倍：页面比例保持 1（不加 viewport 限制时这里会变成 2.5）。
      // 双击放大由上面检查的 touch-action 关闭，无界面 Chromium 本身不做双击放大，无法在这里模拟。
      const cdp = await context.newCDPSession(page)
      await cdp.send('Input.synthesizePinchGesture', {
        x: 190,
        y: 300,
        scaleFactor: 2.5,
        relativeSpeed: 800,
      })
      await page.waitForTimeout(300)
      assert.equal(
        await page.evaluate(() => window.visualViewport.scale),
        1,
        'iphone: pinch zoomed the page'
      )
    }
    console.log(`${label}: ok`)
    await context.close()
  }
} catch (error) {
  failures.push(error.stack ?? String(error))
} finally {
  await browser.close()
  server.close()
}
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log('e2e select/zoom: all checks passed')
