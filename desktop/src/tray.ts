/**
 * 后台常驻：系统托盘图标和菜单（Mac：屏幕顶部菜单栏右侧的图标）、关闭窗口时留在后台、开机时在后台启动。
 * 设置保存在数据文件夹的 background.json；开机启动由系统的登录项记录（Windows 注册表 / Mac 登录项）。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import type { BackgroundInfo, DshState, RemoteInfo } from '../../src/platform/desktopApi.js'

/** 开机启动时带上这个参数：不显示窗口（Mac 的登录项不能带参数，main.ts 用 wasOpenedAtLogin 判断） */
export const HIDDEN_ARG = '--hidden'

export type TrayDeps = {
  dataDir(): string
  /** 32px 托盘图标（网页包里的 favicon） */
  iconPath: string
  zh(): boolean
  showWindow(): void
  openRemoteSettings(): void
  quit(): void
  dsh(): { state: DshState; canStart: boolean }
  startDsh(): void
  stopDsh(): void
  openDsh(): void
  remote(): RemoteInfo
  setRemoteEnabled(enabled: boolean): void
}

export class AppTray {
  private tray: Tray | null = null
  private hintShown = false

  constructor(private readonly deps: TrayDeps) {}

  private file() {
    return join(this.deps.dataDir(), 'background.json')
  }

  private read(): { closeToTray?: boolean; hintShown?: boolean } {
    try {
      return existsSync(this.file()) ? JSON.parse(readFileSync(this.file(), 'utf8')) : {}
    } catch {
      return {}
    }
  }

  private write(change: { closeToTray?: boolean; hintShown?: boolean }) {
    try {
      writeFileSync(this.file(), `${JSON.stringify({ ...this.read(), ...change }, null, 2)}\n`)
    } catch {
      // 忽略
    }
  }

  info(): BackgroundInfo {
    return {
      closeToTray: this.read().closeToTray !== false,
      openAtLogin:
        process.platform === 'win32' || process.platform === 'darwin'
          ? app.getLoginItemSettings({ args: [HIDDEN_ARG] }).openAtLogin
          : false,
    }
  }

  set(options: Partial<BackgroundInfo>): BackgroundInfo {
    if (typeof options.closeToTray === 'boolean') {
      this.write({ closeToTray: options.closeToTray })
    }
    if (
      typeof options.openAtLogin === 'boolean' &&
      (process.platform === 'win32' || process.platform === 'darwin')
    ) {
      app.setLoginItemSettings({ openAtLogin: options.openAtLogin, args: [HIDDEN_ARG] })
    }
    this.refresh()
    return this.info()
  }

  /** 关闭主窗口时是否只隐藏 */
  get closeToTray() {
    return this.tray !== null && this.info().closeToTray
  }

  create() {
    if (this.tray) {
      return
    }
    const source = nativeImage.createFromPath(this.deps.iconPath)
    const icon = source.isEmpty() ? source : source.resize({ width: 16, height: 16 })
    if (!source.isEmpty()) {
      icon.addRepresentation({ scaleFactor: 2, width: 32, height: 32, buffer: source.toPNG() })
    }
    this.tray = new Tray(icon)
    // Mac 上点菜单栏图标是打开菜单（菜单第一项就是「打开大肥鱼」），不另外弹出窗口
    if (process.platform !== 'darwin') {
      this.tray.on('click', () => this.deps.showWindow())
      this.tray.on('double-click', () => this.deps.showWindow())
    }
    this.hintShown = this.read().hintShown === true
    this.refresh()
  }

  destroy() {
    this.tray?.destroy()
    this.tray = null
  }

  /** 第一次关闭窗口后提示一次：大肥鱼还在后台 */
  hiddenHint() {
    if (this.hintShown || !this.tray || process.platform !== 'win32') {
      return
    }
    this.hintShown = true
    this.write({ hintShown: true })
    const zh = this.deps.zh()
    this.tray.displayBalloon({
      iconType: 'info',
      title: zh ? '大肥鱼还在后台运行' : 'Dafeiyu is still running',
      content: zh
        ? 'DSH 和远程操控会继续工作。点托盘里的大肥鱼图标打开窗口，右键可以退出。'
        : 'DSH and remote control keep working. Click the Dafeiyu tray icon to open it; right-click to quit.',
    })
  }

  refresh() {
    if (!this.tray) {
      return
    }
    const zh = this.deps.zh()
    const dsh = this.deps.dsh()
    const remote = this.deps.remote()
    const background = this.info()
    const dshLabel: Record<DshState, [string, string]> = {
      'not-installed': ['未安装', 'not installed'],
      installing: ['正在安装…', 'installing…'],
      moving: ['正在搬移…', 'moving…'],
      installed: ['未启动', 'not running'],
      starting: ['正在启动…', 'starting…'],
      running: ['运行中', 'running'],
      stopped: ['未启动', 'not running'],
      error: ['出错了', 'error'],
    }
    const remoteLabel = (): string => {
      if (!remote.enabled) {
        return zh ? '未开启' : 'off'
      }
      switch (remote.status) {
        case 'online':
          return zh
            ? `已连接 · ${remote.devices.length} 台手机`
            : `connected · ${remote.devices.length} phone(s)`
        case 'connecting':
          return zh ? '正在连接…' : 'connecting…'
        case 'offline':
          return zh ? '连不上，稍后自动重试' : 'offline, retrying'
        default:
          return zh ? '需要重新开启' : 'needs to be turned on again'
      }
    }
    const running = dsh.state === 'running'
    const items: MenuItemConstructorOptions[] = [
      { label: zh ? '打开大肥鱼' : 'Open Dafeiyu', click: () => this.deps.showWindow() },
      { type: 'separator' },
      { label: `DSH：${zh ? dshLabel[dsh.state][0] : dshLabel[dsh.state][1]}`, enabled: false },
      ...(running
        ? ([
            {
              label: zh ? '打开 DSH 工作台' : 'Open DSH workbench',
              click: () => this.deps.openDsh(),
            },
            { label: zh ? '停止 DSH' : 'Stop DSH', click: () => this.deps.stopDsh() },
          ] satisfies MenuItemConstructorOptions[])
        : dsh.canStart &&
            (dsh.state === 'installed' || dsh.state === 'stopped' || dsh.state === 'error')
          ? ([
              { label: zh ? '启动 DSH' : 'Start DSH', click: () => this.deps.startDsh() },
            ] satisfies MenuItemConstructorOptions[])
          : []),
      { type: 'separator' },
      {
        label: `${zh ? '远程操控' : 'Remote control'}：${remoteLabel()}`,
        type: 'checkbox',
        checked: remote.enabled,
        click: () => {
          if (remote.registered) {
            this.deps.setRemoteEnabled(!remote.enabled)
          } else {
            this.deps.openRemoteSettings()
          }
        },
      },
      ...remote.active.map(
        (device): MenuItemConstructorOptions => ({
          label: zh ? `正在远程操控：${device.name}` : `In use from: ${device.name}`,
          enabled: false,
        })
      ),
      {
        label: zh ? '远程操控设置…' : 'Remote control settings…',
        click: () => this.deps.openRemoteSettings(),
      },
      { type: 'separator' },
      {
        label: zh ? '关闭窗口时留在后台' : 'Keep running when the window is closed',
        type: 'checkbox',
        checked: background.closeToTray,
        click: () => this.set({ closeToTray: !background.closeToTray }),
      },
      ...(process.platform === 'win32' || process.platform === 'darwin'
        ? ([
            {
              label: zh ? '开机时在后台启动' : 'Start in the background when I sign in',
              type: 'checkbox',
              checked: background.openAtLogin,
              click: () => this.set({ openAtLogin: !background.openAtLogin }),
            },
          ] satisfies MenuItemConstructorOptions[])
        : []),
      { type: 'separator' },
      { label: zh ? '退出大肥鱼' : 'Quit Dafeiyu', click: () => this.deps.quit() },
    ]
    this.tray.setContextMenu(Menu.buildFromTemplate(items))
    const active = remote.active.map((device) => device.name).join('、')
    this.tray.setToolTip(
      active
        ? zh
          ? `大肥鱼 · ${active} 正在远程操控`
          : `Dafeiyu · in use from ${active}`
        : zh
          ? '大肥鱼'
          : 'Dafeiyu'
    )
  }
}
