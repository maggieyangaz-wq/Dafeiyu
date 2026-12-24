// 回复显示格式和朗读的端到端测试，在 Windows 桌面窗口、iPhone 网页应用和安卓 App 三种视口下各跑一遍：
// - 对话和智能体里，美元价格不当成公式，挨着中文标点的加粗不露出星号，真正的公式照常渲染；
// - 朗读边听边分段请求：剩下的声音不多时才请求下一段，停止后不再请求，出错时先播完收到的声音再提示。
//   node scripts/tests/e2e-reply-format.mjs [--screenshots <dir>]
// 接口都用页面里的 fetch 替身；朗读的声音是静音 PCM，由浏览器自己的 AudioContext 按真实时间播放。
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

/** 一次返回整段回复 */
const reply = (text) =>
  [
    { type: 'message_start', message: { id: 'm', model: 'deepseek-flash', usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')

const FORMATTED = [
  '**注意：**下面是两款平板的价格。',
  '新款卖 $999，旧款卖 $599，便宜了 $400。',
  '| 新款 | 旧款 |\n| --- | --- |\n| $999 | $599 |',
  '这本书叫**《红楼梦》**，作者是曹雪芹。',
  '勾股定理是 $a^2+b^2=c^2$，不用花 $5。',
].join('\n\n')
/** 每句估算约 4.9 秒，21 句切成 3 段 */
const SENTENCE = '大肥鱼会把这句话读给你听，读完以后再接着读下一句。'
const LONG = `**注意：**下面开始。\n\n${Array.from({ length: 20 }, () => SENTENCE).join('\n\n')}`

const failures = []
// 没有声卡的机器上也按真实时间播放
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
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
      localStorage.setItem('dafeiyu:app-mode', 'chat')
      if (isAndroid) {
        // 让 Capacitor 认为运行在安卓应用里；原生插件调用发到这里，不会有回应
        window.androidBridge = { postMessage: () => {} }
      }
      const realFetch = window.fetch.bind(window)
      const test = {
        /** 下一条回复的 SSE */
        reply: '',
        /** 依次用来回答朗读请求：{ seconds } 返回这么长的静音，加上 cut 时中途断开，加上 delay 时晚这么多毫秒；{ status } 返回错误 */
        audio: [],
        /** 收到的朗读请求 */
        spoken: [],
      }
      window.__dfyTest = test
      const json = (body, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        if (url.endsWith('/anthropic/v1/messages')) {
          return new Response(test.reply, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        }
        if (url.endsWith('/v1/tools/tts')) {
          test.spoken.push({ at: performance.now(), body: JSON.parse(init.body) })
          const { seconds, cut, delay, status } = test.audio.shift() ?? { status: 500 }
          if (delay) {
            await new Promise((resolve) => setTimeout(resolve, delay))
          }
          if (status) {
            return json({ error: { message: 'test' } }, status)
          }
          const body = new ReadableStream({
            start: (controller) => {
              // 奇数字节切开，检查采样不会错位
              const bytes = seconds * 24000 * 2
              controller.enqueue(new Uint8Array(1001))
              controller.enqueue(new Uint8Array(bytes - 1001))
              if (!cut) {
                controller.close()
              }
            },
            pull: (controller) => {
              if (cut) {
                controller.error(new TypeError('network error'))
              }
            },
          })
          return new Response(body, { status: 200, headers: { 'Content-Type': 'audio/pcm' } })
        }
        if (url.endsWith('/user/balance')) {
          return json({ is_available: true, balance_infos: [] })
        }
        return realFetch(input, init)
      }
    }, android)
    const page = await context.newPage()
    page.on('pageerror', (error) => failures.push(`${label} pageerror: ${error.message}`))
    const shot = async (name) => {
      if (SHOTS) {
        await page.screenshot({ path: join(SHOTS, `${label}-${name}.png`) })
      }
    }
    const setTest = (values) => page.evaluate((next) => Object.assign(window.__dfyTest, next), values)
    const spoken = () => page.evaluate(() => window.__dfyTest.spoken)
    const waitSpoken = (count, timeout = 15000) =>
      page.waitForFunction((n) => window.__dfyTest.spoken.length >= n, count, { timeout })
    const send = async (input, question, text) => {
      await setTest({ reply: reply(text) })
      await input.fill(question)
      await input.press('Enter')
    }
    /** 回复里的价格、加粗和公式 */
    const checkFormatted = async (where) => {
      const answer = page.locator('.ds-markdown').filter({ hasText: '两款平板的价格' }).last()
      await answer.locator('.katex').first().waitFor()
      const text = await answer.innerText()
      assert.ok(!text.includes('*'), `${label} ${where}: 露出了星号：${text}`)
      assert.ok(text.includes('新款卖 $999，旧款卖 $599，便宜了 $400。'), `${label} ${where}: ${text}`)
      assert.ok(text.includes('不用花 $5。'), `${label} ${where}: ${text}`)
      assert.deepEqual(await answer.locator('strong').allInnerTexts(), ['注意：', '《红楼梦》'])
      assert.deepEqual(await answer.locator('td').allInnerTexts(), ['$999', '$599'])
      assert.equal(await answer.locator('.katex').count(), 1, `${label} ${where}: 只有勾股定理是公式`)
    }

    await page.goto(base)
    await page.waitForSelector('textarea', { timeout: 15000 })
    const chatInput = page.locator('textarea').first()

    // ── 对话里的价格、加粗和公式 ──
    await send(chatInput, '两款平板多少钱？', FORMATTED)
    await checkFormatted('chat')
    await shot('chat-format')

    // ── 朗读：先只请求第一段，听到只剩约 15 秒时才请求第二段，停止后不再请求 ──
    const play = page.getByRole('button', { name: '朗读', exact: true }).last()
    const stop = page.getByRole('button', { name: '停止朗读' })
    await send(chatInput, '说长一点', LONG)
    await page.getByText(SENTENCE).last().waitFor()
    // 第一段 17 秒，第二段 40 秒
    await setTest({ audio: [{ seconds: 17 }, { seconds: 40 }], spoken: [] })
    await play.click()
    await waitSpoken(1)
    await stop.locator('[class*="playing-"]').waitFor()
    await shot('chat-reading')
    await waitSpoken(2)
    const [first, second] = await spoken()
    assert.ok(second.at - first.at > 1900, `${label}: 第二段请求早了：${second.at - first.at} ms`)
    assert.deepEqual(
      { ...first.body, text: undefined },
      { text: undefined, voice_id: first.body.voice_id, format: 'pcm', filter_markdown: false }
    )
    assert.ok(first.body.text.startsWith('注意：下面开始。\n大肥鱼'), first.body.text)
    assert.ok(!/[*#]/.test(first.body.text + second.body.text))
    const lines = (body) => body.text.split('\n').filter((line) => line === SENTENCE).length
    assert.ok(lines(first.body) >= 5 && lines(second.body) >= 5)
    assert.ok(lines(first.body) + lines(second.body) < 20, `${label}: 两段就提交了整篇`)
    await page.waitForTimeout(500)
    await stop.click()
    await stop.waitFor({ state: 'detached' })
    await page.waitForTimeout(1000)
    assert.equal((await spoken()).length, 2, `${label}: 停止后又请求了`)

    // ── 读完自动结束；等下一段时显示在等声音；三段合起来是整篇 ──
    const short = { seconds: 0.4 }
    await setTest({ audio: [short, { ...short, delay: 2500 }, short, short, short], spoken: [] })
    await play.click()
    await stop.locator('[class*="playing-"]').waitFor()
    await stop.locator('[class*="loading-"]').waitFor()
    assert.equal((await spoken()).length, 2)
    await stop.waitFor({ state: 'detached' })
    const all = await spoken()
    assert.ok(all.length >= 3, `${label}: ${all.length} 段`)
    assert.equal(all.reduce((sum, { body }) => sum + lines(body), 0), 20)

    // ── 第二段出错：先播完第一段再提示 ──
    await setTest({ audio: [{ seconds: 1 }, { status: 500 }], spoken: [] })
    await play.click()
    await waitSpoken(2)
    await stop.locator('[class*="playing-"]').waitFor()
    await page.getByText('朗读失败，请稍后再试').waitFor()
    await stop.waitFor({ state: 'detached' })
    assert.equal((await spoken()).length, 2, `${label}: 出错后又请求了`)

    // ── 声音传到一半断开也算出错，不接着请求下一段 ──
    await page.getByText('朗读失败，请稍后再试').waitFor({ state: 'detached' })
    await setTest({ audio: [{ seconds: 0.5, cut: true }, { seconds: 0.5 }], spoken: [] })
    await play.click()
    await page.getByText('朗读失败，请稍后再试').waitFor()
    assert.equal((await spoken()).length, 1, `${label}: 断开后又请求了`)

    // ── 只有代码的回复没有能读的文字：直接提示，不请求 ──
    await send(chatInput, '写一行代码', '```js\nconsole.log(1)\n```')
    await page.locator('.ds-markdown').filter({ hasText: 'console.log' }).waitFor()
    await setTest({ audio: [], spoken: [] })
    await play.click()
    await page.getByText('这条回答暂时无法朗读').waitFor()
    assert.equal((await spoken()).length, 0)

    // ── 智能体里的价格、加粗和公式 ──
    if (mobile) {
      await page.getByRole('button', { name: '打开边栏' }).click()
    }
    await page.getByRole('tab', { name: '智能体' }).click()
    const closeSider = page.getByRole('button', { name: '收起边栏' })
    if (mobile && (await closeSider.isVisible())) {
      await closeSider.click()
    }
    await page.waitForSelector('text=交给大肥鱼智能体')
    await send(page.getByPlaceholder('描述要完成的任务', { exact: false }), '查一下平板价格', FORMATTED)
    await checkFormatted('agent')
    await shot('agent-format')

    await context.close()
    console.log(`✓ ${label}`)
  }
  assert.deepEqual(failures, [])
  console.log('✓ reply format e2e passed')
} finally {
  await browser.close()
  server.close()
}
