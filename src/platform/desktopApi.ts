/**
 * Windows 桌面端（Electron）通过 preload 暴露给页面的接口。
 * 实现在 desktop/src/preload.ts，两边共用这份类型。
 */

export type UpdateRejectReason =
  | 'unreadable'
  | 'bad-manifest'
  | 'wrong-app'
  | 'wrong-platform'
  | 'older'
  | 'same'
  | 'checksum'
  /** 在线更新：下载失败或被取消 */
  | 'download'
  | 'cancelled'
  /** 在线更新：发布页缺少更新包或 SHA256SUMS.txt，或其中的版本与发布不一致 */
  | 'release-incomplete'

export type UpdatePackageManifest = {
  app: 'dafeiyu'
  kind: 'windows-installer'
  platform: string
  arch: string
  version: string
  versionCode: number
  file: string
  sha256: string
  size: number
  createdAt: string
  commit?: string
}

export type UpdateInspection =
  | { ok: true; path: string; currentVersion: string; manifest: UpdatePackageManifest }
  | {
      ok: false
      path: string
      currentVersion: string
      reason: UpdateRejectReason
      detail?: string
      manifest?: UpdatePackageManifest
    }

/** 在线更新：GitHub Releases 上最新的正式版 */
export type OnlineRelease = {
  version: string
  /** 发布说明（Markdown） */
  notes: string
  publishedAt?: string
  pageUrl: string
  /** 更新包文件名 Dafeiyu-X.Y.Z-Windows-x64-Update.zip */
  assetName: string
  /** 更新包大小（字节），未知时为 0 */
  size: number
}

export type OnlineCheckResult =
  | { status: 'latest'; currentVersion: string; latestVersion: string }
  | { status: 'available'; currentVersion: string; release: OnlineRelease }
  | { status: 'error'; currentVersion: string; message: string }

export type UpdateDownloadProgress = { version: string; received: number; total: number }

export type DshState =
  | 'not-installed'
  | 'installing'
  | 'installed'
  | 'starting'
  | 'running'
  | 'stopped'
  | 'error'

export type DshStatus = {
  state: DshState
  /** 已安装的 dsh 版本 */
  dshVersion?: string
  nodeVersion?: string
  /** 运行中时带 token 的访问地址 */
  url?: string
  workspace?: string
  error?: string
  installDir: string
}

export type DshEvent =
  | { type: 'status'; status: DshStatus }
  | { type: 'log'; line: string }
  | { type: 'progress'; stage: string; percent?: number }

export type DshInstallOptions = {
  /** npm 源，例如 https://registry.npmjs.org 或 https://registry.npmmirror.com */
  registry: string
  /** Node.js 下载源，例如 https://nodejs.org/dist 或 https://npmmirror.com/mirrors/node */
  nodeMirror: string
}

export type LocalFileEntry = { path: string; type: 'file' | 'dir'; size: number; mtime: number }

export type CommandResult = {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export type DesktopInfo = {
  version: string
  platform: string
  arch: string
  electron: string
  chrome: string
  userData: string
}

export type DesktopApi = {
  getInfo(): Promise<DesktopInfo>
  openExternal(url: string): Promise<void>
  update: {
    /** 弹出文件选择框并校验更新包；取消返回 null */
    pick(): Promise<UpdateInspection | null>
    inspect(path: string): Promise<UpdateInspection>
    /** 校验通过后启动安装程序并退出应用 */
    apply(path: string): Promise<void>
    /** 拖放文件的本地路径 */
    pathForFile(file: File): string
    /** 在线更新：从 GitHub Releases 检查最新正式版 */
    check(): Promise<OnlineCheckResult>
    /**
     * 下载最近一次检查到的新版本更新包，用发布页的 SHA256SUMS.txt 与包内 manifest 双重校验。
     * 通过后返回 ok 的校验结果，再调用 apply(path) 安装（与上传更新包走同一流程）。
     */
    download(): Promise<UpdateInspection>
    cancelDownload(): Promise<void>
    onProgress(listener: (progress: UpdateDownloadProgress) => void): () => void
  }
  dsh: {
    status(): Promise<DshStatus>
    install(options: DshInstallOptions): Promise<DshStatus>
    uninstall(): Promise<DshStatus>
    start(options: { apiKey: string; workspace?: string }): Promise<DshStatus>
    stop(): Promise<DshStatus>
    openWindow(): Promise<void>
    openInBrowser(): Promise<void>
    onEvent(listener: (event: DshEvent) => void): () => void
  }
  workspace: {
    pick(): Promise<string | null>
    list(root: string, dir: string): Promise<LocalFileEntry[]>
    read(root: string, path: string): Promise<string>
    write(root: string, path: string, content: string): Promise<void>
    remove(root: string, path: string): Promise<void>
    run(root: string, command: string, timeoutMs: number): Promise<CommandResult>
  }
}

declare global {
  interface Window {
    dafeiyuDesktop?: DesktopApi
  }
}
