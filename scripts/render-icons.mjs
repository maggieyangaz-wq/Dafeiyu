// 从 assets/icon.svg 生成各端图标（需要 Playwright Chromium）：
//   node scripts/render-icons.mjs
// 产物会提交到仓库，CI 不需要重新生成。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { ROOT } from './lib/version.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const svg = readFileSync(join(ROOT, 'assets/icon.svg'), 'utf8')
const defs = svg.slice(svg.indexOf('<defs>'), svg.indexOf('</defs>') + '</defs>'.length)
const deco = svg.slice(svg.indexOf('<!-- 水波 -->'), svg.indexOf('<!-- 尾巴 -->'))
const bubbles = svg.slice(svg.indexOf('<!-- 气泡 -->'), svg.indexOf('<!-- 尾巴 -->'))
const fish = svg.slice(svg.indexOf('<!-- 尾巴 -->'), svg.lastIndexOf('</svg>'))
const bgFill = '<rect width="512" height="512" fill="url(#bg)"/>'

/** 不同形状的背景与鱼的缩放（安全区） */
const variants = {
  rounded: () => svg,
  square: () =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${defs}${bgFill}${deco}${fish}</svg>`,
  circle: () =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${defs}<circle cx="256" cy="256" r="256" fill="url(#bg)"/><g transform="translate(25.6 25.6) scale(0.9)">${bubbles}${fish}</g></svg>`,
  maskable: () =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${defs}${bgFill}<g transform="translate(51.2 51.2) scale(0.8)">${bubbles}${fish}</g></svg>`,
  // 安卓自适应图标前景：108dp 画布，内容放在中间 66% 安全区
  foreground: () =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${defs}<g transform="translate(87 87) scale(0.66)">${fish}</g></svg>`,
}

const outputs = [
  ['public/icons/icon-192.png', 'rounded', 192],
  ['public/icons/icon-512.png', 'rounded', 512],
  ['public/icons/maskable-512.png', 'maskable', 512],
  ['public/icons/apple-touch-icon.png', 'square', 180],
  ['public/icons/favicon-64.png', 'rounded', 64],
  ['desktop/resources/icon.png', 'rounded', 512],
  ['desktop/resources/icon-256.png', 'rounded', 256],
]
const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 }
for (const [density, scale] of Object.entries(densities)) {
  const res = `android/app/src/main/res/mipmap-${density}`
  outputs.push([`${res}/ic_launcher.png`, 'rounded', Math.round(48 * scale)])
  outputs.push([`${res}/ic_launcher_round.png`, 'circle', Math.round(48 * scale)])
  outputs.push([`${res}/ic_launcher_foreground.png`, 'foreground', Math.round(108 * scale)])
}

// 启动图：渐变背景居中放置小鱼（安卓 12 以下使用；12 及以上由系统按自适应图标绘制）
const splashSizes = {
  drawable: [480, 320],
  'drawable-land-mdpi': [480, 320],
  'drawable-land-hdpi': [800, 480],
  'drawable-land-xhdpi': [1280, 720],
  'drawable-land-xxhdpi': [1600, 960],
  'drawable-land-xxxhdpi': [1920, 1280],
  'drawable-port-mdpi': [320, 480],
  'drawable-port-hdpi': [480, 800],
  'drawable-port-xhdpi': [720, 1280],
  'drawable-port-xxhdpi': [960, 1600],
  'drawable-port-xxxhdpi': [1280, 1920],
}
const splash = (width, height) => {
  const size = Math.min(width, height) * 0.42
  const scale = size / 512
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${defs.replace('x2="0" y2="1"', 'x2="0" y2="1" gradientUnits="objectBoundingBox"')}<rect width="${width}" height="${height}" fill="url(#bg)"/><g transform="translate(${(width - size) / 2} ${(height - size) / 2}) scale(${scale})">${fish}</g></svg>`
}

const browser = await chromium.launch()
const page = await browser.newPage()
for (const [file, variant, size] of outputs) {
  const markup = variants[variant]().replace('<svg ', `<svg width="${size}" height="${size}" `)
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${markup}</body></html>`
  )
  const png = await page.locator('svg').screenshot({ omitBackground: true })
  const target = join(ROOT, file)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, png)
  console.log(`${file} (${size}px)`)
}
for (const [dir, [width, height]] of Object.entries(splashSizes)) {
  await page.setViewportSize({ width, height })
  await page.setContent(
    `<html><body style="margin:0">${splash(width, height)}</body></html>`
  )
  const png = await page.locator('svg').screenshot()
  writeFileSync(join(ROOT, `android/app/src/main/res/${dir}/splash.png`), png)
  console.log(`${dir}/splash.png (${width}x${height})`)
}
writeFileSync(join(ROOT, 'public/icons/favicon.svg'), svg)
await browser.close()
