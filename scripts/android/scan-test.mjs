// 安卓「扫码配对」测试（在已安装「下一版本测试包」的模拟器上运行，测试包打开了 WebView 调试；
// 模拟器后置摄像头用模拟画面 -camera-back emulated）：
//   1. 手机界面点「扫码配对」，在应用里打开相机取景，系统先问相机权限
//   2. 第一次点「不允许」：应用提示没有相机权限，留下「扫码配对」「从相册选」「输入配对码」
//   3. 再点「扫码配对」，这次允许：取景画面在播放，没有报错
//   4. 关掉对话框后相机关闭
// 用法：node scripts/android/scan-test.mjs <临时输出目录>
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const { _android } = require('playwright')

const PKG = 'com.dafeiyu.app'
const CAMERA = 'android.permission.CAMERA'
const out = process.argv[2] ?? 'android-scan-test'
mkdirSync(out, { recursive: true })

const adb = (...args) =>
  execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).replace(/\r/g, '')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const screenshot = (name) => {
  try {
    writeFileSync(
      join(out, name),
      execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 })
    )
  } catch (error) {
    console.log(`ℹ︎ 截图失败：${error.message.split('\n')[0]}`)
  }
}

const dumpUi = (label) => {
  try {
    adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml')
    const xml = adb('shell', 'cat', '/sdcard/ui.xml')
    writeFileSync(join(out, `scan-${label}.xml`), xml)
    return xml
  } catch {
    return ''
  }
}

/** 等系统权限框里出现某个按钮，点它 */
const tapPermissionButton = async (id, label) => {
  const pattern = new RegExp(`resource-id="com\\.android\\.permissioncontroller:id/${id}"`)
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    const xml = dumpUi(label)
    const node = xml.split('<node ').find((item) => pattern.test(item))
    const bounds = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
    if (bounds) {
      const [x1, y1, x2, y2] = bounds.slice(1).map(Number)
      screenshot(`scan-${label}.png`)
      adb(
        'shell',
        'input',
        'tap',
        String(Math.round((x1 + x2) / 2)),
        String(Math.round((y1 + y2) / 2))
      )
      return
    }
    await sleep(700)
  }
  throw new Error(`${label}：没等到系统权限框里的 ${id}`)
}

const cameraGranted = () =>
  /android\.permission\.CAMERA: granted=true/.test(adb('shell', 'dumpsys', 'package', PKG))

// 从没问过相机权限的状态开始（覆盖安装时可能留着上次测试的授权）
for (const command of [
  ['shell', 'pm', 'revoke', PKG, CAMERA],
  ['shell', 'pm', 'clear-permission-flags', PKG, CAMERA, 'user-set', 'user-fixed'],
]) {
  try {
    adb(...command)
  } catch {
    // 没授权过、或者系统不支持这个命令时忽略
  }
}
assert.ok(!cameraGranted(), '开始测试前相机权限应该是没授权的')

adb('logcat', '-c')
adb('shell', 'am', 'force-stop', PKG)
adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`)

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
    localStorage.setItem('dafeiyu:app-mode', 'dsh')
  })
  await page.reload()
  await page.waitForSelector('[data-testid="remote-dsh"]', { timeout: 30000 })
  // 等开屏层淡出，之后截图才看得到界面
  await sleep(2500)
  // 记下打开过的摄像头，最后检查都关掉了
  await page.evaluate(() => {
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    window.__cameras = []
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await getUserMedia(constraints)
      window.__cameras.push(stream)
      return stream
    }
  })

  // 点「扫码配对」：系统问相机权限，先不允许
  await page.click('[data-testid="remote-pair-open"]')
  await page.waitForSelector('[data-testid="remote-scanner"]', { timeout: 10000 })
  await tapPermissionButton('permission_deny_button', 'permission-deny')
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="remote-pair-error"]')
        ?.textContent.includes('没有相机权限'),
    null,
    { timeout: 15000 }
  )
  await page.waitForSelector('[data-testid="remote-pair-scan"]')
  await page.waitForSelector('[data-testid="remote-pair-code-toggle"]')
  await sleep(500)
  screenshot('scan-denied.png')
  console.log(`✓ 不允许相机权限：${await page.textContent('[data-testid="remote-pair-error"]')}`)

  // 再点「扫码配对」，这次允许：应用里出现取景画面
  await page.click('[data-testid="remote-pair-scan"]')
  await tapPermissionButton('permission_allow_foreground_only_button', 'permission-allow')
  await page.waitForFunction(
    () => document.querySelector('[data-testid="remote-scanner"] video')?.videoWidth > 0,
    null,
    {
      timeout: 20000,
    }
  )
  assert.ok(cameraGranted(), '允许后应用拿到了相机权限')
  const size = await page.evaluate(() => {
    const video = document.querySelector('[data-testid="remote-scanner"] video')
    return `${video.videoWidth}×${video.videoHeight}`
  })
  assert.equal(
    await page.locator('[data-testid="remote-pair-error"]').count(),
    0,
    '取景时不应该有报错'
  )
  // 取景画面在动：隔一会儿 currentTime 变大
  const before = await page.evaluate(
    () => document.querySelector('[data-testid="remote-scanner"] video').currentTime
  )
  await sleep(1500)
  const after = await page.evaluate(
    () => document.querySelector('[data-testid="remote-scanner"] video').currentTime
  )
  assert.ok(after > before, `取景画面没有在播放（${before} → ${after}）`)
  screenshot('scan-live.png')
  console.log(`✓ 允许后在应用里打开了相机取景（${size}），没有跳到系统相机`)
  const resumed = adb('shell', 'dumpsys', 'activity', 'activities')
    .split('\n')
    .find((line) => /topResumedActivity=|mResumedActivity:|ResumedActivity:/.test(line))
  assert.ok(resumed?.includes(PKG), `取景时前台应该还是大肥鱼：${resumed?.trim()}`)

  // 关掉对话框：相机关闭
  await page.click('[role="dialog"] button[aria-label="关闭"]')
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="remote-scanner"]'),
    null,
    { timeout: 5000 }
  )
  const ended = await page.evaluate(
    () =>
      window.__cameras.length > 0 &&
      window.__cameras.every((stream) =>
        stream.getTracks().every((track) => track.readyState === 'ended')
      )
  )
  assert.ok(ended, '关掉对话框后相机应该关闭')
  console.log('✓ 关掉对话框后相机已关闭')
  // 切回对话模式，后面的附件菜单测试从对话开始
  await page.evaluate(() => localStorage.setItem('dafeiyu:app-mode', 'chat'))

  const logcat = adb('logcat', '-d', 'AndroidRuntime:E', '*:S')
  writeFileSync(join(out, 'scan-logcat.txt'), logcat)
  assert.ok(!/FATAL EXCEPTION[\s\S]{0,400}com\.dafeiyu\.app/.test(logcat), '应用崩溃，见 logcat')
  assert.deepEqual(failures, [])
  console.log('✓ 安卓扫码配对测试通过')
} catch (error) {
  try {
    screenshot('scan-failure.png')
    const logcat = adb('logcat', '-d', '-t', '4000')
    console.log('---- logcat ----')
    console.log(
      logcat
        .split('\n')
        .filter((line) => /dafeiyu|chromium|AndroidRuntime|Capacitor|permission|camera/i.test(line))
        .slice(-80)
        .join('\n')
    )
    const xml = dumpUi('failure')
    console.log('---- 界面文字 ----')
    console.log(
      [...xml.matchAll(/(?:text|content-desc)="([^"]+)"/g)]
        .map((match) => match[1])
        .slice(0, 40)
        .join(' | ')
    )
  } catch (diagnosticError) {
    console.log(`ℹ︎ 诊断信息收集失败：${diagnosticError.message.split('\n')[0]}`)
  }
  throw error
} finally {
  await device.close().catch(() => {})
}
