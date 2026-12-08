// 安卓附件菜单测试（在已安装「下一版本测试包」的模拟器上运行，测试包打开了 WebView 调试）：
//   1. 通过 WebView 调试接口打开应用页面，填入测试用 API Key
//   2. 对话和智能体里点回形针，都要弹出「拍照 / 照片 / 文件」
//   3. 拍照打开相机，照片打开系统照片选择器，文件打开文件管理器；返回后回到应用
//   4. 在照片选择器里选一张图片，应用里要出现这张图片的附件
// 用法：node scripts/android/attach-test.mjs <临时输出目录>
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const PKG = 'com.dafeiyu.app'
const PORT = 9333
const out = process.argv[2] ?? 'android-attach-test'
mkdirSync(out, { recursive: true })

const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8' }).replace(/\r/g, '')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 当前在前台的 Activity，例如 com.dafeiyu.app/.MainActivity */
const resumedActivity = () => {
  const dump = adb('shell', 'dumpsys', 'activity', 'activities')
  const line = dump.split('\n').find((item) => /topResumedActivity=|mResumedActivity:|ResumedActivity:/.test(item))
  return line?.match(/\{[^ ]+ [^ ]+ ([^ }]+)/)?.[1] ?? ''
}

const waitForActivity = async (test, label, timeout = 15000) => {
  const deadline = Date.now() + timeout
  let current = ''
  while (Date.now() < deadline) {
    current = resumedActivity()
    if (test(current)) {
      return current
    }
    await sleep(500)
  }
  dumpUi(`${label}-timeout`)
  throw new Error(`${label}：等待超时，当前前台是 ${current || '（未知）'}`)
}

const dumpUi = (label) => {
  try {
    adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml')
    const xml = adb('shell', 'cat', '/sdcard/ui.xml')
    writeFileSync(join(out, `attach-${label}.xml`), xml)
    return xml
  } catch {
    return ''
  }
}

/** 按返回键直到回到应用 */
const backToApp = async (label) => {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (resumedActivity().startsWith(PKG)) {
      return
    }
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await sleep(1500)
  }
  await waitForActivity((name) => name.startsWith(PKG), `${label} 返回应用`)
}

/** 在界面树里找节点并点它的中心 */
const tapNode = (xml, pattern, label) => {
  const node = xml.split('<node ').find((item) => pattern.test(item))
  const bounds = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
  if (!bounds) {
    throw new Error(`${label}：界面上找不到 ${pattern}`)
  }
  const [x1, y1, x2, y2] = bounds.slice(1).map(Number)
  adb('shell', 'input', 'tap', String(Math.round((x1 + x2) / 2)), String(Math.round((y1 + y2) / 2)))
}

// 放一张测试图片进相册，照片选择器里才有东西可选：96×96 的纯色 PNG
const chunk = (type, data) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}
const SIZE = 96
const header = Buffer.alloc(13)
header.writeUInt32BE(SIZE, 0)
header.writeUInt32BE(SIZE, 4)
header.set([8, 2, 0, 0, 0], 8)
const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(SIZE * 3, Buffer.from([0x3b, 0x82, 0xf6]))])
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: SIZE }, () => row)))),
  chunk('IEND', Buffer.alloc(0)),
])
const localPng = join(out, 'dafeiyu-attach-test.png')
writeFileSync(localPng, PNG)
adb('push', localPng, '/sdcard/Pictures/dafeiyu-attach-test.png')
for (const scan of [
  ['shell', 'content', 'call', '--uri', 'content://media', '--method', 'scan_volume', '--arg', 'external_primary'],
  ['shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file:///sdcard/Pictures/dafeiyu-attach-test.png'],
]) {
  try {
    adb(...scan)
  } catch (error) {
    console.log(`ℹ︎ 媒体扫描命令失败（忽略）：${error.message.split('\n')[0]}`)
  }
}

adb('logcat', '-c')
adb('shell', 'am', 'force-stop', PKG)
adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`)

// 找到应用 WebView 的调试端口
let socket = ''
for (let attempt = 0; attempt < 30 && !socket; attempt++) {
  await sleep(1000)
  const pid = adb('shell', 'pidof', PKG).trim()
  const sockets = adb('shell', 'cat', '/proc/net/unix')
  socket = pid && sockets.match(new RegExp(`@(webview_devtools_remote_${pid})\\b`))?.[1]
}
assert.ok(socket, '找不到应用 WebView 的调试端口（测试包需要打开 webContentsDebuggingEnabled）')
adb('forward', `tcp:${PORT}`, `localabstract:${socket}`)

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
const failures = []
try {
  let page
  for (let attempt = 0; attempt < 20 && !page; attempt++) {
    page = browser.contexts().flatMap((context) => context.pages()).find((item) => item.url().startsWith('https://localhost'))
    if (!page) {
      await sleep(1000)
    }
  }
  assert.ok(page, '没有找到应用页面')
  page.on('pageerror', (error) => failures.push(`pageerror: ${error.message}`))
  await page.evaluate(() => {
    localStorage.setItem('dafeiyu:api-key', 'sk-test')
    localStorage.setItem('dafeiyu:locale', 'zh-CN')
  })
  await page.reload()
  await page.waitForSelector('textarea', { timeout: 30000 })
  // 等开屏层淡出，之后截图才看得到界面
  await sleep(2500)

  const attach = page.getByRole('button', { name: '上传文件' })
  const openMenu = async () => {
    await attach.click()
    const menu = page.getByRole('menu')
    await menu.waitFor({ timeout: 5000 })
    return menu
  }

  for (const mode of ['chat', 'agent']) {
    if (mode === 'agent') {
      await page.getByRole('button', { name: '打开边栏' }).click()
      await page.getByRole('tab', { name: '智能体' }).click()
      // 点侧边栏右边的遮罩收起侧边栏
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
      await page.mouse.click(viewport.width - 20, viewport.height / 2)
      await page.waitForSelector('text=交给大肥鱼智能体', { timeout: 10000 })
      await sleep(800)
    }
    const menu = await openMenu()
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['拍照', '照片', '文件'])
    writeFileSync(join(out, `attach-${mode}-menu.png`), execFileSync('adb', ['exec-out', 'screencap', '-p']))
    console.log(`✓ ${mode}：点回形针弹出 拍照 / 照片 / 文件`)

    // 拍照 → 相机（首次打开相机可能先弹权限框）
    await page.getByRole('menuitem', { name: '拍照' }).click()
    const camera = await waitForActivity((name) => name && !name.startsWith(PKG), `${mode} 拍照`)
    console.log(`  拍照 → ${camera}`)
    assert.ok(!/documentsui/i.test(camera), `${mode} 拍照打开的是文件管理器，不是相机：${camera}`)
    await backToApp(`${mode} 拍照`)

    // 照片 → 系统照片选择器
    await (await openMenu()).getByRole('menuitem', { name: '照片' }).click()
    const photos = await waitForActivity((name) => name && !name.startsWith(PKG), `${mode} 照片`)
    console.log(`  照片 → ${photos}`)
    assert.match(photos, /media|photopicker/i, `${mode} 照片打开的不是系统照片选择器：${photos}`)
    if (mode === 'chat') {
      // 选中测试图片并确认，应用里要出现这张图片的附件
      await sleep(2500)
      let xml = dumpUi('photopicker')
      // 网格里的照片：说明文字形如「Photo taken on …」，或缩略图控件 id 为 icon_thumbnail
      tapNode(xml, /content-desc="[^"]*(Photo taken|拍摄于|拍摄时间)[^"]*"|resource-id="[^"]*:id\/icon_thumbnail"/, '选择照片')
      await sleep(1500)
      xml = dumpUi('photopicker-selected')
      tapNode(xml, /text="(Add|添加|完成|Done)[^"]*"/, '确认选择')
      await waitForActivity((name) => name.startsWith(PKG), `${mode} 选完照片返回应用`)
      await page.waitForSelector('img[alt$=".png"], img[alt$=".jpg"]', { timeout: 15000 })
      console.log('  ✓ 选中的照片已作为附件加入输入框')
      writeFileSync(join(out, 'attach-chat-photo-added.png'), execFileSync('adb', ['exec-out', 'screencap', '-p']))
    } else {
      await backToApp(`${mode} 照片`)
    }

    // 文件 → 文件管理器
    await (await openMenu()).getByRole('menuitem', { name: '文件' }).click()
    const files = await waitForActivity((name) => name && !name.startsWith(PKG), `${mode} 文件`)
    console.log(`  文件 → ${files}`)
    assert.match(files, /documentsui/i, `${mode} 文件打开的不是文件管理器：${files}`)
    await backToApp(`${mode} 文件`)
    // 取消选择后还能再次打开菜单（WebView 收到了取消的回调）
    await (await openMenu()).getByRole('menuitem', { name: '文件' }).waitFor()
    await page.keyboard.press('Escape')
    console.log(`✓ ${mode}：三个选项都打开了对应的系统界面`)
  }

  const logcat = adb('logcat', '-d')
  writeFileSync(join(out, 'attach-logcat.txt'), logcat)
  assert.ok(logcat.includes('DafeiyuAttach: photo picker opened'), 'logcat 里没有 photo picker opened')
  assert.ok(!/FATAL EXCEPTION[\s\S]{0,400}com\.dafeiyu\.app/.test(logcat), '应用崩溃，见 logcat')
  assert.deepEqual(failures, [])
  console.log('✓ 安卓附件菜单测试通过')
} catch (error) {
  try {
    writeFileSync(join(out, 'attach-failure.png'), execFileSync('adb', ['exec-out', 'screencap', '-p']))
    const logcat = adb('logcat', '-d')
    console.log('---- logcat ----')
    console.log(
      logcat
        .split('\n')
        .filter((line) => /dafeiyu|DafeiyuAttach|chromium|AndroidRuntime|Capacitor|FileChooser/i.test(line))
        .slice(-60)
        .join('\n')
    )
    const xml = dumpUi('failure')
    console.log('---- 界面文字 ----')
    console.log([...xml.matchAll(/(?:text|content-desc)="([^"]+)"/g)].map((match) => match[1]).slice(0, 40).join(' | '))
  } catch {
    // 诊断信息尽力而为
  }
  throw error
} finally {
  await browser.close().catch(() => {})
  adb('forward', '--remove', `tcp:${PORT}`)
}
