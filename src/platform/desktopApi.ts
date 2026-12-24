/**
 * 桌面端（Windows / Mac，Electron）通过 preload 暴露给页面的接口。
 * 实现在 desktop/src/preload.ts，两边共用这份类型。
 */
import type { PairOffer, RemoteDevice } from '../../remote/src/protocol.js'
import type { QuotaSnapshot, QuotaSnapshotItem } from '../services/quota/providers.js'

export type { PairOffer, RemoteDevice }

/** DSH 里一个第三方模型提供方的额度（不带 Key） */
export type DshQuotaItem = QuotaSnapshotItem

/** 电脑上最近一次查到的 DSH 第三方模型额度；也通过远程操控交给配对的手机 */
export type DshQuotaSnapshot = QuotaSnapshot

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
  /** Mac：大肥鱼不在能写入的位置（没拖进「应用程序」、直接从磁盘映像打开等），换不了新版 */
  | 'app-location'
  /** 只更新界面的小更新包，但它要配新版电脑端程序（电脑端程序指纹不同），需要完整更新包 */
  | 'needs-full-update'
  /** 更新包没有发布密钥的签名，或签名后被改过：不是我们发布的原包 */
  | 'bad-signature'

export type UpdatePackageManifest = {
  app: 'dafeiyu'
  /**
   * Windows：NSIS 安装程序；Mac：用 ditto 压缩的 Dafeiyu.app；
   * web-layer：Windows / Mac 通用、只更新界面的小更新包（file 是界面文件压缩包）
   */
  kind: 'windows-installer' | 'macos-app' | 'web-layer'
  platform: string
  arch: string
  version: string
  versionCode: number
  file: string
  sha256: string
  size: number
  createdAt: string
  commit?: string
  /** web-layer：电脑端程序指纹（scripts/lib/shell-id.mjs），已安装的程序指纹相同才能用 */
  shell?: string
  /** web-layer：界面文件个数 */
  files?: number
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
  /** 更新包文件名 Dafeiyu-X.Y.Z-Windows-x64-Update.zip / Dafeiyu-X.Y.Z-macOS-arm64-Update.zip */
  assetName: string
  /** 更新包大小（字节），未知时为 0 */
  size: number
  /** full：完整更新包；web-layer：电脑端程序没变，只更新界面的小更新包 */
  kind?: 'full' | 'web-layer'
}

export type OnlineCheckResult =
  | { status: 'latest'; currentVersion: string; latestVersion: string }
  | { status: 'available'; currentVersion: string; release: OnlineRelease }
  /** Mac：新版本已发布，但 Mac 安装包还没补上（发版时 GitHub 没有空闲的 Mac 机器，见 release.yml） */
  | { status: 'preparing'; currentVersion: string; latestVersion: string }
  | { status: 'error'; currentVersion: string; message: string }

export type UpdateDownloadProgress = { version: string; received: number; total: number }

export type DshState =
  | 'not-installed'
  | 'installing'
  /** 正在把大肥鱼下载的引擎搬到新的下载文件夹 */
  | 'moving'
  | 'installed'
  | 'starting'
  | 'running'
  | 'stopped'
  | 'error'

/**
 * 电脑上已有的 DSH：
 *   desktop  DeepSeek Harness 桌面版（官方安装包），用它自带的 dsh 命令启动
 *   npm      npm 安装的 @deepseek-ai/dsh（例如 npm i -g），用电脑上的 Node.js 运行
 *   dafeiyu  另一份大肥鱼下载的引擎（例如以前的数据文件夹里的 dsh-engine）
 */
export type ExistingDshKind = 'desktop' | 'npm' | 'dafeiyu'

export type ExistingDsh = {
  kind: ExistingDshKind
  /** 显示给用户的位置：桌面版的安装文件夹，或 dsh 包所在的文件夹 */
  root: string
  /** 启动用的程序（DeepSeek Harness.exe 或 node.exe） */
  command: string
  /** 放在 `web --no-open …` 前面的参数 */
  args: string[]
  env: Record<string, string>
  dshVersion?: string
  nodeVersion?: string
}

export type ExistingDshRejectReason =
  /** 文件夹里没有找到 DSH */
  | 'not-found'
  /** 找到了 npm 安装的 dsh，但电脑上没有 Node.js */
  | 'no-node'
  /** 电脑上的 Node.js 版本低于 dsh 要求的 24.9 */
  | 'old-node'
  /** 这就是大肥鱼现在的下载文件夹 */
  | 'is-current'

export type ExistingDshCheck =
  | { ok: true; dsh: ExistingDsh }
  | {
      ok: false
      reason: ExistingDshRejectReason
      path: string
      dshVersion?: string
      nodeVersion?: string
    }

/** 用哪个 DSH 引擎、大肥鱼下载的引擎放在哪里 */
export type DshEngineInfo = {
  /** downloaded：大肥鱼下载的引擎；existing：电脑上已有的 DSH */
  use: 'downloaded' | 'existing'
  /** 大肥鱼下载引擎的文件夹 */
  downloadDir: string
  /** 下载文件夹是默认位置（数据文件夹里的 dsh-engine，跟着数据存放位置一起搬） */
  downloadDirIsDefault: boolean
  /** 下载文件夹里有装好的引擎 */
  downloaded: boolean
  /** 选过的已有 DSH（改回下载的引擎后也保留，方便再切回来） */
  existing?: ExistingDsh
  /** 已有的 DSH 现在还在不在（可能被卸载或移动了） */
  existingAvailable?: boolean
}

export type DshFolderRejectReason =
  | 'same'
  | 'inside-current'
  /** 选在了数据文件夹里面（想跟着数据走请恢复默认位置） */
  | 'inside-data'
  | 'inside-install'
  | 'temp'
  | 'network'
  | 'not-empty'
  | 'not-writable'
  | 'no-space'
  | 'busy'

/** 更改大肥鱼下载引擎的文件夹 */
export type DshFolderPlan =
  | {
      ok: true
      /**
       * move：把已下载的引擎搬过去；use-existing：那里已经有大肥鱼下载的引擎，直接用；
       * empty：还没下载过，以后下载到那里
       */
      mode: 'move' | 'use-existing' | 'empty'
      current: string
      target: string
      /** 目标是默认位置（数据文件夹里的 dsh-engine） */
      targetIsDefault: boolean
      /** 原来的位置有装好的引擎 */
      currentInstalled: boolean
      /** 要搬的大小（字节） */
      sizeBytes: number
      sameVolume: boolean
    }
  | {
      ok: false
      reason: DshFolderRejectReason
      target: string
      needBytes?: number
      freeBytes?: number
    }

export type DshStatus = {
  state: DshState
  /** 已安装的 dsh 版本 */
  dshVersion?: string
  nodeVersion?: string
  /** 运行中时带 token 的访问地址 */
  url?: string
  /** 正在运行的 DSH 所在的工作文件夹 */
  workspace?: string
  /** DSH 的默认工作区，没选工作文件夹时也在这里启动：数据存放位置里的 deepseek-harness\default-workspace */
  defaultWorkspace?: string
  error?: string
  /** 引擎所在的文件夹（大肥鱼的下载文件夹，或已有 DSH 的位置） */
  installDir: string
  /** 正在使用电脑上已有的 DSH 时：是哪一个、现在还在不在 */
  existing?: ExistingDsh & { available: boolean }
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

/** 大肥鱼下载的 dsh 有没有官方新版 */
export type DshUpdateInfo = {
  /** 现在装的 dsh 版本 */
  current?: string
  /** npm 源上官方最新的正式发布版（latest 标签） */
  latest: string
  /** latest 比现在装的新 */
  newer: boolean
  /** 新版要求的 Node.js 版本（package.json 的 engines.node） */
  nodeRange?: string
  /** 现在的 Node.js 满足新版的要求；不满足时更新会顺便换成满足要求的 Node.js 24 */
  nodeOk: boolean
}

export type LocalFileEntry = { path: string; type: 'file' | 'dir'; size: number; mtime: number }

export type CommandResult = {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

/** 数据存放位置（聊天记录、设置、DSH 数据，以及放在默认位置的 DSH 引擎都在这个文件夹里） */
export type DataDirInfo = {
  /** 正在使用的数据文件夹 */
  current: string
  /** 默认位置 %APPDATA%\Dafeiyu */
  defaultDir: string
  isDefault: boolean
}

export type DataDirRejectReason =
  /** 选的就是现在的位置 */
  | 'same'
  /** 选在了现在的数据文件夹里面 */
  | 'inside-current'
  /** 选在了大肥鱼的安装文件夹里（升级时会被替换） */
  | 'inside-install'
  /** 系统临时文件夹（可能被自动清理） */
  | 'temp'
  /** 网络位置（\\服务器\共享） */
  | 'network'
  /** 文件夹里已经有别的文件 */
  | 'not-empty'
  /** 没有写入权限 */
  | 'not-writable'
  /** 磁盘空间不够 */
  | 'no-space'
  /** 正在搬移数据 */
  | 'busy'

export type DataDirPlan =
  | {
      ok: true
      /** move：搬过去并删除旧位置的数据；use-existing：目标文件夹已有大肥鱼数据，直接改用 */
      mode: 'move' | 'use-existing'
      current: string
      target: string
      /** 目标是不是默认位置 */
      targetIsDefault: boolean
      /** 要搬的数据大小（字节，不含可重建的缓存） */
      sizeBytes: number
      /** 同一个磁盘内移动（很快） */
      sameVolume: boolean
    }
  | {
      ok: false
      reason: DataDirRejectReason
      target: string
      needBytes?: number
      freeBytes?: number
      detail?: string
    }

/**
 * 远程操控（手机通过中转使用这台电脑上的 DSH）：
 *   connecting 正在连中转；online 已连上；offline 连不上，稍后自动重试；
 *   unauthorized 中转上没有这台电脑了（需要重新开启）；stopped 没有开启
 */
export type RemoteStatus = 'connecting' | 'online' | 'offline' | 'unauthorized' | 'stopped'

/** 正在用远程操控的手机 */
export type RemoteActiveDevice = { id: string; name: string; platform: string }

export type RemoteInfo = {
  /** 自己部署的中转地址（https://…），没填过时为空；安装包里不带任何中转地址 */
  relay?: string
  /** 这台电脑已在中转上登记（填过中转地址和注册口令） */
  registered: boolean
  /** 远程操控开关 */
  enabled: boolean
  status: RemoteStatus
  error?: string
  /** 手机上显示的电脑名称 */
  pcName: string
  devices: RemoteDevice[]
  active: RemoteActiveDevice[]
  /** 远程操控开启时防止电脑睡眠（只在接通电源时） */
  keepAwake: boolean
  /** 正在用电池：不防止睡眠 */
  onBattery: boolean
  /** 有手机开始远程操控时在电脑上通知 */
  notify: boolean
  /** 手机能不能启动 DSH：在电脑上启动过一次（记下了 API Key 和工作文件夹） */
  canStartDsh: boolean
}

/**
 * bad-relay 地址不对或不是大肥鱼的中转；bad-key 注册口令不对；
 * registration-disabled 中转没有设置注册口令；network 连不上
 */
export type RemoteRegisterError = 'bad-relay' | 'bad-key' | 'registration-disabled' | 'network'

export type RemoteEvent =
  | { type: 'info'; info: RemoteInfo }
  /** 一台手机配对成功 */
  | { type: 'paired'; name: string }

/** 后台常驻：关闭窗口时留在系统托盘、开机时在后台启动 */
export type BackgroundInfo = {
  closeToTray: boolean
  openAtLogin: boolean
}

export type DesktopInfo = {
  version: string
  platform: string
  arch: string
  electron: string
  chrome: string
  userData: string
}

/** 托盘菜单要求页面切到的地方：remote-settings「远程操控设置…」；dsh「打开 DSH 工作台」 */
/** 托盘 / Mac 菜单栏要页面切到的位置 */
export type NavigateTarget = 'remote-settings' | 'dsh' | 'settings'

export type DesktopApi = {
  /** 运行的系统：win32（Windows）或 darwin（Mac），页面据此显示各自的说明 */
  platform: string
  getInfo(): Promise<DesktopInfo>
  openExternal(url: string): Promise<void>
  /** 托盘菜单要求页面打开某个设置或页面 */
  onNavigate(listener: (target: NavigateTarget) => void): () => void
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
    /** 查官方有没有比现在装的更新的 dsh（只查大肥鱼下载的引擎） */
    checkUpdate(registry: string): Promise<DshUpdateInfo>
    /**
     * 把大肥鱼下载的 dsh 更新到官方最新版：会先停止 DSH；只换 dsh 包，Node.js 满足新版要求时不重新下载；
     * 会话和设置（DSH_HOME）不动。新版装好、核对过版本号才替换旧的，失败时旧的照常能用。
     */
    update(options: DshInstallOptions): Promise<DshStatus>
    start(options: { apiKey: string; workspace?: string }): Promise<DshStatus>
    stop(): Promise<DshStatus>
    /** 在系统浏览器里打开正在运行的 DSH 工作台（工作台本身内嵌在 DSH 引擎页面里） */
    openInBrowser(): Promise<void>
    onEvent(listener: (event: DshEvent) => void): () => void
    /** 用哪个引擎、下载的引擎放在哪里 */
    engine(): Promise<DshEngineInfo>
    /** 自动查找电脑上已装好的 DSH（DSH 桌面版、npm 安装的 dsh） */
    detect(): Promise<ExistingDsh[]>
    /** 选一个文件夹，检查里面有没有能用的 DSH；取消返回 null */
    pickExisting(): Promise<ExistingDshCheck | null>
    /** 改用电脑上已有的 DSH（会重新检查 root）；removeDownloaded：同时删除大肥鱼下载的引擎 */
    useExisting(root: string, removeDownloaded: boolean): Promise<DshStatus>
    /** 改回大肥鱼下载的引擎 */
    useDownloaded(): Promise<DshStatus>
    /** 选择下载引擎的文件夹并检查；取消返回 null */
    pickFolder(): Promise<DshFolderPlan | null>
    /** 下载文件夹恢复默认位置（数据文件夹里的 dsh-engine） */
    planDefaultFolder(): Promise<DshFolderPlan>
    /**
     * 确认下载文件夹（会重新检查 target）：已下载的引擎搬过去，进度通过 onEvent 推送；
     * removeOld：新位置已经有引擎时，删除原来位置的引擎
     */
    setFolder(target: string, removeOld: boolean): Promise<DshStatus>
  }
  /** 更改数据存放位置：选好后重启应用，在重启时搬移数据 */
  dataDir: {
    info(): Promise<DataDirInfo>
    /** 弹出文件夹选择框并检查能不能用；取消返回 null */
    pick(): Promise<DataDirPlan | null>
    /** 搬回默认位置 */
    planDefault(): Promise<DataDirPlan>
    /** 重新检查 target 后记下待搬移的位置，然后重启大肥鱼；locale 决定搬移窗口的语言 */
    apply(target: string, locale: string): Promise<void>
    /** 在资源管理器中打开数据文件夹 */
    open(): Promise<void>
  }
  remote: {
    info(): Promise<RemoteInfo>
    /** 填中转地址和注册口令，在中转上登记这台电脑并开启远程操控；失败时错误信息是 RemoteRegisterError */
    register(relay: string, key: string): Promise<RemoteInfo>
    setEnabled(enabled: boolean): Promise<RemoteInfo>
    /** 生成配对二维码和配对码（5 分钟内有效，用一次就失效） */
    pairOffer(): Promise<PairOffer>
    revoke(deviceId: string): Promise<void>
    revokeAll(): Promise<void>
    rename(name: string): Promise<RemoteInfo>
    /** 在中转上删除这台电脑（所有手机都要重新配对），并关闭远程操控 */
    forget(): Promise<RemoteInfo>
    setOptions(options: { keepAwake?: boolean; notify?: boolean }): Promise<RemoteInfo>
    onEvent(listener: (event: RemoteEvent) => void): () => void
  }
  background: {
    info(): Promise<BackgroundInfo>
    set(options: Partial<BackgroundInfo>): Promise<BackgroundInfo>
  }
  /**
   * DSH 里第三方模型的额度：主进程每 5 分钟查一次（不受网页跨域限制，Key 不交给页面）。
   * 老版本的电脑端程序没有这一项
   */
  quota?: {
    /** 最近一次的结果；还没查过时为 null */
    snapshot(): Promise<DshQuotaSnapshot | null>
    /** 立刻重新读 DSH 的设置并查询 */
    refresh(): Promise<DshQuotaSnapshot>
    /** 主进程查完（定时或别处要求）时通知 */
    onChange(listener: (snapshot: DshQuotaSnapshot) => void): () => void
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
