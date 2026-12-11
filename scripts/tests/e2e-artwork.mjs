// 小鲸鱼女仆配图与开屏动画的端到端测试（Playwright 打开 dist/）：
//   - 桌面端新对话横幅、手机端插画卡片、侧边栏头像、关于页头像、智能体欢迎页都加载了配图；
//   - 开屏动画：电脑浏览器、手机浏览器、iPhone / iPad 主屏幕网页应用都显示，竖屏播竖版、横屏播横版，
//     先显示静态图再无缝换成视频；至少 3 秒、应用就绪后淡出移除；点一下立即跳过；
//   - 排版：插画按屏幕高度显示、左右裁切；屏幕略宽时按宽度铺满；宽很多时完整显示、两侧模糊背景；
//     iPhone 主屏幕网页应用与系统开屏图对齐；旋转屏幕时换成另一方向的视频；
//   - 系统开了「减弱动态效果」时只显示静态图，不下载视频。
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
  '.mp4': 'video/mp4',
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

/** 开屏层当前的状态与插画位置（getBoundingClientRect，含 transform） */
const splashState = (page) =>
  page.evaluate(() => {
    const splash = document.getElementById('dfy-splash')
    const art = document.getElementById('dfy-splash-art')
    if (!splash || !art) {
      return null
    }
    const rect = art.getBoundingClientRect()
    const style = getComputedStyle(art)
    const before = getComputedStyle(splash, '::before')
    const video = art.querySelector('video')
    return {
      active: document.documentElement.classList.contains('dfy-splash'),
      display: getComputedStyle(splash).display,
      still: style.backgroundImage,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      inline: [art.style.width, art.style.height, art.style.left, art.style.top],
      backdrop: before.content !== 'none' && before.content !== 'normal',
      backdropFilter: before.filter,
      mask: style.webkitMaskImage || style.maskImage,
      videoSrc: video?.getAttribute('src') ?? '',
    }
  })

const close = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) < 1, `${label}：${actual}，应为 ${expected}`)

/** 插画区域的位置与大小 */
const expectRect = (state, { left, top, width, height }, label) => {
  close(state.rect.width, width, `${label}插画宽度`)
  close(state.rect.height, height, `${label}插画高度`)
  close(state.rect.left, left, `${label}插画左边`)
  close(state.rect.top, top, `${label}插画上边`)
}

/** 开屏层显示中，静态图与视频方向正确，视频已经在播放 */
const expectPlaying = async (page, requested, landscape, label) => {
  const name = landscape ? 'splash-landscape' : 'splash'
  const state = await splashState(page)
  assert.ok(state, `${label}启动时应有开屏层`)
  assert.equal(state.active, true)
  assert.equal(state.display, 'block')
  assert.match(state.still, new RegExp(`artwork/${name}\\.webp`), `${label}静态图`)
  await page.waitForFunction(
    () => {
      const video = document.querySelector('#dfy-splash-art video')
      return (
        video &&
        video.src.startsWith('blob:') &&
        !video.paused &&
        video.currentTime > 0.2 &&
        video.classList.contains('dfy-splash-playing') &&
        getComputedStyle(video).opacity === '1'
      )
    },
    null,
    { timeout: 2500 }
  )
  assert.ok(
    requested.some((path) => path.endsWith(`/artwork/${name}.mp4`)),
    `${label}应下载 ${name}.mp4`
  )
  const other = landscape ? '/artwork/splash.mp4' : '/artwork/splash-landscape.mp4'
  assert.ok(!requested.some((path) => path.endsWith(other)), `${label}不应下载另一方向的视频`)
  return state
}

/** 等开屏层淡出移除，返回从页面开始加载算起的时间 */
const waitGone = async (page, timeout = 6000) => {
  await page.locator('#dfy-splash').waitFor({ state: 'detached', timeout })
  assert.equal(
    await page.evaluate(() => document.documentElement.classList.contains('dfy-splash')),
    false
  )
  return page.evaluate(() => performance.now())
}

const expectMinVisible = (elapsed, label) =>
  assert.ok(elapsed >= 3000, `${label}开屏动画显示时间过短（${Math.round(elapsed)} ms）`)

try {
  // 电脑浏览器（1280×820，比 16:9 窄）：横版按高度显示、左右裁切；至少 3 秒后淡出，然后是新对话横幅等配图
  {
    const { context, page, requested } = await openApp({ viewport: { width: 1280, height: 820 } })
    const state = await expectPlaying(page, requested, true, '电脑浏览器')
    expectRect(
      state,
      { left: (1280 - (820 * 16) / 9) / 2, top: 0, width: (820 * 16) / 9, height: 820 },
      '电脑浏览器'
    )
    assert.equal(state.backdrop, false)
    assert.deepEqual(state.inline, ['', '', '', ''])
    await shot(page, 'desktop-splash')
    expectMinVisible(await waitGone(page), '电脑浏览器')
    console.log('✓ 电脑浏览器播放横版开屏动画，至少 3 秒后淡出')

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
    assert.ok(
      !requested.some((path) => path.includes('/ios-startup/')),
      '网页不应自己请求 iPhone 开屏图'
    )
    await shot(page, 'desktop-welcome')
    await page.getByText('设置', { exact: true }).first().click()
    await page.getByRole('tab', { name: /关于/ }).click()
    await expectImage(page, '[role="tabpanel"] img[src="artwork/avatar.webp"]', '关于页头像')
    await shot(page, 'desktop-about')
    await context.close()
  }

  // 点一下开屏动画立即跳过
  {
    const { context, page } = await openApp({ viewport: { width: 1280, height: 820 } })
    await page.locator('#dfy-splash').waitFor()
    await page.locator('#dfy-splash').click()
    const elapsed = await waitGone(page, 1500)
    assert.ok(elapsed < 2900, `点一下应立即跳过（${Math.round(elapsed)} ms）`)
    await page.getByText('今天有什么可以帮到你？').first().waitFor()
    console.log('✓ 点一下跳过开屏动画')
    await context.close()
  }

  // 带鱼屏与最大化窗口：宽很多时完整显示、两侧模糊背景；只略宽时按宽度铺满、上下只裁一点
  {
    const { context, page } = await openApp({ viewport: { width: 2100, height: 1000 } })
    let state = await splashState(page)
    expectRect(
      state,
      { left: (2100 - (1000 * 16) / 9) / 2, top: 0, width: (1000 * 16) / 9, height: 1000 },
      '带鱼屏'
    )
    assert.equal(state.backdrop, true, '带鱼屏两侧应有模糊背景')
    assert.match(state.backdropFilter, /blur/)
    assert.match(state.mask, /linear-gradient/)
    await shot(page, 'ultrawide-splash')
    await page.setViewportSize({ width: 1900, height: 1000 })
    state = await splashState(page)
    expectRect(
      state,
      { left: 0, top: (1000 - (1900 * 9) / 16) / 2, width: 1900, height: (1900 * 9) / 16 },
      '1900×1000'
    )
    assert.equal(state.backdrop, false)
    console.log('✓ 带鱼屏完整显示插画；略宽的窗口按宽度铺满')
    await context.close()
  }

  // 系统开了「减弱动态效果」：只显示静态图，不下载视频
  {
    const { context, page, requested } = await openApp({
      viewport: { width: 1280, height: 820 },
      reducedMotion: 'reduce',
    })
    const state = await splashState(page)
    assert.match(state.still, /artwork\/splash-landscape\.webp/)
    await page.waitForTimeout(800)
    assert.equal((await splashState(page)).videoSrc, '')
    assert.ok(!requested.some((path) => path.endsWith('.mp4')), '减弱动态效果时不应下载视频')
    expectMinVisible(await waitGone(page), '减弱动态效果')
    console.log('✓ 减弱动态效果时只显示静态开屏图')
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

  // 手机浏览器标签页（390×664，比 9:16 略宽）：竖版按宽度铺满，上下只裁一点；不与系统开屏图对齐
  {
    const { context, page, requested } = await openApp({ ...devices['iPhone 13'] })
    const { width, height } = page.viewportSize()
    const state = await expectPlaying(page, requested, false, '手机浏览器')
    expectRect(
      state,
      { left: 0, top: (height - (width * 16) / 9) / 2, width, height: (width * 16) / 9 },
      '手机浏览器'
    )
    assert.deepEqual(state.inline, ['', '', '', ''])
    assert.equal(state.backdrop, false)
    expectMinVisible(await waitGone(page), '手机浏览器')
    await expectImage(page, 'img[src="artwork/home-card.webp"]', '手机新对话插画卡片')
    await page.getByText('今天有什么可以帮到你？').waitFor()
    assert.ok(
      !requested.some((path) => path.includes('/ios-startup/')),
      '网页不应自己请求 iPhone 开屏图'
    )
    console.log('✓ 手机浏览器播放竖版开屏动画')
    await shot(page, 'mobile-welcome')
    await context.close()
  }

  // iPhone 主屏幕网页应用：状态栏 47pt，网页可视高度 797
  {
    const { context, page, requested } = await openApp(
      {
        ...devices['iPhone 13'],
        viewport: { width: 390, height: 797 },
        screen: { width: 390, height: 844 },
      },
      { standalone: true }
    )
    const state = await expectPlaying(page, requested, false, 'iPhone')
    // 1080×1920 按整屏 390×844 铺满：844 / 1920 × 1080 = 474.75；再上移状态栏 47
    assert.deepEqual(state.inline, ['474.75px', '844px', '-42.375px', '-47px'])
    expectRect(state, { left: -42.375, top: -47, width: 474.75, height: 844 }, 'iPhone')
    await shot(page, 'ios-splash')
    console.log('✓ iPhone 开屏动画铺满并与系统开屏图对齐')
    expectMinVisible(await waitGone(page), 'iPhone')
    await expectImage(
      page,
      'img[src="artwork/home-card.webp"]',
      'iPhone 开屏动画收起后显示新对话页'
    )
    await shot(page, 'ios-after-splash')
    await context.close()
  }

  // iPad 主屏幕网页应用横屏（1194×810）：横版按高度显示，左右各裁掉一点
  {
    const { context, page, requested } = await openApp(
      {
        ...devices['iPad Pro 11'],
        viewport: { width: 1194, height: 810 },
        screen: { width: 1194, height: 834 },
      },
      { standalone: true }
    )
    const state = await expectPlaying(page, requested, true, 'iPad 横屏')
    expectRect(state, { left: (1194 - 1440) / 2, top: 0, width: 1440, height: 810 }, 'iPad 横屏')
    assert.deepEqual(state.inline, ['', '', '', ''], 'iPad 不应按 iPhone 系统开屏图对齐')
    assert.equal(state.backdrop, false)
    await shot(page, 'ipad-landscape-splash')
    console.log('✓ iPad 横屏播放横版开屏动画')
    expectMinVisible(await waitGone(page), 'iPad 横屏')
    await context.close()
  }

  // iPad 主屏幕网页应用竖屏（834×1170）：竖版完整显示，两侧模糊背景；旋转到横屏后换成横版视频
  {
    const { context, page, requested } = await openApp(
      {
        ...devices['iPad Pro 11'],
        viewport: { width: 834, height: 1170 },
        screen: { width: 834, height: 1194 },
      },
      { standalone: true }
    )
    let state = await expectPlaying(page, requested, false, 'iPad 竖屏')
    const width = (1170 * 9) / 16
    expectRect(state, { left: (834 - width) / 2, top: 0, width, height: 1170 }, 'iPad 竖屏')
    assert.deepEqual(state.inline, ['', '', '', ''])
    assert.equal(state.backdrop, true, 'iPad 竖屏两侧应有模糊背景')
    assert.match(state.mask, /linear-gradient/)
    await shot(page, 'ipad-portrait-splash')
    console.log('✓ iPad 竖屏完整显示竖版开屏动画，两侧模糊背景')
    // 先挂上等待再旋转：横版视频可能在 waitForFunction 返回前就已经加载完，
    // 之后才开始等 response 会一直等不到（本机跑得快时必现）
    const landscapeVideo = page.waitForResponse((response) =>
      response.url().endsWith('/artwork/splash-landscape.mp4')
    )
    await page.setViewportSize({ width: 1194, height: 810 })
    await page.waitForFunction(() =>
      /splash-landscape\.webp/.test(
        getComputedStyle(document.getElementById('dfy-splash-art')).backgroundImage
      )
    )
    await landscapeVideo
    await page.waitForFunction(() => {
      const video = document.querySelector('#dfy-splash-art video')
      return video && video.classList.contains('dfy-splash-playing') && video.videoWidth === 1920
    })
    state = await splashState(page)
    expectRect(
      state,
      { left: (1194 - 1440) / 2, top: 0, width: 1440, height: 810 },
      'iPad 旋转到横屏'
    )
    console.log('✓ iPad 旋转到横屏后换成横版开屏动画')
    await waitGone(page)
    await context.close()
  }

  assert.deepEqual(problems, [], problems.join('\n'))
  console.log('✓ artwork e2e passed')
} finally {
  await browser.close()
  server.close()
}
