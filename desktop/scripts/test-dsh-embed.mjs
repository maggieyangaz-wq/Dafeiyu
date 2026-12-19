// 内嵌 DSH 工作台测试：启动真实的大肥鱼桌面版（Electron，Windows / Mac / Linux），用模拟的 DSH 引擎（fake-dsh-cli.mjs）验证：
//   1. 还没有 DSH 引擎时，设置里「打开大肥鱼时自动启动 DSH」不能打开；
//      其他平台额度：主进程读 DSH 里已加的第三方模型并查询，交给页面的结果里没有 Key，查完通知页面
//   2. 在 DSH 引擎页面点「启动」：不再弹出单独的窗口，页面直接换成内嵌的 DSH 工作台（顶栏有停止按钮）；
//      工作台登录（303 + SameSite=Strict Cookie）、接口、WebSocket、流式返回、SSE、上传都正常
//   3. 切到对话再回来，工作台不重新加载；「引擎与日志」与「回到工作台」
//   4. 页面里只能内嵌正在运行的 DSH，别的地址的 <webview> 会被拦下
//   5. 顶栏「停止」→ 确认后 DSH 进程结束（连同它派生的子进程，包括 detached 的），页面回到启动按钮；退出大肥鱼时也一样
//   6. 打开自动启动开关后重新打开大肥鱼：不用点就启动了 DSH（用记下的 API Key 和工作文件夹）；停在对话页时在后台启动
//   7. 没选工作文件夹时，DSH 在数据存放位置里的默认工作区（deepseek-harness/default-workspace）启动，
//      并通过 dsh web --patch 让 DSH 第一次使用时把默认工作区建在那里
//   8. 不认识 --patch 的旧版 dsh 也能启动
// 需要先构建：pnpm build && (cd desktop && npm run build)
//   node desktop/scripts/test-dsh-embed.mjs [--screenshots <dir>]
import assert from 'node:assert/strict'
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkSiderBottomAlign } from '../../scripts/tests/lib/sider-align.mjs'

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = join(DESKTOP, '..')
const requireRoot = createRequire(join(ROOT, 'package.json'))
const requireDesktop = createRequire(join(DESKTOP, 'package.json'))
const { _electron: electron } = requireRoot('playwright')
const electronPath = requireDesktop('electron')

const shotsArg = process.argv.indexOf('--screenshots')
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null
if (SHOTS) {
  mkdirSync(SHOTS, { recursive: true })
}
if (
  !existsSync(join(DESKTOP, 'dist', 'main.cjs')) ||
  !existsSync(join(DESKTOP, 'dist', 'web', 'index.html'))
) {
  console.error('请先构建：pnpm build && (cd desktop && npm run build)')
  process.exit(1)
}

const work = mkdtempSync(join(tmpdir(), 'dfy-dsh-embed-'))
const userData = join(work, 'user-data')
const workspace = join(work, 'my-project')
const infoFile = join(work, 'fake-dsh.json')
mkdirSync(userData, { recursive: true })
mkdirSync(workspace, { recursive: true })
// 工作文件夹已经在大肥鱼里选过（授权过）
writeFileSync(join(userData, 'workspace-roots.json'), JSON.stringify([workspace]))

const API_KEY = 'sk-test-dsh-embed'
const isWin = process.platform === 'win32'

/** 在默认下载位置放一份“装好的引擎”：Node.js 就用当前这个，dsh 是假的 */
const installFakeEngine = () => {
  const engine = join(userData, 'dsh-engine')
  const node = isWin ? join(engine, 'node', 'node.exe') : join(engine, 'node', 'bin', 'node')
  mkdirSync(dirname(node), { recursive: true })
  try {
    if (isWin) {
      linkSync(process.execPath, node)
    } else {
      symlinkSync(process.execPath, node)
    }
  } catch {
    copyFileSync(process.execPath, node)
  }
  writeFileSync(join(engine, 'node-version.json'), JSON.stringify({ version: process.version }))
  const pkg = join(engine, 'pkg', 'node_modules', '@deepseek-ai', 'dsh')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({
      name: '@deepseek-ai/dsh',
      version: '9.9.9-fake',
      type: 'module',
      bin: { dsh: 'bin.mjs' },
    })
  )
  const cli = pathToFileURL(join(ROOT, 'scripts', 'tests', 'lib', 'fake-dsh-cli.mjs')).href
  writeFileSync(join(pkg, 'bin.mjs'), `await import(${JSON.stringify(cli)})\n`)
}

const env = { ...process.env, FAKE_DSH_INFO: infoFile }
// Electron 不认识某些 NODE_OPTIONS（例如 --use-openssl-ca），测试环境里去掉
delete env.NODE_OPTIONS
delete env.ELECTRON_RUN_AS_NODE

const launch = async () => {
  const app = await electron.launch({
    executablePath: electronPath,
    args: [
      ...(isWin ? [] : ['--no-sandbox']),
      // 截图给人看时用 2 倍清晰度
      ...(SHOTS ? ['--force-device-scale-factor=2'] : []),
      DESKTOP,
      `--user-data-dir=${userData}`,
      '--lang=zh-CN',
    ],
    env,
    timeout: 60_000,
  })
  const page = await app.firstWindow()
  await page.waitForFunction(() => Boolean(document.documentElement.dataset.dafeiyuVersion), null, {
    timeout: 30_000,
  })
  return { app, page }
}

/** 第一次打开：中文界面、填好 API Key、选好工作文件夹，停在 DSH 引擎页面 */
const prepareStorage = async (page, mode) => {
  await page.evaluate(
    ({ apiKey, workspace, mode }) => {
      localStorage.setItem('dafeiyu:locale', 'zh-CN')
      localStorage.setItem('dafeiyu:api-key', apiKey)
      localStorage.setItem('dafeiyu:dsh-workspace', workspace)
      localStorage.setItem('dafeiyu:app-mode', mode)
    },
    { apiKey: API_KEY, workspace, mode }
  )
  await page.reload()
  await page.waitForFunction(() => Boolean(document.documentElement.dataset.dafeiyuVersion))
}

const windowCount = (app) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)

/** 内嵌工作台（<webview>）的 webContents 里执行脚本；没有时返回 undefined */
const inGuest = (app, script) =>
  app.evaluate(async ({ webContents }, code) => {
    const guest = webContents
      .getAllWebContents()
      .find((item) => item.getType() === 'webview' && !item.isDestroyed())
    return guest ? guest.executeJavaScript(code) : undefined
  }, script)

const guestCount = (app) =>
  app.evaluate(
    ({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter((item) => item.getType() === 'webview' && !item.isDestroyed()).length
  )

const waitFor = async (label, check, timeout = 30_000) => {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try {
      last = await check()
      if (last) {
        return last
      }
    } catch (error) {
      last = error
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(
    `timed out waiting for ${label} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`
  )
}

const shot = async (name, { scrollTo } = {}) => {
  if (SHOTS) {
    if (scrollTo) {
      await scrollTo.scrollIntoViewIfNeeded()
    }
    // 等开关、弹窗的动画结束
    await new Promise((resolve) => setTimeout(resolve, 400))
    // 用窗口真实的画面截图：Playwright 的页面截图里，内嵌工作台（<webview>）的画面位置可能不对
    const base64 = await app.evaluate(async ({ BrowserWindow }) => {
      const image = await BrowserWindow.getAllWindows()[0].capturePage()
      return image.toPNG().toString('base64')
    })
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(base64, 'base64'))
    console.log(`  screenshot ${name}.png`)
  }
}

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** 假 DSH 和它派生的子进程都结束了 */
const dshGone = (info) => ![info.pid, ...info.children].some(pidAlive)

const dshState = (page) =>
  page.evaluate(() => window.dafeiyuDesktop.dsh.status().then((status) => status.state))

const step = (text) => console.log(`• ${text}`)

let app
try {
  // ---------- 1. 没有引擎：自动启动开关不能打开 ----------
  step('no engine yet: auto-start switch is disabled')
  ;({ app } = await launch())
  let page = await app.firstWindow()
  await prepareStorage(page, 'dsh')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const autoSwitch = page.getByTestId('dsh-auto-start')
  await autoSwitch.waitFor()
  assert.equal(await autoSwitch.isDisabled(), true, 'switch should be disabled without an engine')
  assert.match(await page.getByText('还没有可用的 DSH 引擎').textContent(), /DSH 引擎/)
  await shot('1-settings-no-engine', { scrollTo: autoSwitch })

  // 其他平台额度：主进程读 DSH 里已加的第三方模型（数据存放位置里的 dsh-home），页面拿不到 Key
  step('quota: main process checks third-party models added in DSH, results carry no keys')
  const dshHome = join(userData, 'dsh-home')
  mkdirSync(join(dshHome, 'profiles', 'web'), { recursive: true })
  writeFileSync(
    join(dshHome, 'profiles', 'web', 'cordis.patch.yml'),
    [
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      kimi:',
      '        displayName: Kimi 开放平台',
      '        baseURL: https://api.moonshot.cn/v1',
      '        apiKeyEnv: KIMI_TEST_KEY',
      '        api: openai-completions',
      '',
    ].join('\n')
  )
  writeFileSync(
    join(dshHome, '.credentials.yaml'),
    'version: 1\nrefs:\n  KIMI_TEST_KEY: sk-kimi-embed-test\n'
  )
  // 主进程查询（Key 是假的，平台会说 Key 无效；没网时是连不上）：页面拿到的结果里没有 Key，查完会通知页面
  const result = await page.evaluate(async () => {
    const api = window.dafeiyuDesktop.quota
    const notified = new Promise((resolve) => {
      const off = api.onChange((snapshot) => {
        off()
        resolve(snapshot)
      })
    })
    const snapshot = await api.refresh()
    return { snapshot, notified: await notified, latest: await api.snapshot() }
  })
  assert.deepEqual(
    result.snapshot.items.map(({ route, displayName, provider, region }) => [route, displayName, provider, region]),
    [['kimi', 'Kimi 开放平台', 'moonshot', 'cn']]
  )
  assert.equal(result.snapshot.items[0].outcome.ok, false)
  assert.equal(JSON.stringify(result).includes('sk-kimi-embed-test'), false, 'keys stay in the main process')
  assert.deepEqual(result.notified, result.snapshot)
  assert.deepEqual(result.latest, result.snapshot)
  // 后面的步骤不去请求真的平台
  rmSync(join(dshHome, 'profiles'), { recursive: true, force: true })
  rmSync(join(dshHome, '.credentials.yaml'), { force: true })
  assert.deepEqual((await page.evaluate(() => window.dafeiyuDesktop.quota.refresh())).items, [])
  await app.close()

  // ---------- 2. 启动：页面直接换成内嵌工作台 ----------
  installFakeEngine()
  step('start DSH: the workbench opens inside the app, no extra window')
  ;({ app } = await launch())
  page = await app.firstWindow()
  const start = page.getByTestId('dsh-start')
  await start.waitFor({ timeout: 30_000 })
  await shot('2-dsh-page-before-start')
  await start.click()
  await page.getByTestId('dsh-workbench').waitFor({ state: 'visible', timeout: 60_000 })
  await page.getByTestId('dsh-stop').waitFor({ state: 'visible' })
  const info = JSON.parse(readFileSync(infoFile, 'utf8'))
  assert.equal(info.apiKey, API_KEY, 'DSH gets the API key from settings')
  assert.equal(
    realpathSync(info.cwd),
    realpathSync(workspace),
    'DSH runs in the chosen work folder'
  )
  // DSH 页面里的各种请求都在内嵌工作台里成功（登录 Cookie 与同源检查照常）
  const expected = {
    api: 'api: hello ok',
    ws: 'ws: echo:ping-from-phone [dsh.mux]',
    stream: 'stream: part1;part2;part3;part4;part5;',
    events: 'events: e1,e2,e3',
    upload: 'upload: ok 1048699',
  }
  const results = await waitFor('workbench requests', async () => {
    const got = await inGuest(
      app,
      `(() => Object.fromEntries(['api', 'ws', 'stream', 'events', 'upload'].map((id) => [id, document.getElementById(id)?.textContent])))()`
    )
    return got && Object.entries(expected).every(([key, value]) => got[key] === value) ? got : false
  })
  assert.deepEqual(results, expected)
  assert.equal(await windowCount(app), 1, 'no separate DSH window is opened')
  assert.equal(await guestCount(app), 1)
  assert.match(
    await page.getByTestId('dsh-workbench').textContent(),
    /运行中 · dsh 9\.9\.9-fake · my-project/
  )
  await waitFor(
    'loading cover gone',
    async () => (await page.getByText('正在打开 DSH 工作台').count()) === 0
  )
  await shot('3-embedded-workbench')

  // ---------- 3. 切到对话再回来：工作台不重新加载 ----------
  step('switch to chat and back: the workbench keeps its state')
  await inGuest(app, 'window.__dfyMarker = 42')
  await page.getByRole('tab', { name: '对话' }).click()
  await waitFor(
    'workbench hidden',
    async () => !(await page.getByTestId('dsh-workbench').isVisible())
  )
  // 电脑端系统字体下，侧边栏底部余额的金额行和「设置」在同一高度
  const platformName = { darwin: 'mac', win32: 'windows' }[process.platform] ?? 'linux'
  await checkSiderBottomAlign(page, platformName)
  await page.getByRole('tab', { name: 'DSH 引擎' }).click()
  await page.getByTestId('dsh-workbench').waitFor({ state: 'visible' })
  assert.equal(await inGuest(app, 'window.__dfyMarker'), 42, 'workbench was not reloaded')
  // 引擎与日志 → 回到工作台
  await page.getByTestId('dsh-details').click()
  await page.getByTestId('dsh-back').waitFor({ state: 'visible' })
  assert.match(await page.getByTestId('dsh-panel').textContent(), /fake dsh starting/)
  await shot('4-engine-and-logs')
  await page.getByTestId('dsh-back').click()
  await page.getByTestId('dsh-workbench').waitFor({ state: 'visible' })
  assert.equal(await inGuest(app, 'window.__dfyMarker'), 42)
  // 刷新按钮会重新加载工作台
  await page.getByTestId('dsh-reload').click()
  await waitFor(
    'workbench reloaded',
    async () => (await inGuest(app, 'typeof window.__dfyMarker')) === 'undefined'
  )
  await waitFor(
    'workbench back after reload',
    async () => (await inGuest(app, `document.getElementById('api')?.textContent`)) === expected.api
  )

  // ---------- 4. 只能内嵌正在运行的 DSH ----------
  step('a <webview> for any other address is blocked')
  await page.evaluate(() => {
    const view = document.createElement('webview')
    view.setAttribute('src', 'http://127.0.0.1:9/')
    view.id = 'rogue-webview'
    document.body.append(view)
  })
  await new Promise((resolve) => setTimeout(resolve, 1500))
  assert.equal(await guestCount(app), 1, 'the other webview must not attach')
  await page.evaluate(() => document.getElementById('rogue-webview')?.remove())

  // ---------- 5. 停止 ----------
  step('stop from the top bar')
  await page.getByTestId('dsh-stop').click()
  await shot('5-stop-confirm')
  await page.getByTestId('dsh-stop-confirm').click()
  await start.waitFor({ state: 'visible', timeout: 30_000 })
  assert.equal(await page.getByTestId('dsh-workbench').count(), 0)
  await waitFor('fake dsh and its child processes exited', async () => dshGone(info), 15_000)
  assert.equal(await dshState(page), 'stopped')
  await waitFor('webview removed', async () => (await guestCount(app)) === 0)
  await shot('6-stopped')

  // ---------- 6. 自动启动 ----------
  step('turn on auto-start in settings')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const autoSwitchOn = page.getByTestId('dsh-auto-start')
  await autoSwitchOn.waitFor()
  assert.equal(await autoSwitchOn.isDisabled(), false)
  await autoSwitchOn.click()
  assert.equal(await autoSwitchOn.getAttribute('aria-checked'), 'true')
  assert.equal(await page.evaluate(() => localStorage.getItem('dafeiyu:dsh-auto-start')), 'true')
  await shot('7-settings-auto-start-on', { scrollTo: autoSwitchOn })
  await app.close()

  step('reopen on the DSH page: DSH starts by itself and the workbench shows')
  rmSync(infoFile, { force: true })
  ;({ app } = await launch())
  page = await app.firstWindow()
  await page.getByTestId('dsh-workbench').waitFor({ state: 'visible', timeout: 60_000 })
  const autoInfo = JSON.parse(readFileSync(infoFile, 'utf8'))
  assert.equal(autoInfo.apiKey, API_KEY)
  assert.equal(realpathSync(autoInfo.cwd), realpathSync(workspace))
  await waitFor(
    'auto-started workbench',
    async () => (await inGuest(app, `document.getElementById('api')?.textContent`)) === expected.api
  )
  assert.equal(await windowCount(app), 1)
  await shot('8-auto-started')
  await page.getByRole('tab', { name: '对话' }).click()
  await app.close()
  await waitFor('DSH and its child processes stopped when the app quits', async () => dshGone(autoInfo), 15_000)

  step('reopen on the chat page: DSH starts in the background')
  rmSync(infoFile, { force: true })
  ;({ app } = await launch())
  page = await app.firstWindow()
  await waitFor('background start', async () => (await dshState(page)) === 'running', 60_000)
  assert.equal(await page.getByTestId('dsh-workbench').isVisible(), false, 'stays on the chat page')
  await page.getByRole('tab', { name: 'DSH 引擎' }).click()
  await page.getByTestId('dsh-workbench').waitFor({ state: 'visible' })
  await waitFor(
    'workbench ready',
    async () => (await inGuest(app, `document.getElementById('api')?.textContent`)) === expected.api
  )

  step('a page reload does not start DSH again after it was stopped')
  await page.getByTestId('dsh-stop').click()
  await page.getByTestId('dsh-stop-confirm').click()
  await page.getByTestId('dsh-start').waitFor({ state: 'visible', timeout: 30_000 })
  const backgroundInfo = JSON.parse(readFileSync(infoFile, 'utf8'))
  await waitFor('background DSH and its child processes stopped', async () => dshGone(backgroundInfo), 15_000)
  await page.reload()
  await page.waitForFunction(() => Boolean(document.documentElement.dataset.dafeiyuVersion))
  await new Promise((resolve) => setTimeout(resolve, 2000))
  assert.equal(await dshState(page), 'stopped')

  // ---------- 7. 没选工作文件夹：在数据存放位置里的 DSH 默认工作区启动 ----------
  step('no work folder chosen: DSH starts in its default workspace inside the data folder')
  const defaultDir = join(userData, 'deepseek-harness', 'default-workspace')
  await page.getByTestId('dsh-workspace-default').click()
  assert.match(
    await page.getByTestId('dsh-workspace').textContent(),
    /deepseek-harness.default-workspace.*默认 · 在数据存放位置里/
  )
  await shot('9-default-work-folder', { scrollTo: page.getByTestId('dsh-workspace') })
  rmSync(infoFile, { force: true })
  await page.getByTestId('dsh-start').click()
  await page.getByTestId('dsh-workbench').waitFor({ state: 'visible', timeout: 60_000 })
  const defaultInfo = JSON.parse(readFileSync(infoFile, 'utf8'))
  assert.equal(realpathSync(defaultInfo.cwd), realpathSync(defaultDir))
  assert.match(await page.getByTestId('dsh-workbench').textContent(), /· 默认工作区/)
  assert.equal(await page.evaluate(() => localStorage.getItem('dafeiyu:dsh-workspace')), null)
  // DSH 第一次使用时把默认工作区建在数据存放位置里：dsh web --patch 设置 documentsDirectory
  // Mac 的临时文件夹 /var 是 /private/var 的链接，Electron 给出的是真实路径：比较时都展开
  assert.deepEqual(
    [...defaultInfo.args.slice(0, 2), realpathSync(defaultInfo.args[2])],
    ['web', '--patch', realpathSync(join(userData, 'dsh-home', 'dafeiyu.cordis.patch.yml'))]
  )
  assert.match(
    defaultInfo.patch,
    /- id: workspace-controller\n  config:\n    documentsDirectory: '.+'\n/
  )
  assert.equal(
    realpathSync(/documentsDirectory: '(.+)'/.exec(defaultInfo.patch)[1].replace(/''/g, "'")),
    realpathSync(userData)
  )
  await app.close()
  app = null
  await waitFor('DSH and its child processes stopped when the app quits', async () => dshGone(defaultInfo), 15_000)

  // ---------- 8. 旧版 dsh 不认识 --patch：不带它重新启动 ----------
  step('an older dsh without --patch still starts')
  rmSync(infoFile, { force: true })
  env.FAKE_DSH_NO_PATCH = '1'
  ;({ app } = await launch())
  page = await app.firstWindow()
  // 自动启动还开着：打开大肥鱼就启动，第一次因为 --patch 失败，接着不带它重新启动
  await page.getByTestId('dsh-workbench').waitFor({ state: 'visible', timeout: 60_000 })
  const oldInfo = JSON.parse(readFileSync(infoFile, 'utf8'))
  assert.equal(oldInfo.args.includes('--patch'), false)
  assert.equal(realpathSync(oldInfo.cwd), realpathSync(defaultDir))
  await page.getByTestId('dsh-details').click()
  assert.match(await page.getByTestId('dsh-panel').textContent(), /does not support --patch/)
  await app.close()
  app = null
  await waitFor('DSH and its child processes stopped when the app quits', async () => dshGone(oldInfo), 15_000)
  console.log('✓ embedded DSH workbench test passed')
} catch (error) {
  console.error(error)
  if (app) {
    try {
      const page = await app.firstWindow()
      if (SHOTS) {
        await page.screenshot({ path: join(SHOTS, 'failure.png') })
      }
    } catch {
      // 忽略
    }
    await app.close().catch(() => {})
  }
  process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
