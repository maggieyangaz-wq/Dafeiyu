// 给装好的 Mac 版大肥鱼截几张图（CI 调试用）：对话页、设置 → 关于与更新、通用设置、数据存放位置。
// 用全屏截图（screencapture），能看到屏幕顶部的中文菜单栏和菜单栏右侧的大肥鱼图标。
// 用法：node scripts/macos/screenshots.mjs <Dafeiyu 可执行文件> <输出文件夹>
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const { _electron: electron } = createRequire(join(ROOT, 'package.json'))('playwright')
const [exe, out] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const userData = mkdtempSync(join(tmpdir(), 'dfy-mac-shots-'))

const env = { ...process.env }
delete env.NODE_OPTIONS
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({
  executablePath: exe,
  args: [`--user-data-dir=${userData}`, '--lang=zh-CN'],
  env,
  timeout: 60_000,
})
const page = await app.firstWindow()
await page.waitForFunction(() => Boolean(document.documentElement.dataset.dafeiyuVersion), null, {
  timeout: 30_000,
})
await page.evaluate(() => {
  localStorage.setItem('dafeiyu:locale', 'zh-CN')
  localStorage.setItem('dafeiyu:api-key', 'sk-screenshot')
  localStorage.setItem('dafeiyu:app-mode', 'chat')
})
await page.reload()
await page.waitForFunction(() => Boolean(document.documentElement.dataset.dafeiyuVersion))
await app.evaluate(({ BrowserWindow, screen }) => {
  const window = BrowserWindow.getAllWindows()[0]
  // runner 的屏幕只有 1024×768：窗口铺满可用区域，免得被裁掉
  window.setBounds(screen.getPrimaryDisplay().workArea)
  window.show()
  window.focus()
})
await page.waitForTimeout(2500)

const shot = async (name) => {
  await page.waitForTimeout(800)
  const file = join(out, `${name}.png`)
  try {
    execFileSync('screencapture', ['-x', file])
  } catch (error) {
    console.log(`screencapture failed (${error.message}); capturing the window only`)
    const image = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')
    )
    writeFileSync(file, Buffer.from(image, 'base64'))
  }
  console.log(`✓ ${file}`)
}

await shot('1-对话页')
const info = await page.evaluate(() => window.dafeiyuDesktop.getInfo())
console.log(JSON.stringify(info))
const menu = await app.evaluate(({ Menu }) =>
  Menu.getApplicationMenu()?.items.map((item) => ({
    label: item.label,
    items: item.submenu?.items.map((sub) => sub.label).filter(Boolean),
  }))
)
console.log(JSON.stringify(menu, null, 2))

await app.evaluate(({ BrowserWindow }) =>
  BrowserWindow.getAllWindows()[0].webContents.send('dfy:navigate', 'settings')
)
await page.getByText('关于与更新', { exact: true }).first().click()
await shot('2-关于与更新')
await page.getByText('通用设置', { exact: true }).first().click()
await shot('3-通用设置')
await page.getByText('数据管理', { exact: true }).first().click()
await shot('4-数据管理')
await page.keyboard.press('Escape')
await page.evaluate(() => {
  localStorage.setItem('dafeiyu:app-mode', 'dsh')
})
await page.reload()
await page.waitForFunction(() => Boolean(document.documentElement.dataset.dafeiyuVersion))
// 每次加载都会先放至少 3 秒开屏动画，等它收起再截图
await page.waitForFunction(() => !document.getElementById('dfy-splash'), null, { timeout: 20000 })
await shot('5-DSH页面')
await app.close()
