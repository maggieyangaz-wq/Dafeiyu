import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  shell,
  type IpcMainInvokeEvent,
} from 'electron'
import type { DshEvent, DshInstallOptions } from '../../src/platform/desktopApi.js'
import { DshCore } from './dshCore.js'
import { listDir, readText, removePath, runCommand, writeText } from './localWorkspace.js'
import { extractInstaller, inspectUpdate, launchInstaller } from './update.js'

const APP_ORIGIN = 'app://dafeiyu'
const WEB_ROOT = join(__dirname, 'web')
const VERSION = app.getVersion()

app.setName('Dafeiyu')
if (process.platform === 'win32') {
  app.setAppUserModelId('com.dafeiyu.app')
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
  },
])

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
    writeResult(printVersion || undefined, { version: VERSION, exe: process.execPath })
    app.exit(0)
    return true
  }
  const inspectPath = argValue('inspect-update')
  if (inspectPath) {
    const result = await inspectUpdate(inspectPath, VERSION)
    writeResult(argValue('result'), result)
    app.exit(result.ok ? 0 : 1)
    return true
  }
  const applyPath = argValue('apply-update')
  if (applyPath) {
    const result = await inspectUpdate(applyPath, VERSION)
    if (!result.ok) {
      writeResult(argValue('result'), result)
      app.exit(1)
      return true
    }
    const installer = await extractInstaller(result)
    writeResult(argValue('result'), { ...result, installer })
    launchInstaller(installer)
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
let dshWindow: BrowserWindow | null = null

const isAppUrl = (url: string) => url.startsWith(`${APP_ORIGIN}/`)

const guardNavigation = (window: BrowserWindow, allow: (url: string) => boolean) => {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (!allow(url)) {
      event.preventDefault()
      if (/^https?:\/\//.test(url)) {
        void shell.openExternal(url)
      }
    }
  })
}

const createMainWindow = () => {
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
    },
  })
  if (state.maximized) {
    window.maximize()
  }
  window.once('ready-to-show', () => window.show())
  guardNavigation(window, isAppUrl)
  window.on('close', () => {
    const bounds = window.getNormalBounds()
    try {
      writeFileSync(stateFile(), JSON.stringify({ ...bounds, maximized: window.isMaximized() }))
    } catch {
      // 忽略
    }
  })
  window.on('closed', () => {
    mainWindow = null
  })
  void window.loadURL(`${APP_ORIGIN}/index.html`)
  mainWindow = window
  return window
}

// ---------- DSH 引擎 ----------

const sendDshEvent = (event: DshEvent) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('dfy:dsh:event', event)
    }
  }
}

let dsh: DshCore | null = null
const getDsh = () =>
  (dsh ??= new DshCore({
    baseDir: join(app.getPath('userData'), 'dsh-engine'),
    homeDir: join(app.getPath('userData'), 'dsh-home'),
    fetch: (url) => net.fetch(url),
    emit: sendDshEvent,
  }))

const openDshWindow = () => {
  const url = getDsh().currentUrl
  if (!url) {
    throw new Error('DSH is not running')
  }
  if (dshWindow && !dshWindow.isDestroyed()) {
    dshWindow.focus()
    return
  }
  const origin = new URL(url).origin
  dshWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    title: '大肥鱼 · DSH 工作台',
    autoHideMenuBar: true,
    webPreferences: { partition: 'persist:dsh', contextIsolation: true, sandbox: true },
  })
  guardNavigation(dshWindow, (target) => target.startsWith(origin))
  dshWindow.on('closed', () => {
    dshWindow = null
  })
  void dshWindow.loadURL(url)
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
    return result.canceled || !path ? null : inspectUpdate(path, VERSION)
  })
  handle('dfy:update:inspect', (path: string) => inspectUpdate(path, VERSION))
  handle('dfy:update:apply', async (path: string) => {
    const inspection = await inspectUpdate(path, VERSION)
    if (!inspection.ok) {
      throw new Error(`update rejected: ${inspection.reason}`)
    }
    const installer = await extractInstaller(inspection)
    launchInstaller(installer)
    await getDsh().stop()
    setTimeout(() => app.quit(), 300)
  })
  handle('dfy:dsh:status', () => getDsh().status())
  handle('dfy:dsh:install', (options: DshInstallOptions) => getDsh().install(options))
  handle('dfy:dsh:uninstall', () => getDsh().uninstall())
  handle('dfy:dsh:start', (options: { apiKey: string; workspace?: string }) => {
    if (options.workspace) {
      assertRoot(options.workspace)
    }
    return getDsh().start(options)
  })
  handle('dfy:dsh:stop', () => getDsh().stop())
  handle('dfy:dsh:open-window', () => openDshWindow())
  handle('dfy:dsh:open-browser', async () => {
    const url = getDsh().currentUrl
    if (url) {
      await shell.openExternal(url)
    }
  })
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
  handle('dfy:ws:write', (root: string, path: string, content: string) => writeText(assertRoot(root), path, content))
  handle('dfy:ws:remove', (root: string, path: string) => removePath(assertRoot(root), path))
  handle('dfy:ws:run', (root: string, command: string, timeoutMs: number) =>
    runCommand(assertRoot(root), command, Math.min(Math.max(Number(timeoutMs) || 120_000, 1000), 600_000))
  )
}

// ---------- app:// 协议：从安装包内的 web 目录提供页面 ----------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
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
  await new Promise<void>((resolveLoad) => window.webContents.once('did-finish-load', () => resolveLoad()))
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
  const hasBridge = (await window.webContents.executeJavaScript('typeof window.dafeiyuDesktop === "object"')) as boolean
  const title = window.webContents.getTitle()
  const image = await window.webContents.capturePage()
  writeFileSync(`${file}.png`, image.toPNG())
  writeResult(file, { ok: version === VERSION && hasBridge, version, hasBridge, title })
  app.exit(version === VERSION && hasBridge ? 0 : 1)
}

const main = async () => {
  if (await cliMode()) {
    return
  }
  const smoke = argValue('smoke-test')
  if (!smoke && !app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore()
      }
      mainWindow.focus()
    }
  })
  await app.whenReady()
  await mkdir(app.getPath('userData'), { recursive: true })
  Menu.setApplicationMenu(null)
  loadRoots()
  registerProtocol()
  registerIpc()
  if (smoke) {
    await smokeTest(smoke)
    return
  }
  createMainWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow()
    }
  })
}

app.on('window-all-closed', () => {
  void dsh?.stop().finally(() => app.quit())
  if (!dsh) {
    app.quit()
  }
})

app.on('before-quit', () => {
  void dsh?.stop()
})

void main()
