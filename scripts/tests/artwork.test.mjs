// 小鲸鱼女仆配图与开屏图的静态检查：文件齐全、体积不超标、开屏动画视频格式正确、iPhone 开屏图尺寸与 media 一致、
// 安卓与 Windows 不打包 iPhone 开屏图、安卓原生开屏层读取的文件存在。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from '../lib/version.mjs'
import { IPHONE_SCREENS, startupImageName, startupMedia } from '../lib/ios-startup.mjs'
import { isDesktopWebFile } from '../lib/desktop-web.mjs'

const read = (file) => readFileSync(join(ROOT, file), 'utf8')

/** 读取 JPEG 的像素尺寸（SOF 段） */
const jpegSize = (file) => {
  const data = readFileSync(file)
  assert.equal(data.readUInt16BE(0), 0xffd8, `${file} 不是 JPEG`)
  let offset = 2
  while (offset < data.length) {
    const marker = data.readUInt16BE(offset)
    const length = data.readUInt16BE(offset + 2)
    if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) {
      return { height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7) }
    }
    offset += 2 + length
  }
  throw new Error(`${file} 中没有找到 SOF 段`)
}

const ARTWORK = {
  'splash.webp': 250,
  'splash-landscape.webp': 300,
  'home-card.webp': 160,
  'welcome.webp': 160,
  'avatar.webp': 40,
  'success.webp': 80,
  'waiting.webp': 80,
}

test('应用内配图齐全且体积不超标', () => {
  let total = 0
  for (const [name, maxKb] of Object.entries(ARTWORK)) {
    const file = join(ROOT, 'public/artwork', name)
    assert.ok(existsSync(file), `缺少 public/artwork/${name}`)
    const size = statSync(file).size
    assert.ok(
      size <= maxKb * 1024,
      `public/artwork/${name} 为 ${Math.round(size / 1024)} KB，超过 ${maxKb} KB`
    )
    assert.equal(readFileSync(file).subarray(8, 12).toString('latin1'), 'WEBP', `${name} 不是 WebP`)
    total += size
  }
  // apk 与 Windows 安装包都会带上这些图
  assert.ok(total <= 900 * 1024, `应用内配图共 ${Math.round(total / 1024)} KB，超过 900 KB`)
})

/** MP4 顶层 box 的类型（按出现顺序） */
const mp4Boxes = (data) => {
  const top = []
  for (let offset = 0; offset + 8 <= data.length; ) {
    const size = data.readUInt32BE(offset)
    top.push(data.subarray(offset + 4, offset + 8).toString('latin1'))
    if (size < 8) {
      break
    }
    offset += size
  }
  return top
}

test('开屏动画视频：H.264 MP4、没有声音、可边下边播、体积不超标', () => {
  for (const name of ['splash.mp4', 'splash-landscape.mp4']) {
    const file = join(ROOT, 'public/artwork', name)
    assert.ok(existsSync(file), `缺少 public/artwork/${name}`)
    const data = readFileSync(file)
    assert.ok(data.length <= 1024 * 1024, `public/artwork/${name} 超过 1 MB`)
    const boxes = mp4Boxes(data)
    assert.equal(boxes[0], 'ftyp', `${name} 不是 MP4`)
    assert.ok(
      boxes.indexOf('moov') >= 0 && boxes.indexOf('moov') < boxes.indexOf('mdat'),
      `${name} 的 moov 应在 mdat 之前`
    )
    assert.ok(data.includes('avc1'), `${name} 应为 H.264`)
    assert.ok(data.includes('vide'), `${name} 缺少视频轨`)
    assert.ok(!data.includes('soun'), `${name} 不应有音轨`)
  }
})

test('iPhone 开屏图与 index.html 中的 link 一一对应，像素尺寸与屏幕一致', () => {
  const html = read('src/index.html')
  const links = [
    ...html.matchAll(/<link rel="apple-touch-startup-image" media="([^"]+)" href="([^"]+)" \/>/g),
  ]
  assert.equal(links.length, IPHONE_SCREENS.length)
  IPHONE_SCREENS.forEach((screen, index) => {
    const [, media, href] = links[index]
    assert.equal(media, startupMedia(screen))
    assert.equal(href, `ios-startup/${startupImageName(screen)}`)
    const file = join(ROOT, 'public', href)
    assert.ok(existsSync(file), `缺少 public/${href}`)
    assert.deepEqual(jpegSize(file), {
      width: screen.width * screen.ratio,
      height: screen.height * screen.ratio,
    })
    assert.ok(statSync(file).size <= 400 * 1024, `public/${href} 超过 400 KB`)
  })
})

test('安卓 apk 与电脑端安装包、界面小更新包不打包 iPhone 开屏图', () => {
  assert.match(read('android/app/build.gradle'), /ignoreAssetsPattern = '[^']*!<dir>ios-startup'/)
  // 电脑端安装包（desktop/scripts/build.mjs）与界面小更新包（make-web-update-package.mjs）共用同一条挑选规则
  assert.match(read('desktop/scripts/build.mjs'), /filter: isDesktopWebFile/)
  assert.match(read('scripts/lib/desktop-web.mjs'), /export const desktopWebFiles/)
  for (const skipped of [
    'dist/ios-startup',
    'dist/sw.js',
    'dist/_headers',
    'C:\\dist\\ios-startup',
  ]) {
    assert.equal(isDesktopWebFile(skipped), false, skipped)
  }
  for (const kept of ['dist/index.html', 'dist/assets/app.js', 'dist/artwork/splash.webp']) {
    assert.equal(isDesktopWebFile(kept), true, kept)
  }
})

test('安卓原生开屏层读取的开屏插画存在，网页能通知它收起', () => {
  const activity = read('android/app/src/main/java/com/dafeiyu/app/MainActivity.java')
  const asset = activity.match(/SPLASH_ASSET = "public\/([^"]+)"/)?.[1]
  assert.equal(asset, 'artwork/splash.webp')
  assert.ok(existsSync(join(ROOT, 'public', asset)))
  const landscape = activity.match(/SPLASH_ASSET_LANDSCAPE = "public\/([^"]+)"/)?.[1]
  assert.equal(landscape, 'artwork/splash-landscape.webp')
  assert.ok(existsSync(join(ROOT, 'public', landscape)))
  assert.match(activity, /registerPlugin\(SplashPlugin\.class\)/)
  const plugin = read('android/app/src/main/java/com/dafeiyu/app/SplashPlugin.java')
  const name = plugin.match(/@CapacitorPlugin\(name = "([^"]+)"\)/)?.[1]
  assert.equal(name, 'DafeiyuSplash')
  assert.match(read('src/app/splash.ts'), new RegExp(`registerPlugin<.*>\\('${name}'\\)`))
  assert.match(read('src/index.html'), new RegExp(`nativePromise\\('${name}', 'hide'`))
})
