// 从 assets/icon-source.png（1254×1254 的大肥鱼插画）生成各端图标（Windows .ico、Mac .icns、安卓、网页；需要 Playwright Chromium）：
//   node scripts/render-icons.mjs
// 产物会提交到仓库，CI 不需要重新生成。
//
// 同一张插画按尺寸用三种取景，保证小图也能看清脸：
//   main  头饰、双耳、挥手都在画面里，用于 96px 及以上
//   mid   稍近一些，用于 40–64px，也是安卓自适应图标可见区域（72dp）的取景
//   face  只取脸部，用于 32px 及以下
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { ROOT } from './lib/version.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

/** 取景：源图中的正方形区域（中心与边长，单位为源图像素） */
const crops = {
  main: { cx: 660, cy: 600, side: 1060 },
  mid: { cx: 660, cy: 610, side: 900 },
  face: { cx: 660, cy: 640, side: 760 },
}
// 安卓自适应图标前景是 108dp 画布，系统只显示中间 72dp，且保证中间直径 66dp 的圆不被裁掉。
// 让中间 72dp 正好等于 mid 取景，脸部（约 480px 宽）落在 66dp 圆（825px）以内。
crops.foreground = { cx: crops.mid.cx, cy: crops.mid.cy, side: (crops.mid.side * 108) / 72 }

/** 圆角矩形的圆角比例（与之前的图标一致） */
const ROUNDED_RADIUS = 0.22

const pickCrop = (size) => (size <= 32 ? 'face' : size <= 64 ? 'mid' : 'main')

/** [输出文件, 取景, 尺寸, 形状]；形状：rounded 圆角矩形（透明角）、square 满版、circle 圆形 */
const outputs = [
  ['public/icons/icon-192.png', 'main', 192, 'rounded'],
  ['public/icons/icon-512.png', 'main', 512, 'rounded'],
  // 可遮罩图标：满版，脸部在中间 80% 的安全圆内
  ['public/icons/maskable-512.png', 'main', 512, 'square'],
  // iOS 会自己加圆角，必须不透明
  ['public/icons/apple-touch-icon.png', 'main', 180, 'square'],
  ['public/icons/favicon-32.png', 'face', 32, 'rounded'],
  ['public/icons/favicon-64.png', 'mid', 64, 'rounded'],
  ['desktop/resources/icon.png', 'main', 512, 'rounded'],
  ['desktop/resources/icon-256.png', 'main', 256, 'rounded'],
]
const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 }
for (const [density, scale] of Object.entries(densities)) {
  const res = `android/app/src/main/res/mipmap-${density}`
  // 安卓 8 以下才用到的旧式图标（minSdk 30 实际不会用，保留以防工具检查）
  outputs.push([`${res}/ic_launcher.png`, 'main', Math.round(48 * scale), 'rounded'])
  outputs.push([`${res}/ic_launcher_round.png`, 'mid', Math.round(48 * scale), 'circle'])
  // 自适应图标前景：满版插画（背景层被完全盖住），也是启动画面中间的圆形头像
  outputs.push([
    `${res}/ic_launcher_foreground.png`,
    'foreground',
    Math.round(108 * scale),
    'square',
  ])
}

/** Windows 图标：每个尺寸单独渲染，小尺寸用脸部特写 */
const icoSizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]

/**
 * Mac 图标（.icns）：按 macOS 图标网格，1024 画布里圆角矩形占中间 824px，四周留白并带一点阴影，
 * 和其他 Mac 应用放在程序坞里一样大。[类型, 像素]，同一像素的 @2x 也单独存一份。
 */
const icnsEntries = [
  ['icp4', 16],
  ['icp5', 32],
  ['ic11', 32],
  ['ic12', 64],
  ['ic07', 128],
  ['ic13', 256],
  ['ic08', 256],
  ['ic09', 512],
  ['ic14', 512],
  ['ic10', 1024],
]

// 安卓启动画面不再用位图：drawable/splash.xml 直接引用自适应图标前景，系统启动画面也用它。

/** 浏览器内执行：加载源图并准备绘制函数 */
const pageSetup = async ({ dataUrl, crops, radius }) => {
  const image = new Image()
  image.src = dataUrl
  await image.decode()
  const width = image.naturalWidth
  const height = image.naturalHeight
  // 四周用镜像并模糊的原图补齐，供超出原图的取景（安卓前景的最外圈，只在视差动画时露出）使用
  const pad = 400
  const mirrored = document.createElement('canvas')
  mirrored.width = width + pad * 2
  mirrored.height = height + pad * 2
  const m = mirrored.getContext('2d')
  for (const fx of [-1, 1, 3]) {
    for (const fy of [-1, 1, 3]) {
      // fx/fy 为 1 时是原图，-1 和 3 分别是左/上和右/下的镜像
      m.save()
      m.translate(pad + (fx === 3 ? width * 2 : 0), pad + (fy === 3 ? height * 2 : 0))
      m.scale(fx === 1 ? 1 : -1, fy === 1 ? 1 : -1)
      m.drawImage(image, 0, 0)
      m.restore()
    }
  }
  const padded = document.createElement('canvas')
  padded.width = mirrored.width
  padded.height = mirrored.height
  const p = padded.getContext('2d')
  p.filter = 'blur(24px)'
  p.drawImage(mirrored, 0, 0)
  p.filter = 'none'
  p.drawImage(image, pad, pad)

  const canvas = (w, h) => {
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d')
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    return [c, ctx]
  }

  /** 把取景区域逐级减半缩小到目标尺寸，避免一次缩太多产生锯齿 */
  const resample = (cropName, size) => {
    const { cx, cy, side } = crops[cropName]
    let source = padded
    let sx = cx - side / 2 + pad
    let sy = cy - side / 2 + pad
    let current = side
    while (current / 2 >= size * 1.5) {
      const next = Math.round(current / 2)
      const [c, ctx] = canvas(next, next)
      ctx.drawImage(source, sx, sy, current, current, 0, 0, next, next)
      source = c
      sx = 0
      sy = 0
      current = next
    }
    const [c, ctx] = canvas(size, size)
    ctx.drawImage(source, sx, sy, current, current, 0, 0, size, size)
    return c
  }

  const shapePath = (ctx, shape, x, y, size) => {
    ctx.beginPath()
    if (shape === 'circle') {
      ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2)
    } else {
      ctx.roundRect(x, y, size, size, size * radius)
    }
  }

  /** Mac 图标：圆角矩形主体 + 透明留白 + 阴影 */
  window.renderMacIcon = (cropName, size) => {
    const body = Math.round((size * 824) / 1024)
    const offset = Math.round((size - body) / 2)
    const art = resample(cropName, body)
    const [shaped, shapedCtx] = canvas(body, body)
    shapedCtx.drawImage(art, 0, 0)
    shapedCtx.globalCompositeOperation = 'destination-in'
    shapedCtx.beginPath()
    shapedCtx.roundRect(0, 0, body, body, body * 0.225)
    shapedCtx.fill()
    const [c, ctx] = canvas(size, size)
    if (size >= 64) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.28)'
      ctx.shadowBlur = (size * 20) / 1024
      ctx.shadowOffsetY = (size * 10) / 1024
    }
    ctx.drawImage(shaped, offset, offset)
    return c.toDataURL('image/png').split(',')[1]
  }

  window.renderIcon = (cropName, size, shape) => {
    const art = resample(cropName, size)
    const [c, ctx] = canvas(size, size)
    ctx.drawImage(art, 0, 0)
    if (shape !== 'square') {
      ctx.globalCompositeOperation = 'destination-in'
      shapePath(ctx, shape, 0, 0, size)
      ctx.fill()
    }
    const rgba = ctx.getImageData(0, 0, size, size).data
    let binary = ''
    for (let i = 0; i < rgba.length; i += 0x8000) {
      binary += String.fromCharCode(...rgba.subarray(i, i + 0x8000))
    }
    return { png: c.toDataURL('image/png').split(',')[1], rgba: btoa(binary) }
  }
}

/** 写 .ico：256px 用 PNG，其余用 32 位 BMP（兼容 NSIS 与资源编辑工具） */
const buildIco = (images) => {
  const entries = images.map(({ size, png, rgba }) => {
    if (size >= 256) {
      return { size, data: png }
    }
    const maskRow = Math.ceil(size / 32) * 4
    const header = Buffer.alloc(40)
    header.writeUInt32LE(40, 0)
    header.writeInt32LE(size, 4)
    header.writeInt32LE(size * 2, 8)
    header.writeUInt16LE(1, 12)
    header.writeUInt16LE(32, 14)
    header.writeUInt32LE(size * size * 4 + maskRow * size, 20)
    const pixels = Buffer.alloc(size * size * 4)
    const mask = Buffer.alloc(maskRow * size)
    for (let y = 0; y < size; y++) {
      const row = size - 1 - y // BMP 自下而上
      for (let x = 0; x < size; x++) {
        const from = (y * size + x) * 4
        const to = (row * size + x) * 4
        pixels[to] = rgba[from + 2]
        pixels[to + 1] = rgba[from + 1]
        pixels[to + 2] = rgba[from]
        pixels[to + 3] = rgba[from + 3]
        if (rgba[from + 3] === 0) {
          mask[row * maskRow + (x >> 3)] |= 0x80 >> (x & 7)
        }
      }
    }
    return { size, data: Buffer.concat([header, pixels, mask]) }
  })
  const dir = Buffer.alloc(6 + entries.length * 16)
  dir.writeUInt16LE(0, 0)
  dir.writeUInt16LE(1, 2)
  dir.writeUInt16LE(entries.length, 4)
  let offset = dir.length
  entries.forEach(({ size, data }, index) => {
    const at = 6 + index * 16
    dir.writeUInt8(size >= 256 ? 0 : size, at)
    dir.writeUInt8(size >= 256 ? 0 : size, at + 1)
    dir.writeUInt8(0, at + 2)
    dir.writeUInt8(0, at + 3)
    dir.writeUInt16LE(1, at + 4)
    dir.writeUInt16LE(32, at + 6)
    dir.writeUInt32LE(data.length, at + 8)
    dir.writeUInt32LE(offset, at + 12)
    offset += data.length
  })
  return Buffer.concat([dir, ...entries.map((entry) => entry.data)])
}

/** 写 .icns：每一项都直接存 PNG（macOS 10.7 起支持） */
const buildIcns = (images) => {
  const chunks = images.map(({ type, png }) => {
    const header = Buffer.alloc(8)
    header.write(type, 0, 'ascii')
    header.writeUInt32BE(png.length + 8, 4)
    return Buffer.concat([header, png])
  })
  const header = Buffer.alloc(8)
  header.write('icns', 0, 'ascii')
  header.writeUInt32BE(8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 4)
  return Buffer.concat([header, ...chunks])
}

const write = (file, data) => {
  const target = join(ROOT, file)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data)
}

const source = readFileSync(join(ROOT, 'assets/icon-source.png'))
const browser = await chromium.launch()
const page = await browser.newPage()
await page.evaluate(pageSetup, {
  dataUrl: `data:image/png;base64,${source.toString('base64')}`,
  crops,
  radius: ROUNDED_RADIUS,
})
const render = async (crop, size, shape) => {
  const { png, rgba } = await page.evaluate(
    ([c, s, sh]) => window.renderIcon(c, s, sh),
    [crop, size, shape]
  )
  return { size, png: Buffer.from(png, 'base64'), rgba: Buffer.from(rgba, 'base64') }
}

for (const [file, crop, size, shape] of outputs) {
  write(file, (await render(crop, size, shape)).png)
  console.log(`${file} (${size}px, ${crop})`)
}

const icoImages = []
for (const size of icoSizes) {
  icoImages.push(await render(pickCrop(size), size, 'rounded'))
}
write('desktop/resources/icon.ico', buildIco(icoImages))
console.log(`desktop/resources/icon.ico (${icoSizes.join(', ')})`)

const icnsImages = []
for (const [type, size] of icnsEntries) {
  const png = await page.evaluate(([c, s]) => window.renderMacIcon(c, s), [pickCrop(size), size])
  icnsImages.push({ type, png: Buffer.from(png, 'base64') })
}
write('desktop/resources/icon.icns', buildIcns(icnsImages))
console.log(`desktop/resources/icon.icns (${icnsEntries.map(([type, size]) => `${type} ${size}px`).join(', ')})`)

await browser.close()
