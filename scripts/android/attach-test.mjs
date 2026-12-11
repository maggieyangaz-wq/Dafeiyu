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
import { checkSiderBottomAlign } from '../tests/lib/sider-align.mjs'

const require = createRequire(import.meta.url)
const { _android } = require('playwright')

const PKG = 'com.dafeiyu.app'
const out = process.argv[2] ?? 'android-attach-test'
mkdirSync(out, { recursive: true })

const adb = (...args) =>
  execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).replace(/\r/g, '')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const screenshot = (name) => {
  try {
    writeFileSync(join(out, name), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 }))
  } catch (error) {
    console.log(`ℹ︎ 截图失败：${error.message.split('\n')[0]}`)
  }
}

/** 任务栈概况，排查时打印 */
const taskSummary = () =>
  adb('shell', 'dumpsys', 'activity', 'activities')
    .split('\n')
    .filter((line) => /^\s*(\* Task\{|\* Hist|ResumedActivity|topResumedActivity|mFocusedApp)/.test(line))
    .slice(0, 20)
    .map((line) => line.trim())
    .join('\n')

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

/**
 * 按返回键直到回到应用。每按一次都等前台真的换了再看：相机关闭得慢，
 * 没等到就再按一次会落到应用自己身上，把应用退到后台。
 */
const backToApp = async (label) => {
  for (let attempt = 0; attempt < 4; attempt++) {
    const before = resumedActivity()
    if (before.startsWith(PKG)) {
      return
    }
    console.log(`  [${label}] 按返回键前：\n${taskSummary().replace(/^/gm, '    ')}`)
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    const deadline = Date.now() + 8000
    while (Date.now() < deadline && resumedActivity() === before) {
      await sleep(400)
    }
    await sleep(500)
    console.log(`  [${label}] 按返回键后前台：${resumedActivity()}`)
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

// 系统相机应用自己要的权限先给上，相当于用户以前用过相机；不然第一次打开会先弹权限框
for (const permission of ['CAMERA', 'RECORD_AUDIO', 'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION']) {
  try {
    adb('shell', 'pm', 'grant', 'com.android.camera2', `android.permission.${permission}`)
  } catch {
    // 相机应用没有声明这个权限时忽略
  }
}

// 应用声明了相机权限（扫码配对要用），拍照前 Capacitor 会先问；这里当作用户已经允许过
try {
  adb('shell', 'pm', 'grant', PKG, 'android.permission.CAMERA')
} catch (error) {
  console.log(`ℹ︎ 授予应用相机权限失败：${error.message.split('\n')[0]}`)
}

adb('logcat', '-c')
adb('shell', 'am', 'force-stop', PKG)
adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`)

// 通过 adb 连上应用 WebView 的调试接口。不能用 connectOverCDP：WebView 不支持其中的浏览器上下文命令
const [device] = await _android.devices({ omitDriverInstall: true })
assert.ok(device, '找不到模拟器')
const failures = []
try {
  const webView = await device.webView({ pkg: PKG }, { timeout: 30000 })
  const page = await webView.page()
  await page.waitForURL(/^https:\/\/localhost\//, { timeout: 30000 })
  page.on('pageerror', (error) => failures.push(`pageerror: ${error.message}`))
  await page.evaluate(() => {
    localStorage.setItem('dafeiyu:api-key', 'sk-test')
    localStorage.setItem('dafeiyu:locale', 'zh-CN')
    // 从对话模式开始（前面的扫码测试把应用切到了 DSH 引擎页）
    localStorage.setItem('dafeiyu:app-mode', 'chat')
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
      // 手机上侧边栏铺满整个屏幕，不露出右边的对话页
      const sider = await page.getByRole('tablist').first().evaluate((element) => {
        const rect = element.parentElement.getBoundingClientRect()
        return { left: rect.left, right: rect.right, width: innerWidth }
      })
      assert.ok(
        Math.abs(sider.left) < 1 && Math.abs(sider.right - sider.width) < 1,
        `侧边栏没有铺满屏幕：${sider.left}–${sider.right} / ${sider.width}`,
      )
      // 安卓真实字体下，底部余额的金额行和「设置」在同一高度
      await checkSiderBottomAlign(page, 'android')
      await page.getByRole('tab', { name: '智能体' }).click()
      // 点右上角的收起按钮收起侧边栏
      await page.getByRole('button', { name: '收起边栏' }).click()
      await page.waitForSelector('text=交给大肥鱼智能体', { timeout: 10000 })
      await sleep(800)
    }
    const menu = await openMenu()
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['拍照', '照片', '文件'])
    screenshot(`attach-${mode}-menu.png`)
    console.log(`✓ ${mode}：点回形针弹出 拍照 / 照片 / 文件`)

    // 拍照 → 相机（首次打开相机可能先弹权限框）
    await page.getByRole('menuitem', { name: '拍照' }).click()
    const camera = await waitForActivity((name) => name && !name.startsWith(PKG), `${mode} 拍照`)
    console.log(`  拍照 → ${camera}`)
    assert.match(camera, /camera/i, `${mode} 拍照打开的不是相机：${camera}`)
    if (mode === 'chat') {
      // 真的拍一张：按快门，再点「完成」，照片要作为附件出现在输入框里
      await sleep(4000)
      tapNode(dumpUi('camera'), /resource-id="com\.android\.camera2:id\/shutter_button"/, '快门')
      await sleep(4000)
      tapNode(dumpUi('camera-review'), /resource-id="com\.android\.camera2:id\/done_button"/, '完成')
      await waitForActivity((name) => name.startsWith(PKG), `${mode} 拍完返回应用`)
      await page.waitForSelector('img[alt^="JPEG_"]', { timeout: 15000 })
      console.log('  ✓ 拍的照片已作为附件加入输入框')
      screenshot('attach-chat-camera-added.png')
    } else {
      await backToApp(`${mode} 拍照`)
    }

    // 照片 → 系统照片选择器
    const imagesBefore = await page.locator('img[alt]').count()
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
      // 输入框里多出一张图片附件（前面拍的照片已经在里面了，所以按数量判断）
      await page.waitForFunction((count) => document.querySelectorAll('img[alt]').length > count, imagesBefore, {
        timeout: 15000,
      })
      console.log('  ✓ 选中的照片已作为附件加入输入框')
      screenshot('attach-chat-photo-added.png')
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

  const logcat = adb('logcat', '-d', 'DafeiyuAttach:I', 'AndroidRuntime:E', '*:S')
  writeFileSync(join(out, 'attach-logcat.txt'), logcat)
  assert.ok(logcat.includes('DafeiyuAttach: photo picker opened'), 'logcat 里没有 photo picker opened')
  assert.ok(!/FATAL EXCEPTION[\s\S]{0,400}com\.dafeiyu\.app/.test(logcat), '应用崩溃，见 logcat')
  assert.deepEqual(failures, [])
  console.log('✓ 安卓附件菜单测试通过')
} catch (error) {
  try {
    screenshot('attach-failure.png')
    console.log('---- 任务栈 ----')
    console.log(taskSummary())
    const logcat = adb('logcat', '-d', '-t', '4000')
    console.log('---- logcat ----')
    console.log(
      logcat
        .split('\n')
        .filter((line) =>
          /dafeiyu|DafeiyuAttach|chromium|AndroidRuntime|Capacitor|FileChooser|ActivityTaskManager|ActivityManager|camera/i.test(line)
        )
        .slice(-80)
        .join('\n')
    )
    const xml = dumpUi('failure')
    console.log('---- 界面文字 ----')
    console.log([...xml.matchAll(/(?:text|content-desc)="([^"]+)"/g)].map((match) => match[1]).slice(0, 40).join(' | '))
  } catch (diagnosticError) {
    console.log(`ℹ︎ 诊断信息收集失败：${diagnosticError.message.split('\n')[0]}`)
  }
  throw error
} finally {
  await device.close().catch(() => {})
}
