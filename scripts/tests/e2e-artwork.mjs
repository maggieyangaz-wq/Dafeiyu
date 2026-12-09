// 小鲸鱼女仆配图与开屏层的端到端测试（Playwright 打开 dist/）：
//   - 桌面端新对话横幅、手机端插画卡片、侧边栏头像、关于页头像、智能体欢迎页都加载了配图；
//   - 普通浏览器标签页不显示开屏层，也不下载开屏插画；
//   - 模拟 iPhone 主屏幕网页应用：开屏层铺满并与系统开屏图对齐，应用就绪后淡出移除；
//   - 模拟 iPad 主屏幕网页应用（横屏、竖屏）：插画完整显示在中间，不裁切、不变形。
//   node scripts/tests/e2e-artwork.mjs [--screenshots <dir>]
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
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
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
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
    if (url.pathname.startsWith('/artwork/')) {
      res.writeHead(404).end()
      return
    }
    file = join(DIST, 'index.html')
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' })
  res.end(readFileSync(file))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}/`

const browser = await chromium.launch()
const problems = []

const openApp = async (options, { mode = 'chat', standalone = false } = {}) => {
  const context = await browser.newContext({ ...options, locale: 'zh-CN' })
  await context.addInitScript(
    ([appMode, isStandalone]) => {
      localStorage.setItem('dafeiyu:api-key', 'sk-test')
      localStorage.setItem('dafeiyu:locale', 'zh-CN')
      localStorage.setItem('dafeiyu:app-mode', appMode)
      if (isStandalone) {
        // iPhone 主屏幕网页应用
        Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true })
      }
    },
    [mode, standalone]
  )
  await context.route('https://api.deepseek.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ is_available: true, balance_infos: [] }),
    })
  )
  const page = await context.newPage()
  const requested = []
  page.on('request', (request) => requested.push(new URL(request.url()).pathname))
  page.on('requestfailed', (request) => problems.push(`请求失败 ${request.url()}`))
  page.on('response', (response) => {
    if (response.status() >= 400) {
      problems.push(`${response.status()} ${response.url()}`)
    }
  })
  page.on('pageerror', (error) => problems.push(`页面错误 ${error.message}`))
  await page.goto(base)
  return { context, page, requested }
}

/** 等图片加载完成并确认确实解码出了像素 */
const expectImage = async (page, selector, label) => {
  const image = page.locator(selector).first()
  await image.waitFor({ state: 'visible' })
  await page.waitForFunction(
    (element) => element.complete && element.naturalWidth > 0,
    await image.elementHandle()
  )
  console.log(`✓ ${label}`)
}

const shot = async (page, name) => {
  if (SHOTS) {
    await page.screenshot({ path: join(SHOTS, `${name}.png`) })
  }
}

try {
  // 桌面端：新对话横幅 + 侧边栏头像 + 关于页头像
  {
    const { context, page, requested } = await openApp({ viewport: { width: 1280, height: 820 } })
    const banner = page.getByTestId('welcome-banner')
    await banner.getByText('今天有什么可以帮到你？').waitFor()
    assert.match(
      await banner.evaluate((element) => element.style.backgroundImage),
      /artwork\/welcome\.webp/
    )
    const box = await banner.boundingBox()
    assert.ok(box && box.height >= 150 && box.height <= 280, `横幅高度 ${box?.height}`)
    await page
      .waitForResponse((response) => response.url().endsWith('/artwork/welcome.webp'))
      .catch(() => {})
    assert.ok(requested.some((path) => path.endsWith('/artwork/welcome.webp')))
    console.log('✓ 桌面端新对话横幅')
    await expectImage(page, 'img[src="artwork/avatar.webp"]', '侧边栏头像')
    assert.equal(await page.locator('#dfy-splash').count(), 0, '浏览器里不应保留开屏层节点')
    assert.ok(!requested.some((path) => path.endsWith('/splash.webp')), '浏览器里不应下载开屏插画')
    await shot(page, 'desktop-welcome')
    await page.getByText('设置', { exact: true }).first().click()
    await page.getByRole('tab', { name: /关于/ }).click()
    await expectImage(page, '[role="tabpanel"] img[src="artwork/avatar.webp"]', '关于页头像')
    await shot(page, 'desktop-about')
    await context.close()
  }

  // 桌面端智能体欢迎页
  {
    const { context, page } = await openApp(
      { viewport: { width: 1280, height: 820 } },
      { mode: 'agent' }
    )
    await page.getByText('交给大肥鱼智能体').waitFor()
    await expectImage(page, 'img[src="artwork/success.webp"]', '智能体欢迎页插画')
    await context.close()
  }

  // 手机浏览器标签页：插画卡片，没有开屏层
  {
    const { context, page, requested } = await openApp({ ...devices['iPhone 13'] })
    await expectImage(page, 'img[src="artwork/home-card.webp"]', '手机新对话插画卡片')
    await page.getByText('今天有什么可以帮到你？').waitFor()
    assert.equal(
      await page.evaluate(() => document.documentElement.classList.contains('dfy-splash')),
      false
    )
    assert.ok(
      !requested.some((path) => path.endsWith('/splash.webp')),
      '浏览器标签页不应下载开屏插画'
    )
    assert.ok(
      !requested.some((path) => path.includes('/ios-startup/')),
      '网页不应自己请求 iPhone 开屏图'
    )
    console.log('✓ 手机浏览器标签页不显示开屏层')
    await shot(page, 'mobile-welcome')
    await context.close()
  }

  // iPhone 主屏幕网页应用：状态栏 47pt，网页可视高度 797
  {
    const { context, page } = await openApp(
      {
        ...devices['iPhone 13'],
        viewport: { width: 390, height: 797 },
        screen: { width: 390, height: 844 },
      },
      { standalone: true }
    )
    const splash = await page.evaluate(() => {
      const element = document.getElementById('dfy-splash')
      return element
        ? {
            active: document.documentElement.classList.contains('dfy-splash'),
            display: getComputedStyle(element).display,
            image: getComputedStyle(element).backgroundImage,
            size: element.style.backgroundSize,
            position: element.style.backgroundPosition,
          }
        : null
    })
    assert.ok(splash, '主屏幕网页应用启动时应有开屏层')
    assert.equal(splash.active, true)
    assert.equal(splash.display, 'block')
    assert.match(splash.image, /artwork\/splash\.webp/)
    // 1080×1920 按整屏 390×844 铺满：844 / 1920 × 1080 = 474.75；再上移状态栏 47
    assert.equal(splash.size, '474.75px 844px')
    assert.equal(splash.position, '-42.375px -47px')
    await shot(page, 'ios-splash')
    console.log('✓ iPhone 开屏层铺满并与系统开屏图对齐')
    await page.locator('#dfy-splash').waitFor({ state: 'detached', timeout: 5000 })
    assert.equal(
      await page.evaluate(() => document.documentElement.classList.contains('dfy-splash')),
      false
    )
    const elapsed = await page.evaluate(() => performance.now())
    assert.ok(elapsed >= 1200, `开屏层显示时间过短（${Math.round(elapsed)} ms）`)
    await expectImage(page, 'img[src="artwork/home-card.webp"]', 'iPhone 开屏层收起后显示新对话页')
    await shot(page, 'ios-after-splash')
    await context.close()
  }

  // iPad 主屏幕网页应用（横屏、竖屏）：插画按屏幕高度完整显示在中间，不裁切；两侧是模糊背景
  for (const [label, name, viewport, screen] of [
    ['iPad 横屏', 'ipad-landscape', { width: 1194, height: 810 }, { width: 1194, height: 834 }],
    ['iPad 竖屏', 'ipad-portrait', { width: 834, height: 1170 }, { width: 834, height: 1194 }],
  ]) {
    const { context, page } = await openApp(
      { ...devices['iPad Pro 11'], viewport, screen },
      { standalone: true }
    )
    const splash = await page.evaluate(() => {
      const element = document.getElementById('dfy-splash')
      if (!element) {
        return null
      }
      const style = getComputedStyle(element)
      const before = getComputedStyle(element, '::before')
      const after = getComputedStyle(element, '::after')
      return {
        active: document.documentElement.classList.contains('dfy-splash'),
        display: style.display,
        image: style.backgroundImage,
        inlineSize: element.style.backgroundSize,
        beforeImage: before.backgroundImage,
        beforeFilter: before.filter,
        afterImage: after.backgroundImage,
        afterSize: after.backgroundSize,
        afterBox: [after.left, after.width, after.height, after.marginLeft].map(parseFloat),
        afterMask: after.webkitMaskImage || after.maskImage,
      }
    })
    assert.ok(splash, `${label}启动时应有开屏层`)
    assert.equal(splash.active, true)
    assert.equal(splash.display, 'block')
    assert.equal(splash.image, 'none', `${label}不应把竖版插画铺满裁切`)
    assert.equal(splash.inlineSize, '', `${label}不应按 iPhone 系统开屏图对齐`)
    assert.match(splash.beforeImage, /artwork\/splash\.webp/)
    assert.match(splash.beforeFilter, /blur/)
    assert.match(splash.afterImage, /artwork\/splash\.webp/)
    assert.equal(splash.afterSize, 'cover')
    const [left, width, height, marginLeft] = splash.afterBox
    // 插画区域与插画同为 9:16，高度等于屏幕高度，水平居中
    assert.ok(Math.abs(height - viewport.height) < 1, `插画高度 ${height}`)
    assert.ok(Math.abs(width - (viewport.height * 9) / 16) < 1, `插画宽度 ${width}`)
    assert.ok(Math.abs(left + marginLeft + width / 2 - viewport.width / 2) < 1, '插画应水平居中')
    assert.match(splash.afterMask, /linear-gradient/)
    await shot(page, `${name}-splash`)
    console.log(`✓ ${label}开屏插画完整显示、不变形`)
    await page.locator('#dfy-splash').waitFor({ state: 'detached', timeout: 5000 })
    await context.close()
  }

  assert.deepEqual(problems, [], problems.join('\n'))
  console.log('✓ artwork e2e passed')
} finally {
  await browser.close()
  server.close()
}
