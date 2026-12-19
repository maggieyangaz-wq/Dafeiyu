import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  type MenuItemConstructorOptions,
  protocol,
  session,
  shell,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import type {
  DataDirInfo,
  DataDirPlan,
  DshEngineInfo,
  DshEvent,
  DshFolderPlan,
  DshInstallOptions,
  DshStatus,
  NavigateTarget,
  QuotaQuery,
  UpdateDownloadProgress,
  UpdateInspection,
} from '../../src/platform/desktopApi.js'
import { fetchQuota, isQuotaTarget } from '../../src/services/quota/providers.js'
import {
  configuredDataDir,
  ensureMarker,
  missingSessionDir,
  moveDataDir,
  moveSessionDir,
  planDataDir,
  readPointer,
  resolveStartup,
  samePath,
  writePointer,
  type LastMove,
  type MoveProgress,
  type PendingMove,
  type Startup,
} from './dataLocation.js'
import { DshCore } from './dshCore.js'
import { listDshQuotaSources, queryDshQuota } from './dshQuota.js'
import {
  defaultEngineDir,
  detectExistingDsh,
  downloadEngineDir,
  hasDownloadedEngine,
  inspectExistingDsh,
  planEngineFolder,
  readEngineConfig,
  refreshExistingDsh,
  removeEngineFiles,
  writeEngineConfig,
  type EngineConfig,
} from './dshEngine.js'
import { listDir, readText, removePath, runCommand, writeText } from './localWorkspace.js'
import {
  appBundlePath,
  launchMacUpdate,
  macInstallProblem,
  macUpdateLogDir,
  takeMacUpdateFailure,
} from './macUpdate.js'
import {
  checkForUpdate,
  downloadUpdate,
  RELEASE_REPO,
  type FeedOptions,
  type ResolvedRelease,
} from './onlineUpdate.js'
import { RemoteControl } from './remoteControl.js'
import { ensureShellPath } from './shellPath.js'
import { AppTray, HIDDEN_ARG } from './tray.js'
import { extractInstaller, inspectUpdate, launchInstaller } from './update.js'
import { discardWebLayer, installWebLayer, resolveWebRoot } from './webLayer.js'

/** 电脑端程序指纹，构建时写入（desktop/scripts/build.mjs、scripts/lib/shell-id.mjs） */
declare const __DFY_SHELL_ID__: string
const SHELL_ID = __DFY_SHELL_ID__
/** 更新包签名公钥，构建时写入（scripts/lib/update-signing.mjs）；为空时不接受任何更新包 */
declare const __DFY_UPDATE_PUBLIC_KEY__: string
const UPDATE_PUBLIC_KEY = __DFY_UPDATE_PUBLIC_KEY__ || null

const APP_ORIGIN = 'app://dafeiyu'
/** 安装包里的界面和版本 */
const BUNDLED_WEB_ROOT = join(__dirname, 'web')
const BUNDLED_VERSION = app.getVersion()
const IS_MAC = process.platform === 'darwin'

app.setName('Dafeiyu')
if (process.platform === 'win32') {
  app.setAppUserModelId('com.dafeiyu.app')
}
// Mac：读登录 shell 的 PATH（找 Homebrew / nvm 装的 node、dsh，智能体运行命令也用它）
void ensureShellPath()

// ---------- 数据存放位置（必须在 app ready 之前决定） ----------

/**
 * 默认数据位置：Windows %APPDATA%\Dafeiyu，Mac ~/Library/Application Support/Dafeiyu；
 * 记录实际位置的 data-location.json 始终放在这里
 */
const DEFAULT_DATA_DIR = app.getPath('userData')

const resolveDataStartup = (): Startup => {
  try {
    return resolveStartup(DEFAULT_DATA_DIR)
  } catch (error) {
    console.error(error)
    return { kind: 'normal', dataDir: DEFAULT_DATA_DIR }
  }
}

const startup = resolveDataStartup()
if (startup.kind === 'normal') {
  if (!samePath(startup.dataDir, DEFAULT_DATA_DIR)) {
    app.setPath('userData', startup.dataDir)
  }
} else {
  // 搬移数据 / 找不到数据文件夹：这次启动用临时文件夹，不碰真正的数据
  app.setPath('userData', startup.kind === 'move' ? moveSessionDir() : missingSessionDir())
}

// ---------- 界面：装过只更新界面的小更新包时用它（webLayer.ts），否则用安装包里的 ----------

const WEB = resolveWebRoot({
  bundledRoot: BUNDLED_WEB_ROOT,
  bundledVersion: BUNDLED_VERSION,
  dataDir: app.getPath('userData'),
  shellId: SHELL_ID,
})
if (WEB.discarded) {
  console.log(`web layer discarded: ${WEB.discarded}`)
}
const WEB_ROOT = WEB.root
/** 大肥鱼的版本：界面更新包的版本（装过时），否则是安装包的版本 */
const VERSION = WEB.version

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
])

// ---------- 在线更新（GitHub Releases） ----------

/** 更新源；DFY_UPDATE_API / DFY_UPDATE_WEB 只用于 CI 指向本地模拟服务器 */
const feedOptions = (): FeedOptions => ({
  repo: process.env.DFY_UPDATE_REPO || RELEASE_REPO,
  apiBase: process.env.DFY_UPDATE_API || 'https://api.github.com',
  webBase: process.env.DFY_UPDATE_WEB || 'https://github.com',
  // Chromium 网络栈：使用系统代理设置
  fetch: (url, init) => net.fetch(url, init),
  userAgent: `Dafeiyu/${VERSION} (${process.platform}; ${process.arch})`,
})
const downloadDir = () => join(tmpdir(), 'dafeiyu-online-update')

// ---------- 安装新版（Windows：NSIS 安装程序；Mac：替换 Dafeiyu.app） ----------

/** Mac 的升级日志和“没换成功”的记录（~/Library/Logs/Dafeiyu） */
const macUpdateResultFile = () => join(macUpdateLogDir(), 'update-result.json')

/** Mac：大肥鱼所在的位置能不能就地换成新版；Windows 总是可以 */
const installProblem = () => (IS_MAC ? macInstallProblem(appBundlePath(process.execPath)) : null)

/** 校验更新包；Mac 上换不了新版时（例如直接从磁盘映像打开）提前说明 */
const inspectForInstall = async (path: string): Promise<UpdateInspection> => {
  const inspection = await inspectUpdate(path, VERSION, {
    publicKey: UPDATE_PUBLIC_KEY,
    shellId: SHELL_ID,
  })
  // 界面更新包装在数据文件夹里，不用换应用本身
  const problem =
    inspection.ok && inspection.manifest.kind !== 'web-layer' ? installProblem() : null
  return problem
    ? {
        ok: false,
        path,
        currentVersion: VERSION,
        reason: 'app-location',
        detail: problem,
        manifest: inspection.manifest,
      }
    : inspection
}

/** 界面更新包：装好后重新打开大肥鱼就是新界面 */
const isWebLayer = (inspection: Extract<UpdateInspection, { ok: true }>) =>
  inspection.manifest.kind === 'web-layer'

/**
 * 解出新版并开始安装；调用方随后应立即退出。
 * 界面更新包直接装好（返回界面所在的文件夹），调用方用 app.relaunch() 重新打开。
 */
const startInstall = async (inspection: Extract<UpdateInspection, { ok: true }>) => {
  if (isWebLayer(inspection)) {
    return (await installWebLayer(inspection, app.getPath('userData'))).root
  }
  const installer = await extractInstaller(inspection)
  if (IS_MAC) {
    const bundle = appBundlePath(process.execPath)
    const problem = macInstallProblem(bundle)
    if (problem || !bundle) {
      throw new Error(`app-location: ${problem}`)
    }
    await launchMacUpdate({
      pid: process.pid,
      appZip: installer,
      bundle,
      version: inspection.manifest.version,
      workDir: dirname(installer),
      logFile: join(macUpdateLogDir(), 'update.log'),
      resultFile: macUpdateResultFile(),
      // 测试时只换应用、不重新打开
      relaunch: process.env.DFY_UPDATE_NO_RELAUNCH !== '1',
    })
  } else {
    launchInstaller(installer)
  }
  return installer
}

let availableRelease: ResolvedRelease | null = null
let download: { controller: AbortController; task: Promise<UpdateInspection> } | null = null

const checkOnline = async () => {
  const { result, release } = await checkForUpdate(feedOptions(), VERSION, undefined, SHELL_ID)
  availableRelease = release ?? null
  return result
}

const downloadOnline = (
  onProgress?: (progress: UpdateDownloadProgress) => void
): Promise<UpdateInspection> => {
  if (download) {
    return download.task
  }
  // 界面更新包装在数据文件夹里，不用换应用本身
  const problem = availableRelease?.kind === 'web-layer' ? null : installProblem()
  if (problem) {
    // Mac：下载了也换不了，先请用户把大肥鱼放进「应用程序」
    return Promise.resolve({
      ok: false,
      path: '',
      currentVersion: VERSION,
      reason: 'app-location',
      detail: problem,
    })
  }
  const release = availableRelease
  if (!release) {
    return Promise.resolve({
      ok: false,
      path: '',
      currentVersion: VERSION,
      reason: 'release-incomplete',
      detail: 'no newer release found; check for updates first',
    })
  }
  const controller = new AbortController()
  const task = downloadUpdate(feedOptions(), release, VERSION, downloadDir(), {
    signal: controller.signal,
    onProgress,
    shellId: SHELL_ID,
    publicKey: UPDATE_PUBLIC_KEY,
  }).finally(() => {
    download = null
  })
  download = { controller, task }
  return task
}

// ---------- 命令行模式（供自动化测试与安装脚本使用） ----------

const argValue = (name: string) => {
  const prefix = `--${name}=`
  const arg = process.argv.find((item) => item.startsWith(prefix))
  return arg ? arg.slice(prefix.length) : undefined
}

const writeResult = (file: string | undefined, value: unknown) => {
  if (file) {
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
  } else {
    console.log(JSON.stringify(value))
  }
}

const cliMode = async (): Promise<boolean> => {
  const printVersion = argValue('print-version')
  if (printVersion !== undefined) {
    writeResult(printVersion || undefined, {
      version: VERSION,
      bundledVersion: BUNDLED_VERSION,
      webLayer: WEB.layer?.version ?? null,
      shell: SHELL_ID,
      exe: process.execPath,
      dataDir: configuredDataDir(DEFAULT_DATA_DIR),
      defaultDataDir: DEFAULT_DATA_DIR,
    })
    app.exit(0)
    return true
  }
  // 与设置里“更改数据存放位置 → 确认”相同的检查，记下待搬移的位置（不重启）
  const setDataDir = argValue('set-data-dir')
  if (setDataDir) {
    const plan =
      startup.kind === 'normal'
        ? await planFor(setDataDir, argValue('exact') === '1')
        : ({ ok: false, reason: 'busy', target: setDataDir } satisfies DataDirPlan)
    if (plan.ok) {
      savePending(plan, argValue('locale'))
    }
    writeResult(argValue('result'), plan)
    app.exit(plan.ok ? 0 : 1)
    return true
  }
  // 不显示窗口，执行待搬移的数据（CI 测试用；平时由重启后的进度窗口执行）
  if (process.argv.includes('--migrate-data-dir')) {
    if (startup.kind !== 'move') {
      writeResult(argValue('result'), { ok: false, error: 'nothing to move' })
      app.exit(1)
      return true
    }
    const result = await performMove(startup.pending)
    writeResult(argValue('result'), result)
    app.exit(result.ok ? 0 : 1)
    return true
  }
  const inspectPath = argValue('inspect-update')
  if (inspectPath) {
    const result = await inspectForInstall(inspectPath)
    writeResult(argValue('result'), result)
    app.exit(result.ok ? 0 : 1)
    return true
  }
  const applyPath = argValue('apply-update')
  if (applyPath) {
    const result = await inspectForInstall(applyPath)
    if (!result.ok) {
      writeResult(argValue('result'), result)
      app.exit(1)
      return true
    }
    const installer = await startInstall(result)
    writeResult(argValue('result'), { ...result, installer })
    app.exit(0)
    return true
  }
  if (process.argv.includes('--check-update')) {
    await app.whenReady()
    const result = await checkOnline()
    writeResult(argValue('result'), result)
    app.exit(result.status === 'error' ? 1 : 0)
    return true
  }
  if (process.argv.includes('--online-update')) {
    // 与界面上“检查更新 → 下载并安装 → 立即升级并重启”相同的流程
    await app.whenReady()
    const check = await checkOnline()
    if (check.status !== 'available') {
      writeResult(argValue('result'), { check })
      app.exit(1)
      return true
    }
    const inspection = await downloadOnline()
    if (!inspection.ok) {
      writeResult(argValue('result'), { check, inspection })
      app.exit(1)
      return true
    }
    const installer = await startInstall(inspection)
    writeResult(argValue('result'), { check, inspection, installer })
    app.exit(0)
    return true
  }
  return false
}

// ---------- 窗口 ----------

type WindowState = { width: number; height: number; x?: number; y?: number; maximized?: boolean }
const stateFile = () => join(app.getPath('userData'), 'window-state.json')

const readWindowState = (): WindowState => {
  try {
    return JSON.parse(readFileSync(stateFile(), 'utf8')) as WindowState
  } catch {
    return { width: 1200, height: 820 }
  }
}

let mainWindow: BrowserWindow | null = null
let moveWindow: BrowserWindow | null = null
/** 真的要退出了（托盘「退出」、更新、搬移数据）：关闭窗口时不再只是隐藏 */
let quitting = false

const isAppUrl = (url: string) => url.startsWith(`${APP_ORIGIN}/`)

const guardNavigation = (contents: WebContents, allow: (url: string) => boolean) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (!allow(url)) {
      event.preventDefault()
      if (/^https?:\/\//.test(url)) {
        void shell.openExternal(url)
      }
    }
  })
}

const createMainWindow = ({ hidden = false }: { hidden?: boolean } = {}) => {
  const state = readWindowState()
  const window = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 380,
    minHeight: 560,
    title: '大肥鱼',
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      // DSH 工作台以 <webview> 内嵌在 DSH 引擎页面里（只允许打开正在运行的 DSH，见 guardDshWebview）
      webviewTag: true,
    },
  })
  if (state.maximized && !hidden) {
    window.maximize()
  }
  if (!hidden) {
    window.once('ready-to-show', () => window.show())
  }
  guardNavigation(window.webContents, isAppUrl)
  guardDshWebview(window.webContents)
  window.on('close', (event) => {
    if (window.isVisible()) {
      const bounds = window.getNormalBounds()
      try {
        writeFileSync(stateFile(), JSON.stringify({ ...bounds, maximized: window.isMaximized() }))
      } catch {
        // 忽略
      }
    }
    // 后台常驻：关闭只是隐藏窗口，DSH 和远程操控继续运行
    if (!quitting && tray?.closeToTray) {
      event.preventDefault()
      window.hide()
      tray.hiddenHint()
    }
  })
  // Windows 关机、重启、注销：不能再拦着窗口关闭，否则会挡住关机
  window.on('query-session-end', () => {
    quitting = true
  })
  window.on('session-end', () => {
    quitting = true
    remote?.shutdown()
    void dsh?.stop()
  })
  window.on('closed', () => {
    mainWindow = null
  })
  if (WEB.layer) {
    // 界面更新包的界面打不开时（文件损坏等），删掉它，用安装包里的界面重新打开
    window.webContents.once('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame && isAppUrl(url)) {
        console.error(`web layer ${WEB.version} failed to load: ${code} ${description}`)
        discardWebLayer(app.getPath('userData'))
        quitting = true
        app.relaunch()
        app.exit(0)
      }
    })
  }
  void window.loadURL(`${APP_ORIGIN}/index.html`)
  mainWindow = window
  return window
}

/** 托盘、再次打开大肥鱼：显示主窗口（后台启动时还没显示过） */
const showMainWindow = () => {
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : createMainWindow()
  if (!window.isVisible()) {
    if (readWindowState().maximized) {
      window.maximize()
    }
    window.show()
  }
  if (window.isMinimized()) {
    window.restore()
  }
  window.focus()
  return window
}

/** 显示主窗口并让页面切到某处（托盘菜单「打开 DSH 工作台」「远程操控设置…」） */
const navigateMainWindow = (target: NavigateTarget) => {
  const window = showMainWindow()
  const send = () => window.webContents.send('dfy:navigate', target)
  if (window.webContents.isLoading()) {
    window.webContents.once('did-finish-load', send)
  } else {
    send()
  }
}

// ---------- DSH 引擎 ----------

let lastDshStatus: DshStatus | null = null

const sendDshEvent = (event: DshEvent) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('dfy:dsh:event', event)
    }
  }
  if (event.type === 'status') {
    lastDshStatus = event.status
    remote?.dshChanged(event.status)
    tray?.refresh()
  }
}

let dsh: DshCore | null = null
const getDsh = () => {
  if (!dsh) {
    const dataDir = app.getPath('userData')
    const config = readEngineConfig(dataDir)
    dsh = new DshCore({
      baseDir: downloadEngineDir(dataDir, config),
      existing: config.use === 'existing' ? config.existing : undefined,
      // 启动前重新检查（已有的 DSH 可能升级了）；检查到的新版本号记下来
      refreshExisting: async (existing) => {
        const fresh = await refreshExistingDsh(existing)
        if (fresh) {
          const latest = readEngineConfig(app.getPath('userData'))
          if (latest.use === 'existing') {
            writeEngineConfig(app.getPath('userData'), { ...latest, existing: fresh })
          }
        }
        return fresh
      },
      // DSH 自己的数据（会话、设置）始终放在数据文件夹里，跟着数据存放位置走
      homeDir: join(dataDir, 'dsh-home'),
      // DSH 的默认工作区建在数据存放位置里（不在「文档」里）；没选工作文件夹时也在那里启动
      documentsDir: dataDir,
      fetch: (url) => net.fetch(url),
      emit: sendDshEvent,
    })
  }
  return dsh
}

// ---------- DSH 引擎：用哪个、下载到哪里 ----------

const engineConfig = () => readEngineConfig(app.getPath('userData'))
const engineDownloadDir = () => downloadEngineDir(app.getPath('userData'), engineConfig())

const engineInfo = (): DshEngineInfo => {
  const dataDir = app.getPath('userData')
  const config = readEngineConfig(dataDir)
  const downloadDir = downloadEngineDir(dataDir, config)
  return {
    use: config.use,
    downloadDir,
    downloadDirIsDefault: samePath(downloadDir, defaultEngineDir(dataDir)),
    downloaded: hasDownloadedEngine(downloadDir),
    existing: config.existing,
    existingAvailable: config.existing ? existsSync(config.existing.command) : undefined,
  }
}

/** 换了引擎：停止正在运行的 DSH，下次用新的设置重新创建 */
const switchEngine = async (
  change: (config: EngineConfig) => EngineConfig | Promise<EngineConfig>
) => {
  if (dsh?.isBusy) {
    throw new Error('busy')
  }
  await dsh?.stop()
  const dataDir = app.getPath('userData')
  writeEngineConfig(dataDir, await change(readEngineConfig(dataDir)))
  dsh = null
  const status = await getDsh().status()
  sendDshEvent({ type: 'status', status })
  return status
}

const useExistingDsh = async (root: string, removeDownloaded: boolean) => {
  const check = await inspectExistingDsh(root, { downloadDir: engineDownloadDir() })
  if (!check.ok) {
    throw new Error(`no usable DSH: ${check.reason}`)
  }
  return switchEngine(async (config) => {
    const downloadDir = downloadEngineDir(app.getPath('userData'), config)
    if (removeDownloaded && hasDownloadedEngine(downloadDir)) {
      await removeEngineFiles(downloadDir)
    }
    return { ...config, use: 'existing', existing: check.dsh }
  })
}

const planFolderFor = (picked: string, exact = false) =>
  planEngineFolder({
    picked,
    exact,
    current: engineDownloadDir(),
    dataDir: app.getPath('userData'),
    installDir: installDir(),
  })

/** 确认下载文件夹：已下载的引擎搬过去（显示进度），然后改用新位置 */
const setEngineFolder = async (target: string, removeOld: boolean) => {
  if (dsh?.isBusy) {
    throw new Error('busy')
  }
  const plan = await planFolderFor(target, true)
  if (!plan.ok) {
    throw new Error(`engine folder rejected: ${plan.reason}`)
  }
  const dataDir = app.getPath('userData')
  const save = () =>
    writeEngineConfig(dataDir, {
      ...readEngineConfig(dataDir),
      use: 'downloaded',
      downloadDir: plan.targetIsDefault ? undefined : plan.target,
    })
  if (plan.mode === 'move') {
    await getDsh().runBusy('moving', 'dsh-move', async (progress) => {
      await moveDataDir({
        from: plan.current,
        to: plan.target,
        targetExisted: existsSync(plan.target),
        commit: save,
        onProgress: (step) => {
          if (step.phase === 'copy' && step.total > 0) {
            progress((step.done / step.total) * 100)
          }
        },
      })
    })
  } else {
    if (plan.mode === 'empty' && existsSync(plan.target)) {
      // 上次没装完留下的引擎文件
      await removeEngineFiles(plan.target)
    }
    await dsh?.stop()
    save()
    if (removeOld && plan.mode === 'use-existing' && hasDownloadedEngine(plan.current)) {
      await removeEngineFiles(plan.current)
    }
  }
  return switchEngine((config) => config)
}

/** 内嵌 DSH 工作台的会话（与以前单独的工作台窗口相同，登录状态和 DSH 页面设置都还在） */
const DSH_PARTITION = 'persist:dsh'

/** 正在运行的 DSH 的地址（http://127.0.0.1:端口），没运行时为空 */
const dshOrigin = () => {
  const url = dsh?.currentUrl
  return url ? new URL(url).origin : null
}

const sameOrigin = (url: string, origin: string | null) => {
  try {
    return origin !== null && new URL(url).origin === origin
  } catch {
    return false
  }
}

/**
 * 主窗口里的 <webview> 只能打开正在运行的 DSH：固定用 DSH 的会话，不带 preload、不开 Node.js；
 * 工作台里的外部链接用系统浏览器打开，不在大肥鱼里跳走
 */
const guardDshWebview = (contents: WebContents) => {
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!sameOrigin(params.src, dshOrigin())) {
      event.preventDefault()
      return
    }
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.nodeIntegrationInSubFrames = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webSecurity = true
    params.partition = DSH_PARTITION
  })
  contents.on('did-attach-webview', (_event, guest) => {
    guardNavigation(guest, (url) => sameOrigin(url, dshOrigin()))
  })
}

// ---------- 远程操控与后台常驻 ----------

let remote: RemoteControl | null = null
let tray: AppTray | null = null

/** 用记下的 API Key 和工作文件夹启动 DSH（托盘菜单）；没记下过就打开窗口 */
const startRememberedDsh = () => {
  void remote?.startRemembered().catch(() => showMainWindow())
}

const setupBackground = () => {
  remote = new RemoteControl({
    dataDir: () => app.getPath('userData'),
    appVersion: VERSION,
    zh: () => isChinese(),
    window: () =>
      mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null,
    dsh: {
      status: () => getDsh().status(),
      url: () => getDsh().currentUrl,
      start: (options) => getDsh().start(options),
      stop: () => getDsh().stop(),
      checkWorkspace: (workspace) => {
        assertRoot(workspace)
      },
    },
    broadcast: (event) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send('dfy:remote:event', event)
        }
      }
    },
    changed: () => tray?.refresh(),
  })
  tray = new AppTray({
    dataDir: () => app.getPath('userData'),
    iconPath: join(BUNDLED_WEB_ROOT, 'icons', 'favicon-32.png'),
    zh: () => isChinese(),
    showWindow: () => showMainWindow(),
    openRemoteSettings: () => navigateMainWindow('remote-settings'),
    quit: () => app.quit(),
    dsh: () => ({
      state: lastDshStatus?.state ?? 'installed',
      canStart: remote?.info().canStartDsh ?? false,
    }),
    startDsh: startRememberedDsh,
    stopDsh: () => void getDsh().stop(),
    openDsh: () => navigateMainWindow('dsh'),
    remote: () => remote!.info(),
    setRemoteEnabled: (enabled) => {
      try {
        remote?.setEnabled(enabled)
      } catch {
        tray?.refresh()
      }
    },
  })
  tray.create()
  remote.start()
  void getDsh()
    .status()
    .then((status) => {
      lastDshStatus ??= status
      tray?.refresh()
    })
}

// ---------- 数据存放位置：更改与搬移 ----------

/** 安装位置：Windows 是 Dafeiyu.exe 所在的文件夹，Mac 是 Dafeiyu.app（数据不能放在它里面） */
function installDir() {
  return (IS_MAC && appBundlePath(process.execPath)) || dirname(process.execPath)
}
const currentDataDir = () => app.getPath('userData')

const planFor = (picked: string, exact = false) =>
  planDataDir({
    picked,
    exact,
    current: currentDataDir(),
    defaultDir: DEFAULT_DATA_DIR,
    installDir: installDir(),
  })

const dataDirInfo = (): DataDirInfo => ({
  current: currentDataDir(),
  defaultDir: DEFAULT_DATA_DIR,
  isDefault: samePath(currentDataDir(), DEFAULT_DATA_DIR),
})

const isChinese = (locale?: string) => (locale ?? app.getLocale()).toLowerCase().startsWith('zh')

const savePending = (plan: Extract<DataDirPlan, { ok: true }>, locale?: string) => {
  const pending: PendingMove = {
    from: plan.current,
    to: plan.target,
    mode: plan.mode,
    targetExisted: existsSync(plan.target),
    locale,
    requestedAt: new Date().toISOString(),
  }
  writePointer(DEFAULT_DATA_DIR, { ...readPointer(DEFAULT_DATA_DIR), pending, lastMove: undefined })
}

/** 执行待搬移的数据：成功后指针指向新位置；失败保持原位置。结果记在指针文件里，重启后提示 */
const performMove = async (
  pending: PendingMove,
  onProgress?: (progress: MoveProgress) => void
): Promise<LastMove> => {
  const base = {
    from: pending.from,
    to: pending.to,
    mode: pending.mode,
    locale: pending.locale,
  }
  const done = (lastMove: LastMove, dataDir: string) => {
    writePointer(DEFAULT_DATA_DIR, { dataDir, lastMove })
    return lastMove
  }
  try {
    if (pending.mode === 'use-existing') {
      if (!existsSync(pending.to)) {
        throw new Error(`folder not found: ${pending.to}`)
      }
      return done({ ...base, ok: true, at: new Date().toISOString() }, pending.to)
    }
    const success: LastMove = { ...base, ok: true, at: '' }
    const result = await moveDataDir({
      from: pending.from,
      to: pending.to,
      targetExisted: pending.targetExisted,
      onProgress,
      commit: () => {
        success.at = new Date().toISOString()
        done(success, pending.to)
      },
    })
    if (result.leftovers > 0) {
      return done({ ...success, leftovers: result.leftovers }, pending.to)
    }
    return success
  } catch (error) {
    console.error(error)
    return done(
      {
        ...base,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        at: new Date().toISOString(),
      },
      pending.from
    )
  }
}

const formatBytes = (bytes: number) => {
  if (bytes >= 1024 ** 3) {
    return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  }
  if (bytes >= 1024 ** 2) {
    return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  }
  return `${Math.ceil(bytes / 1024)} KB`
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** 重启后的搬移窗口：显示进度，搬完自动再次重启 */
const runMoveWindow = async (pending: PendingMove) => {
  const zh = isChinese(pending.locale)
  const text = zh
    ? {
        title: '大肥鱼 · 搬移数据',
        heading: '正在搬移大肥鱼的数据',
        scanning: '正在统计文件…',
        copying: (done: string, total: string, percent: number) =>
          `已搬移 ${done} / ${total}（${percent}%）`,
        cleanup: '正在清理旧位置的数据…',
        finished: '完成，正在重新打开大肥鱼…',
        failed: '没有搬过去，正在用原来的位置重新打开大肥鱼…',
        hint: '请不要关机，完成后大肥鱼会自动重新打开。',
      }
    : {
        title: 'Dafeiyu · Moving data',
        heading: 'Moving Dafeiyu data',
        scanning: 'Counting files…',
        copying: (done: string, total: string, percent: number) =>
          `Moved ${done} of ${total} (${percent}%)`,
        cleanup: 'Removing data from the old folder…',
        finished: 'Done. Reopening Dafeiyu…',
        failed: 'The data was not moved. Reopening Dafeiyu with the old folder…',
        hint: 'Do not shut down the computer. Dafeiyu reopens when this is finished.',
      }
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(text.title)}</title>
<style>
  body { font: 14px/1.5 -apple-system, "PingFang SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif; margin: 0; padding: 24px 28px;
         color: #1f2329; background: #fff; user-select: none; }
  @media (prefers-color-scheme: dark) { body { color: #e6e6e6; background: #1f1f1f; } .path { color: #a0a0a0 } .track { background: #333 } }
  h1 { font-size: 16px; font-weight: 600; margin: 0 0 8px; }
  .path { color: #646a73; font-size: 12px; word-break: break-all; margin-bottom: 16px; }
  .track { height: 6px; border-radius: 3px; background: #eceef1; overflow: hidden; }
  .bar { height: 100%; width: 0; background: #4d6bfe; transition: width .2s; }
  #status { margin-top: 10px; }
  .hint { margin-top: 12px; color: #8f959e; font-size: 12px; }
</style></head><body>
<h1>${escapeHtml(text.heading)}</h1>
<div class="path">${escapeHtml(pending.from)}<br>→ ${escapeHtml(pending.to)}</div>
<div class="track"><div class="bar" id="bar"></div></div>
<div id="status">${escapeHtml(text.scanning)}</div>
<div class="hint">${escapeHtml(text.hint)}</div>
<script>
  window.setProgress = (status, percent) => {
    document.getElementById('status').textContent = status
    if (percent !== null) document.getElementById('bar').style.width = percent + '%'
  }
</script></body></html>`
  let working = true
  const window = new BrowserWindow({
    width: 520,
    height: 250,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    title: text.title,
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  moveWindow = window
  window.on('close', (event) => {
    if (working) {
      event.preventDefault()
    }
  })
  window.once('ready-to-show', () => window.show())
  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  const show = (status: string, percent: number | null) => {
    if (!window.isDestroyed()) {
      void window.webContents
        .executeJavaScript(`window.setProgress(${JSON.stringify(status)}, ${percent})`)
        .catch(() => {})
    }
  }
  const result = await performMove(pending, (progress) => {
    if (progress.phase === 'scan') {
      show(text.scanning, 0)
    } else if (progress.phase === 'copy') {
      const percent = progress.total > 0 ? Math.floor((progress.done / progress.total) * 100) : 100
      show(text.copying(formatBytes(progress.done), formatBytes(progress.total), percent), percent)
    } else {
      show(text.cleanup, 100)
    }
  })
  show(result.ok ? text.finished : text.failed, result.ok ? 100 : null)
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 800))
  working = false
  app.relaunch()
  app.exit(0)
}

/** 记录的数据文件夹不存在（例如在拔掉的移动硬盘上）：重试、改用默认位置或退出 */
const handleMissingDataDir = async (dataDir: string) => {
  const zh = isChinese()
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: zh ? '大肥鱼' : 'Dafeiyu',
    message: zh ? '找不到大肥鱼的数据文件夹' : 'The Dafeiyu data folder was not found',
    detail: zh
      ? `${dataDir}\n\n如果它在移动硬盘或已断开的磁盘上，请连接后点「重试」。\n\n「改用默认位置」会从空白数据开始；找回原来的文件夹后，可以在 设置 → 数据管理 → 数据存放位置 里重新选择它。`
      : `${dataDir}\n\nIf it is on a removable or disconnected drive, connect it and click Retry.\n\n"Use default folder" starts with empty data. When the folder is back, choose it again in Settings → Data → Data folder.`,
    buttons: zh ? ['重试', '改用默认位置', '退出'] : ['Retry', 'Use default folder', 'Quit'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  })
  if (response === 1) {
    writePointer(DEFAULT_DATA_DIR, {})
  }
  if (response !== 2) {
    app.relaunch()
  }
  app.exit(0)
}

/** 重启后提示一次上次更改数据位置的结果 */
const reportLastMove = (window: BrowserWindow) => {
  const pointer = readPointer(DEFAULT_DATA_DIR)
  const last = pointer.lastMove
  if (!last) {
    return
  }
  try {
    writePointer(DEFAULT_DATA_DIR, { ...pointer, lastMove: undefined })
  } catch {
    // 下次再提示
  }
  const zh = isChinese(last.locale)
  let message: string
  let detail: string
  if (!last.ok) {
    message = zh ? '数据没有搬过去' : 'The data was not moved'
    detail = zh
      ? `${last.error ?? ''}\n\n大肥鱼仍在使用原来的位置：${last.from}，数据没有改动。`
      : `${last.error ?? ''}\n\nDafeiyu still uses the old folder: ${last.from}. Nothing was changed.`
  } else if (last.mode === 'use-existing') {
    message = zh ? '已改用这个文件夹里的数据' : 'Now using the data in this folder'
    detail = zh
      ? `${last.to}\n\n原来位置 ${last.from} 里的数据没有删除，不需要的话可以手动删除。`
      : `${last.to}\n\nThe data in the old folder ${last.from} was kept. Delete it yourself if you no longer need it.`
  } else {
    message = zh ? '数据已搬到新位置' : 'Your data has been moved'
    detail = zh
      ? `${last.to}\n\n旧位置的数据已删除。`
      : `${last.to}\n\nThe data in the old folder was removed.`
    if (last.leftovers) {
      detail += zh
        ? `\n\n旧位置有 ${last.leftovers} 项没能删除，可以手动删除：${last.from}`
        : `\n\n${last.leftovers} item(s) in the old folder could not be removed. You can delete them yourself: ${last.from}`
    }
  }
  const buttons =
    last.ok && last.leftovers
      ? zh
        ? ['好', '打开旧文件夹']
        : ['OK', 'Open old folder']
      : [zh ? '好' : 'OK']
  void dialog
    .showMessageBox(window, {
      type: last.ok ? 'info' : 'warning',
      message,
      detail,
      buttons,
      noLink: true,
    })
    .then(({ response }) => {
      if (response === 1) {
        void shell.openPath(last.from)
      }
    })
}

/** 设置里确认更改：记下待搬移的位置，停止 DSH，重启 */
const applyDataDir = async (target: string, locale: string) => {
  if (startup.kind !== 'normal') {
    throw new Error('busy')
  }
  if (dsh?.isBusy) {
    // 正在安装或搬移 DSH 引擎
    throw new Error('busy')
  }
  const plan = await planFor(target, true)
  if (!plan.ok) {
    throw new Error(`data folder rejected: ${plan.reason}`)
  }
  savePending(plan, locale)
  download?.controller.abort()
  await dsh?.stop()
  session.defaultSession.flushStorageData()
  app.relaunch()
  app.quit()
}

// ---------- Mac：菜单栏、移到「应用程序」、上次升级的结果 ----------

/**
 * Mac 的应用菜单。Windows 不显示菜单栏；Mac 没有菜单时连 ⌘C / ⌘V / ⌘Q 都不能用，
 * 所以保留系统标准的「编辑」「窗口」等菜单（role 会自动显示系统语言的文字）。
 */
const setupMacMenu = () => {
  const zh = isChinese()
  /** Electron 内置的菜单项文字是英文，中文系统上换成和其他 Mac 应用一样的叫法 */
  const label = (zhLabel: string, enLabel?: string) => (zh ? { label: zhLabel } : enLabel ? { label: enLabel } : {})
  const template: MenuItemConstructorOptions[] = [
    {
      role: 'appMenu',
      submenu: [
        { role: 'about', ...label('关于大肥鱼', 'About Dafeiyu') },
        { type: 'separator' },
        {
          label: zh ? '设置…' : 'Settings…',
          accelerator: 'Command+,',
          click: () => navigateMainWindow('settings'),
        },
        { type: 'separator' },
        { role: 'services', ...label('服务') },
        { type: 'separator' },
        { role: 'hide', ...label('隐藏大肥鱼', 'Hide Dafeiyu') },
        { role: 'hideOthers', ...label('隐藏其他') },
        { role: 'unhide', ...label('全部显示') },
        { type: 'separator' },
        { role: 'quit', ...label('退出大肥鱼', 'Quit Dafeiyu') },
      ],
    },
    {
      ...label('编辑', 'Edit'),
      submenu: [
        { role: 'undo', ...label('撤销') },
        { role: 'redo', ...label('重做') },
        { type: 'separator' },
        { role: 'cut', ...label('剪切') },
        { role: 'copy', ...label('拷贝') },
        { role: 'paste', ...label('粘贴') },
        { role: 'pasteAndMatchStyle', ...label('粘贴并匹配样式') },
        { role: 'delete', ...label('删除') },
        { role: 'selectAll', ...label('全选') },
      ],
    },
    {
      ...label('显示', 'View'),
      submenu: [
        {
          label: zh ? 'DSH 工作台' : 'DSH workbench',
          accelerator: 'Command+Shift+D',
          click: () => navigateMainWindow('dsh'),
        },
        { type: 'separator' },
        { role: 'resetZoom', ...label('实际大小') },
        { role: 'zoomIn', ...label('放大') },
        { role: 'zoomOut', ...label('缩小') },
        { type: 'separator' },
        { role: 'togglefullscreen', ...label('切换全屏幕') },
      ],
    },
    {
      role: 'windowMenu',
      ...label('窗口', 'Window'),
      submenu: [
        { role: 'minimize', ...label('最小化') },
        { role: 'zoom', ...label('缩放') },
        { type: 'separator' },
        {
          label: zh ? '大肥鱼' : 'Dafeiyu',
          accelerator: 'Command+0',
          click: () => showMainWindow(),
        },
        { type: 'separator' },
        { role: 'front', ...label('前置全部窗口') },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  app.setAboutPanelOptions({
    applicationName: zh ? '大肥鱼' : 'Dafeiyu',
    applicationVersion: VERSION,
    version: '',
    copyright: 'Copyright © 2026 Dafeiyu',
  })
}

/** 记录 Mac 上的一次性选择（例如不再提示移到「应用程序」） */
const macPrefsFile = () => join(DEFAULT_DATA_DIR, 'mac.json')
const readMacPrefs = (): { skipMoveToApplications?: boolean } => {
  try {
    return JSON.parse(readFileSync(macPrefsFile(), 'utf8')) as { skipMoveToApplications?: boolean }
  } catch {
    return {}
  }
}

/**
 * Mac：大肥鱼不在「应用程序」文件夹里（例如直接从磁盘映像或「下载」里打开）时，提议移过去。
 * 只有在能写入的位置，检查更新才能直接换成新版。
 */
const offerMoveToApplications = async () => {
  if (!IS_MAC || !app.isPackaged || app.isInApplicationsFolder() || readMacPrefs().skipMoveToApplications) {
    return
  }
  const zh = isChinese()
  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: zh ? '把大肥鱼移到「应用程序」文件夹？' : 'Move Dafeiyu to the Applications folder?',
    detail: zh
      ? '放在「应用程序」里以后，可以从启动台和程序坞打开，「检查更新」也能直接换成新版。移好后大肥鱼会重新打开。'
      : 'From the Applications folder you can open it from Launchpad and the Dock, and Check for updates can install new versions. Dafeiyu reopens after the move.',
    buttons: zh ? ['移到「应用程序」', '暂不', '不再提示'] : ['Move', 'Not now', "Don't ask again"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  })
  if (response === 2) {
    writeFileSync(macPrefsFile(), JSON.stringify({ ...readMacPrefs(), skipMoveToApplications: true }))
    return
  }
  if (response !== 0) {
    return
  }
  try {
    app.moveToApplicationsFolder({
      conflictHandler: (type) => {
        // 「应用程序」里已有正在运行的另一个大肥鱼：不替换它
        return type !== 'existsAndRunning'
      },
    })
  } catch (error) {
    void dialog.showMessageBox({
      type: 'warning',
      message: zh ? '没能移到「应用程序」' : 'Could not move Dafeiyu',
      detail: `${error instanceof Error ? error.message : String(error)}\n\n${
        zh
          ? '可以退出大肥鱼，在「访达」里把它拖到「应用程序」文件夹。'
          : 'Quit Dafeiyu and drag it to the Applications folder in Finder.'
      }`,
      noLink: true,
    })
  }
}

/** Mac：上次升级没换成功（旧版已重新打开），提示一次原因 */
const reportMacUpdateFailure = (window: BrowserWindow) => {
  if (!IS_MAC) {
    return
  }
  const failure = takeMacUpdateFailure(macUpdateResultFile())
  if (!failure) {
    return
  }
  const zh = isChinese()
  void dialog.showMessageBox(window, {
    type: 'warning',
    message: zh
      ? `没能升级到 ${failure.version ?? '新版本'}`
      : `Could not update to ${failure.version ?? 'the new version'}`,
    detail: zh
      ? `大肥鱼还是原来的版本 ${VERSION}，数据没有改动。原因：${failure.error ?? '未知'}\n\n可以再试一次，或从 GitHub 发布页下载 .dmg 手动安装。详细记录在 ~/Library/Logs/Dafeiyu/update.log。`
      : `Dafeiyu is still version ${VERSION}; your data was not changed. Reason: ${failure.error ?? 'unknown'}\n\nTry again, or download the .dmg from the GitHub releases page. Details: ~/Library/Logs/Dafeiyu/update.log.`,
    noLink: true,
  })
}

// ---------- 本地工作区（只允许用户在对话框中选择过的文件夹） ----------

const rootsFile = () => join(app.getPath('userData'), 'workspace-roots.json')
const allowedRoots = new Set<string>()
const loadRoots = () => {
  try {
    for (const root of JSON.parse(readFileSync(rootsFile(), 'utf8')) as string[]) {
      allowedRoots.add(resolve(root))
    }
  } catch {
    // 尚未选择过文件夹
  }
}
const assertRoot = (root: unknown) => {
  if (typeof root !== 'string' || !allowedRoots.has(resolve(root))) {
    throw new Error('this folder has not been authorized; choose it again')
  }
  return resolve(root)
}

// ---------- IPC ----------

const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) => {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    // 只接受应用自身页面的调用
    if (!isAppUrl(event.senderFrame?.url ?? '')) {
      throw new Error('forbidden')
    }
    return fn(...(args as A))
  })
}

const registerIpc = () => {
  handle('dfy:info', () => ({
    version: VERSION,
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    userData: app.getPath('userData'),
  }))
  handle('dfy:open-external', async (url: string) => {
    if (/^https?:\/\//.test(url)) {
      await shell.openExternal(url)
    }
  })
  handle('dfy:update:pick', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: '选择大肥鱼更新包',
      properties: ['openFile'],
      filters: [{ name: '大肥鱼更新包', extensions: ['zip'] }],
    })
    const path = result.filePaths[0]
    return result.canceled || !path ? null : inspectForInstall(path)
  })
  handle('dfy:update:inspect', (path: string) => inspectForInstall(path))
  handle('dfy:update:check', () => checkOnline())
  handle('dfy:update:download', () =>
    downloadOnline((progress) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send('dfy:update:progress', progress)
        }
      }
    })
  )
  handle('dfy:update:cancel-download', () => {
    download?.controller.abort()
  })
  handle('dfy:update:apply', async (path: string) => {
    const inspection = await inspectForInstall(path)
    if (!inspection.ok) {
      throw new Error(`update rejected: ${inspection.reason}`)
    }
    await startInstall(inspection)
    quitting = true
    await getDsh().stop()
    if (isWebLayer(inspection)) {
      // 界面更新包：重新打开大肥鱼就换上新界面（完整更新由安装程序 / 升级脚本重新打开）
      app.relaunch()
    }
    setTimeout(() => app.quit(), 300)
  })
  handle('dfy:data:info', () => dataDirInfo())
  handle('dfy:data:pick', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: '选择数据存放位置',
      properties: ['openDirectory', 'createDirectory'],
    })
    const path = result.filePaths[0]
    return result.canceled || !path ? null : planFor(path)
  })
  handle('dfy:data:plan-default', () => planFor(DEFAULT_DATA_DIR, true))
  handle('dfy:data:apply', (target: string, locale: string) =>
    applyDataDir(String(target), String(locale))
  )
  handle('dfy:data:open', async () => {
    await shell.openPath(currentDataDir())
  })
  handle('dfy:dsh:status', async () => {
    await ensureShellPath()
    return getDsh().status()
  })
  handle('dfy:dsh:install', (options: DshInstallOptions) => getDsh().install(options))
  handle('dfy:dsh:uninstall', () => getDsh().uninstall())
  handle('dfy:dsh:check-update', (registry: string) => getDsh().checkUpdate(registry))
  handle('dfy:dsh:update', (options: DshInstallOptions) => getDsh().update(options))
  handle('dfy:dsh:start', (options: { apiKey: string; workspace?: string }) => {
    if (options.workspace) {
      assertRoot(options.workspace)
    }
    // 手机上启动 DSH 时沿用这次的 API Key 和工作文件夹
    remote?.rememberLaunch({ apiKey: String(options.apiKey), workspace: options.workspace })
    return ensureShellPath().then(() => getDsh().start(options))
  })
  handle('dfy:dsh:stop', () => getDsh().stop())
  handle('dfy:dsh:open-browser', async () => {
    const url = getDsh().currentUrl
    if (url) {
      await shell.openExternal(url)
    }
  })
  handle('dfy:dsh:engine', () => engineInfo())
  handle('dfy:dsh:detect', async () => {
    await ensureShellPath()
    const downloadDir = engineDownloadDir()
    return (await detectExistingDsh({ downloadDir })).filter(
      (item) => !samePath(item.root, downloadDir)
    )
  })
  handle('dfy:dsh:pick-existing', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: '选择已安装的 DSH 所在的文件夹',
      // Mac：DSH 桌面版是一个 .app（应用程序包），要能直接选中它
      properties: IS_MAC ? ['openDirectory', 'openFile'] : ['openDirectory'],
      defaultPath: IS_MAC ? '/Applications' : undefined,
    })
    const path = result.filePaths[0]
    if (result.canceled || !path) {
      return null
    }
    await ensureShellPath()
    return inspectExistingDsh(path, { downloadDir: engineDownloadDir() })
  })
  handle('dfy:dsh:use-existing', (root: string, removeDownloaded: boolean) =>
    useExistingDsh(String(root), removeDownloaded === true)
  )
  handle('dfy:dsh:use-downloaded', () =>
    switchEngine((config) => ({ ...config, use: 'downloaded' }))
  )
  handle('dfy:dsh:pick-folder', async (): Promise<DshFolderPlan | null> => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: '选择下载 DSH 引擎的文件夹',
      properties: ['openDirectory', 'createDirectory'],
    })
    const path = result.filePaths[0]
    return result.canceled || !path ? null : planFolderFor(path)
  })
  handle('dfy:dsh:plan-default-folder', () =>
    planFolderFor(defaultEngineDir(app.getPath('userData')), true)
  )
  handle('dfy:dsh:set-folder', (target: string, removeOld: boolean) =>
    setEngineFolder(String(target), removeOld === true)
  )
  handle('dfy:remote:info', () => remote!.info())
  handle('dfy:remote:register', (relay: string, key: string) =>
    remote!.register(String(relay), String(key))
  )
  handle('dfy:remote:set-enabled', (enabled: boolean) => remote!.setEnabled(enabled === true))
  handle('dfy:remote:pair-offer', () => remote!.pairOffer())
  handle('dfy:remote:revoke', (deviceId: string) => remote!.revoke(String(deviceId)))
  handle('dfy:remote:revoke-all', () => remote!.revokeAll())
  handle('dfy:remote:rename', (name: string) => remote!.rename(String(name)))
  handle('dfy:remote:forget', () => remote!.forget())
  handle('dfy:remote:set-options', (options: { keepAwake?: boolean; notify?: boolean }) =>
    remote!.setOptions(options ?? {})
  )
  // 其他平台额度：DSH 的设置和 Key 在数据文件夹的 dsh-home 里（不管用哪个 DSH 引擎）；请求只发往认识的几家平台
  const dshHome = () => join(app.getPath('userData'), 'dsh-home')
  const quotaFetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) =>
    net.fetch(url, { headers: init.headers, signal: init.signal, cache: 'no-store' })
  handle('dfy:quota:dsh-sources', () => listDshQuotaSources(dshHome()))
  handle('dfy:quota:query', (request: QuotaQuery) => {
    if (request && 'route' in request && typeof request.route === 'string') {
      return queryDshQuota(dshHome(), request.route, quotaFetch)
    }
    if (request && 'target' in request && isQuotaTarget(request.target) && typeof request.key === 'string') {
      return fetchQuota(request.target, request.key.trim(), quotaFetch)
    }
    throw new Error('invalid quota query')
  })
  handle('dfy:background:info', () => tray!.info())
  handle('dfy:background:set', (options: { closeToTray?: boolean; openAtLogin?: boolean }) =>
    tray!.set(options ?? {})
  )
  handle('dfy:ws:pick', async () => {
    const result = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: '选择工作文件夹',
      properties: ['openDirectory', 'createDirectory'],
    })
    const path = result.filePaths[0]
    if (result.canceled || !path) {
      return null
    }
    allowedRoots.add(resolve(path))
    writeFileSync(rootsFile(), JSON.stringify([...allowedRoots]))
    return path
  })
  handle('dfy:ws:list', (root: string, dir: string) => listDir(assertRoot(root), dir))
  handle('dfy:ws:read', (root: string, path: string) => readText(assertRoot(root), path))
  handle('dfy:ws:write', (root: string, path: string, content: string) =>
    writeText(assertRoot(root), path, content)
  )
  handle('dfy:ws:remove', (root: string, path: string) => removePath(assertRoot(root), path))
  handle('dfy:ws:run', async (root: string, command: string, timeoutMs: number) => {
    const folder = assertRoot(root)
    await ensureShellPath()
    return runCommand(folder, command, Math.min(Math.max(Number(timeoutMs) || 120_000, 1000), 600_000))
  })
}

// ---------- app:// 协议：从安装包内的 web 目录提供页面 ----------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}

const registerProtocol = () => {
  protocol.handle('app', async (request) => {
    const { pathname } = new URL(request.url)
    const root = normalize(WEB_ROOT)
    let file = normalize(join(root, decodeURIComponent(pathname)))
    if (!file.startsWith(root + sep) || !existsSync(file)) {
      file = join(root, 'index.html')
    }
    const response = await net.fetch(pathToFileURL(file).toString())
    const headers = new Headers(response.headers)
    headers.set('Content-Type', MIME[extname(file)] ?? 'application/octet-stream')
    return new Response(response.body, { status: response.status, headers })
  })
}

// ---------- 启动 ----------

const smokeTest = async (file: string) => {
  const window = createMainWindow()
  await new Promise<void>((resolveLoad) =>
    window.webContents.once('did-finish-load', () => resolveLoad())
  )
  const deadline = Date.now() + 30_000
  let version: string | undefined
  while (Date.now() < deadline) {
    version = (await window.webContents.executeJavaScript(
      'document.documentElement.dataset.dafeiyuVersion || ""'
    )) as string
    if (version) {
      break
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  const hasBridge = (await window.webContents.executeJavaScript(
    'typeof window.dafeiyuDesktop === "object"'
  )) as boolean
  // 测试数据搬移：读出上次冒烟测试留下的标记，再写一个新的（确认聊天记录所在的 Chromium 存储跟着搬了过去）
  const storageMarker = (await window.webContents.executeJavaScript(`(() => {
    const key = 'dafeiyu:smoke-marker'
    const previous = localStorage.getItem(key)
    const next = String(Date.now())
    localStorage.setItem(key, next)
    return { previous, next }
  })()`)) as { previous: string | null; next: string }
  session.defaultSession.flushStorageData()
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 1000))
  const title = window.webContents.getTitle()
  const image = await window.webContents.capturePage()
  writeFileSync(`${file}.png`, image.toPNG())
  writeResult(file, {
    ok: version === VERSION && hasBridge,
    version,
    hasBridge,
    title,
    webLayer: WEB.layer?.version ?? null,
    userData: app.getPath('userData'),
    storageMarker,
  })
  app.exit(version === VERSION && hasBridge ? 0 : 1)
}

const main = async () => {
  try {
    if (await cliMode()) {
      return
    }
  } catch (error) {
    // 命令行模式出错时退出（否则测试脚本会一直等待）
    console.error(error)
    writeResult(argValue('result'), {
      error: error instanceof Error ? error.message : String(error),
    })
    app.exit(1)
    return
  }
  const smoke = argValue('smoke-test')
  if (!smoke && !app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', () => {
    // 再次打开大肥鱼（包括窗口在后台隐藏着时）：显示已有的窗口
    if (moveWindow && !moveWindow.isDestroyed()) {
      moveWindow.focus()
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      showMainWindow()
    }
  })
  await app.whenReady()
  if (IS_MAC) {
    setupMacMenu()
  } else {
    Menu.setApplicationMenu(null)
  }
  if (startup.kind === 'move') {
    await runMoveWindow(startup.pending)
    return
  }
  if (startup.kind === 'missing') {
    await handleMissingDataDir(startup.dataDir)
    return
  }
  await mkdir(app.getPath('userData'), { recursive: true })
  ensureMarker(app.getPath('userData'))
  // 上次搬移数据时用过的临时文件夹
  for (const dir of [moveSessionDir(), missingSessionDir()]) {
    void rm(dir, { recursive: true, force: true }).catch(() => {})
  }
  loadRoots()
  registerProtocol()
  registerIpc()
  if (smoke) {
    await smokeTest(smoke)
    return
  }
  setupBackground()
  // 开机时在后台启动：窗口先不显示，从托盘（Mac：菜单栏图标或程序坞）打开。
  // Mac 的登录项不能带参数，用 wasOpenedAtLogin 判断
  const hidden =
    process.argv.includes(HIDDEN_ARG) ||
    (IS_MAC && app.getLoginItemSettings().wasOpenedAtLogin === true)
  const window = createMainWindow({ hidden })
  window.once('ready-to-show', () => {
    reportLastMove(window)
    reportMacUpdateFailure(window)
    if (!hidden) {
      void offerMoveToApplications()
    }
  })
  app.on('activate', () => {
    showMainWindow()
  })
}

app.on('window-all-closed', () => {
  void dsh?.stop().finally(() => app.quit())
  if (!dsh) {
    app.quit()
  }
})

// 退出大肥鱼时先把 DSH 停干净（连同它派生的进程），再真正退出：
// 不等的话大肥鱼一退出，Windows 上只有 DSH 本身跟着结束，它派生的进程会留下来继续占着 DSH 的文件
let dshStoppedForQuit = false
app.on('before-quit', (event) => {
  quitting = true
  remote?.shutdown()
  if (dsh?.isRunning && !dshStoppedForQuit) {
    event.preventDefault()
    dshStoppedForQuit = true
    const running = dsh
    void Promise.race([running.stop(), new Promise((resolve) => setTimeout(resolve, 45_000))]).finally(() => app.quit())
  }
})

void main()
