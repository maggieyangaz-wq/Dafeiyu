// 从 assets/artwork/ 的小鲸鱼女仆配图生成应用内用到的图片（需要 Playwright Chromium）：
//   node scripts/render-artwork.mjs
// 产物会提交到仓库，CI 不需要重新生成。
//
// 源图（WebP，质量 92，接近原图）：
//   splash            1080×1920  开屏图（竖屏），与动态开屏视频 public/artwork/splash.mp4 的第一帧一致
//   splash-landscape  1920×1080  开屏图（横屏：iPad 横屏、Windows、电脑浏览器），对应 splash-landscape.mp4
//   home-card         1536×1024  手机新对话页插画卡片
//   welcome           1920×1080  电脑端新对话页横幅（左侧留白放问候语）
//   avatar            1024×1024  头像（侧边栏、关于页）
//   success           1024×1024  透明底：竖大拇指（智能体欢迎页）
//   waiting           1024×1024  透明底：抱着沙漏（加载、DSH 安装等待）
//
// 产物：
//   public/artwork/*.webp       三端共用（Web、安卓、Windows）
//   public/ios-startup/*.jpg    iPhone 主屏幕网页应用的系统开屏图，按机型尺寸逐张生成；
//                               只部署到 Cloudflare，安卓 apk 与 Windows 安装包都不打包这个文件夹
//   src/index.html              重写 ios-startup:begin / end 之间的 <link rel="apple-touch-startup-image">
//
// 动态开屏视频（public/artwork/splash.mp4、splash-landscape.mp4）由 scripts/encode-splash-video.mjs 压缩生成。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { ROOT } from './lib/version.mjs'
import { IPHONE_SCREENS, startupImageName, startupMedia } from './lib/ios-startup.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

/** [源图, 产物, 处理方式, 参数, 质量] */
const outputs = [
  ['splash', 'public/artwork/splash.webp', 'cover', { width: 1080, height: 1920 }, 0.8],
  [
    'splash-landscape',
    'public/artwork/splash-landscape.webp',
    'cover',
    { width: 1920, height: 1080 },
    0.8,
  ],
  ['home-card', 'public/artwork/home-card.webp', 'cover', { width: 1200, height: 800 }, 0.8],
  ['welcome', 'public/artwork/welcome.webp', 'cover', { width: 1600, height: 900 }, 0.8],
  ['avatar', 'public/artwork/avatar.webp', 'cover', { width: 256, height: 256 }, 0.85],
  // 透明底的全身像：先裁掉四周透明区域，再按高度缩放
  ['success', 'public/artwork/success.webp', 'trim', { height: 480 }, 0.85],
  ['waiting', 'public/artwork/waiting.webp', 'trim', { height: 480 }, 0.85],
]

/** 浏览器内执行：加载源图并准备绘制函数 */
const pageSetup = async (sources) => {
  const images = {}
  for (const [name, dataUrl] of Object.entries(sources)) {
    const image = new Image()
    image.src = dataUrl
    await image.decode()
    images[name] = image
  }

  const canvas = (w, h) => {
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d')
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    return [c, ctx]
  }

  /** 把源图中的矩形区域缩放到目标尺寸；缩小时逐级减半，避免一次缩太多产生锯齿 */
  const resample = (source, sx, sy, sw, sh, width, height) => {
    let current = source
    let x = sx
    let y = sy
    let w = sw
    let h = sh
    while (w / 2 >= width * 1.5 && h / 2 >= height * 1.5) {
      const nw = Math.round(w / 2)
      const nh = Math.round(h / 2)
      const [c, ctx] = canvas(nw, nh)
      ctx.drawImage(current, x, y, w, h, 0, 0, nw, nh)
      current = c
      x = 0
      y = 0
      w = nw
      h = nh
    }
    const [c, ctx] = canvas(width, height)
    ctx.drawImage(current, x, y, w, h, 0, 0, width, height)
    return c
  }

  /** 居中裁切铺满（与 CSS background-size: cover; background-position: center 一致） */
  const cover = (image, { width, height }) => {
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight)
    const sw = width / scale
    const sh = height / scale
    return resample(
      image,
      (image.naturalWidth - sw) / 2,
      (image.naturalHeight - sh) / 2,
      sw,
      sh,
      width,
      height
    )
  }

  /** 裁掉四周的透明区域（留 2% 边距），再按高度等比缩放 */
  const trim = (image, { height }) => {
    const [c, ctx] = canvas(image.naturalWidth, image.naturalHeight)
    ctx.drawImage(image, 0, 0)
    const { data, width: w, height: h } = ctx.getImageData(0, 0, c.width, c.height)
    let left = w
    let right = -1
    let top = h
    let bottom = -1
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] > 8) {
          left = Math.min(left, x)
          right = Math.max(right, x)
          top = Math.min(top, y)
          bottom = Math.max(bottom, y)
        }
      }
    }
    const pad = Math.round(Math.max(w, h) * 0.02)
    left = Math.max(0, left - pad)
    top = Math.max(0, top - pad)
    right = Math.min(w - 1, right + pad)
    bottom = Math.min(h - 1, bottom + pad)
    const sw = right - left + 1
    const sh = bottom - top + 1
    return resample(image, left, top, sw, sh, Math.round((sw * height) / sh), height)
  }

  window.renderArtwork = (name, mode, options, type, quality) => {
    const image = images[name]
    const result = mode === 'trim' ? trim(image, options) : cover(image, options)
    return {
      width: result.width,
      height: result.height,
      data: result.toDataURL(type, quality).split(',')[1],
    }
  }
}

const write = (file, data) => {
  const target = join(ROOT, file)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data)
}

const names = ['splash', 'splash-landscape', 'home-card', 'welcome', 'avatar', 'success', 'waiting']
const sources = Object.fromEntries(
  names.map((name) => [
    name,
    `data:image/webp;base64,${readFileSync(join(ROOT, `assets/artwork/${name}.webp`)).toString('base64')}`,
  ])
)

const browser = await chromium.launch()
const page = await browser.newPage()
await page.evaluate(pageSetup, sources)
const render = (name, mode, options, type, quality) =>
  page.evaluate(
    ([n, m, o, t, q]) => window.renderArtwork(n, m, o, t, q),
    [name, mode, options, type, quality]
  )

for (const [name, file, mode, options, quality] of outputs) {
  const { width, height, data } = await render(name, mode, options, 'image/webp', quality)
  const bytes = Buffer.from(data, 'base64')
  write(file, bytes)
  console.log(`${file} (${width}×${height}, ${Math.round(bytes.length / 1024)} KB)`)
}

// iPhone 系统开屏图：与网页内开屏层同样居中铺满，过渡时画面不跳动
rmSync(join(ROOT, 'public/ios-startup'), { recursive: true, force: true })
const links = []
for (const screen of IPHONE_SCREENS) {
  const file = `ios-startup/${startupImageName(screen)}`
  const size = { width: screen.width * screen.ratio, height: screen.height * screen.ratio }
  const { data } = await render('splash', 'cover', size, 'image/jpeg', 0.7)
  const bytes = Buffer.from(data, 'base64')
  write(`public/${file}`, bytes)
  console.log(
    `public/${file} (${size.width}×${size.height}, ${Math.round(bytes.length / 1024)} KB)`
  )
  links.push(
    `    <link rel="apple-touch-startup-image" media="${startupMedia(screen)}" href="${file}" />`
  )
}
await browser.close()

const htmlPath = join(ROOT, 'src/index.html')
const html = readFileSync(htmlPath, 'utf8')
const begin = '    <!-- ios-startup:begin（scripts/render-artwork.mjs 生成，勿手改） -->'
const end = '    <!-- ios-startup:end -->'
const from = html.indexOf(begin)
const to = html.indexOf(end)
if (from < 0 || to < from) {
  throw new Error('src/index.html 缺少 ios-startup:begin / ios-startup:end 标记')
}
writeFileSync(
  htmlPath,
  `${html.slice(0, from + begin.length)}\n${links.join('\n')}\n${html.slice(to)}`
)
console.log(`src/index.html (${links.length} apple-touch-startup-image)`)
