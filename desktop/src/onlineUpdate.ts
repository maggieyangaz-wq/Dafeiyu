// 在线更新：从 GitHub Releases 检查最新正式版，下载本平台的更新包（Windows / Mac）并校验。
// 下载完成后与“上传更新包”走同一条路：inspectUpdate → extractInstaller → launchInstaller。
// 电脑端程序没变、只有界面变了的版本（发布页的 Desktop-Web-Update.json 里的程序指纹与本机相同），
// 改为下载约 6MB 的界面更新包（webLayer.ts），不下载完整更新包。
// 不依赖 Electron（fetch 由调用方注入），CI 用普通 Node.js 和本地模拟服务器测试。
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  OnlineCheckResult,
  OnlineRelease,
  UpdateDownloadProgress,
  UpdateInspection,
  UpdateRejectReason,
} from '../../src/platform/desktopApi.js'
import { inspectUpdate } from './update.js'
import { toVersionCode } from './versionRules.js'

/** 与网页端 __GITHUB_REPO__（rspack.config.ts）相同 */
export const RELEASE_REPO = 'maggieyangaz-wq/Dafeiyu'
export const SUMS_FILE = 'SHA256SUMS.txt'
const MAX_PACKAGE_BYTES = 2 * 1024 * 1024 * 1024

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<Response>

export type FeedOptions = {
  /** owner/name */
  repo: string
  /** GitHub API 地址，默认 https://api.github.com */
  apiBase: string
  /** GitHub 网页地址（备用检查与文件下载），默认 https://github.com */
  webBase: string
  fetch: FetchLike
  userAgent: string
  /** 更新包对应的平台，默认当前平台（darwin 用 Mac 更新包，其余用 Windows 更新包） */
  platform?: NodeJS.Platform
}

type Asset = { assetName: string; assetUrl: string; size: number }

export type ResolvedRelease = OnlineRelease & {
  assetUrl: string
  sumsUrl: string
  /** 本平台的完整更新包；发布页没有时为 undefined */
  full?: Asset
  /** Windows / Mac 通用的界面更新包与它的说明文件；发布页没有时为 undefined */
  web?: Asset & { manifestUrl: string }
}

/** 各平台更新包的文件名（与 scripts/lib/version.mjs 的 artifactNames 一致） */
const ASSET_SUFFIX = { win32: 'Windows-x64-Update.zip', darwin: 'macOS-arm64-Update.zip' } as const

/** 默认按当前平台；测试时与 update.ts 一样可用 DFY_UPDATE_PLATFORM 覆盖 */
const assetSuffix = (platform?: string) =>
  (platform ?? (process.env.DFY_UPDATE_PLATFORM || process.platform)) === 'darwin'
    ? ASSET_SUFFIX.darwin
    : ASSET_SUFFIX.win32

export const updateAssetName = (version: string, platform?: NodeJS.Platform) =>
  `Dafeiyu-${version}-${assetSuffix(platform)}`

/** 界面更新包和它的说明文件（与 scripts/lib/version.mjs 的 artifactNames 一致） */
const WEB_SUFFIX = 'Desktop-Web-Update.zip'
export const webUpdateAssetName = (version: string) => `Dafeiyu-${version}-${WEB_SUFFIX}`
export const webManifestAssetName = (version: string) =>
  `Dafeiyu-${version}-Desktop-Web-Update.json`

/** 选定要下载的包，填进 assetName / assetUrl / size */
const choose = (release: ResolvedRelease, asset: Asset, kind: 'full' | 'web-layer') => ({
  ...release,
  assetName: asset.assetName,
  assetUrl: asset.assetUrl,
  size: asset.size,
  kind,
})

/** 按哪个平台找更新包（同 assetSuffix） */
const isMac = (platform?: string) => assetSuffix(platform) === ASSET_SUFFIX.darwin

/** 没有完整更新包也没有界面更新包的发布 */
const noPackage = (tag: string, version: string, platform?: NodeJS.Platform) =>
  new UpdateError(
    'release-incomplete',
    `release ${tag} has no ${updateAssetName(version, platform)} or ${SUMS_FILE}`
  )

const trimSlash = (url: string) => url.replace(/\/+$/, '')

class UpdateError extends Error {
  constructor(
    readonly reason: UpdateRejectReason,
    message: string
  ) {
    super(message)
  }
}

const getText = async (
  options: FeedOptions,
  url: string,
  signal?: AbortSignal,
  limit = 1024 * 1024
) => {
  const response = await options.fetch(url, {
    headers: {
      'User-Agent': options.userAgent,
      Accept: 'application/vnd.github+json, text/plain, */*',
    },
    signal,
  })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${url}`)
  }
  const text = await response.text()
  if (text.length > limit) {
    throw new Error(`response too large: ${url}`)
  }
  return text
}

/** 解析 SHA256SUMS.txt（sha256sum 输出格式：“哈希  文件名”，文件名前可能带 *） */
export const parseSums = (text: string) => {
  const sums = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line)
    if (match) {
      sums.set(match[2], match[1].toLowerCase())
    }
  }
  return sums
}

/**
 * 发布说明里给用户看的部分：去掉标题“## 大肥鱼 vX.Y.Z”和后面的“## 下载”表格
 * （格式见 scripts/release-notes.mjs），只保留本版本的更新内容。
 */
export const releaseHighlights = (body: string) => {
  const lines = body.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((line) => /^##\s+大肥鱼\s+v/.test(line))
  const from = start === -1 ? 0 : start + 1
  const end = lines.findIndex(
    (line, index) => index >= from && /^##\s+(下载|Downloads?)(\s|$)/.test(line)
  )
  return lines
    .slice(from, end === -1 ? undefined : end)
    .join('\n')
    .trim()
}

type ApiRelease = {
  tag_name?: unknown
  html_url?: unknown
  published_at?: unknown
  body?: unknown
  draft?: unknown
  prerelease?: unknown
  assets?: { name?: unknown; browser_download_url?: unknown; size?: unknown }[]
}

/** 通过 GitHub API 读取最新正式版 */
const fromApi = async (options: FeedOptions, signal?: AbortSignal): Promise<ResolvedRelease> => {
  const url = `${trimSlash(options.apiBase)}/repos/${options.repo}/releases/latest`
  const body = JSON.parse(await getText(options, url, signal, 4 * 1024 * 1024)) as ApiRelease
  const tag = typeof body.tag_name === 'string' ? body.tag_name : ''
  const version = tag.replace(/^v/, '')
  if (toVersionCode(version) === null) {
    throw new UpdateError('release-incomplete', `unrecognized release tag "${tag}"`)
  }
  const assets = Array.isArray(body.assets) ? body.assets : []
  const find = (name: string): Asset | undefined => {
    const asset = assets.find((item) => item.name === name)
    return typeof asset?.browser_download_url === 'string'
      ? {
          assetName: name,
          assetUrl: asset.browser_download_url,
          size: typeof asset.size === 'number' ? asset.size : 0,
        }
      : undefined
  }
  const full = find(updateAssetName(version, options.platform))
  const webPackage = find(webUpdateAssetName(version))
  const webManifest = find(webManifestAssetName(version))
  const web =
    webPackage && webManifest ? { ...webPackage, manifestUrl: webManifest.assetUrl } : undefined
  const sums = find(SUMS_FILE)
  if (!sums || (!full && !web)) {
    throw noPackage(tag, version, options.platform)
  }
  const release: ResolvedRelease = {
    version,
    notes: typeof body.body === 'string' ? releaseHighlights(body.body) : '',
    publishedAt: typeof body.published_at === 'string' ? body.published_at : undefined,
    pageUrl:
      typeof body.html_url === 'string'
        ? body.html_url
        : `${trimSlash(options.webBase)}/${options.repo}/releases`,
    assetName: '',
    size: 0,
    assetUrl: '',
    sumsUrl: sums.assetUrl,
    full,
    web,
  }
  return full ? choose(release, full, 'full') : release
}

/**
 * 备用方式：GitHub API 不可用（例如未登录访问每小时 60 次的限制）时，
 * 从“最新正式版”的固定下载地址读取 SHA256SUMS.txt，按其中的更新包文件名确定版本。
 */
const fromLatestSums = async (
  options: FeedOptions,
  signal?: AbortSignal
): Promise<ResolvedRelease> => {
  const web = `${trimSlash(options.webBase)}/${options.repo}`
  const sums = parseSums(
    await getText(options, `${web}/releases/latest/download/${SUMS_FILE}`, signal)
  )
  const suffix = assetSuffix(options.platform)
  const versionsOf = (end: string) =>
    [...sums.keys()]
      .map((name) =>
        name.startsWith('Dafeiyu-') && name.endsWith(`-${end}`)
          ? name.slice('Dafeiyu-'.length, -end.length - 1)
          : undefined
      )
      .filter((version): version is string => !!version && toVersionCode(version) !== null)
  const versions = [...new Set([...versionsOf(suffix), ...versionsOf(WEB_SUFFIX)])]
  if (versions.length !== 1) {
    throw new UpdateError(
      'release-incomplete',
      `${SUMS_FILE} of the latest release lists no ${suffix} package`
    )
  }
  const version = versions[0]
  const tagUrl = `${web}/releases/download/v${version}`
  const asset = (assetName: string): Asset | undefined =>
    sums.has(assetName) ? { assetName, assetUrl: `${tagUrl}/${assetName}`, size: 0 } : undefined
  const full = asset(updateAssetName(version, options.platform))
  const webPackage = asset(webUpdateAssetName(version))
  const webManifest = asset(webManifestAssetName(version))
  const release: ResolvedRelease = {
    version,
    notes: '',
    pageUrl: `${web}/releases/tag/v${version}`,
    assetName: '',
    size: 0,
    assetUrl: '',
    // 按版本固定的地址重新下载校验文件，避免检查与下载之间恰好发布了新版本
    sumsUrl: `${tagUrl}/${SUMS_FILE}`,
    full,
    web:
      webPackage && webManifest ? { ...webPackage, manifestUrl: webManifest.assetUrl } : undefined,
  }
  return full ? choose(release, full, 'full') : release
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const resolveLatestRelease = async (options: FeedOptions, signal?: AbortSignal) => {
  try {
    return await fromApi(options, signal)
  } catch (apiError) {
    if (signal?.aborted) {
      throw apiError
    }
    try {
      return await fromLatestSums(options, signal)
    } catch (fallbackError) {
      throw new Error(`${message(apiError)}; ${message(fallbackError)}`)
    }
  }
}

/**
 * 发布页有界面更新包、且它的说明文件里的电脑端程序指纹与本机相同时，改用界面更新包。
 * 读不到或对不上就用完整更新包（真正的校验在下载后由 inspectUpdate 再做一次）。
 */
const preferWebLayer = async (
  options: FeedOptions,
  release: ResolvedRelease,
  shellId: string | undefined,
  signal?: AbortSignal
): Promise<ResolvedRelease> => {
  const web = release.web
  if (!shellId || !web) {
    return release
  }
  try {
    const manifest = JSON.parse(await getText(options, web.manifestUrl, signal, 64 * 1024)) as {
      app?: unknown
      kind?: unknown
      version?: unknown
      shell?: unknown
      size?: unknown
    }
    if (
      manifest.app === 'dafeiyu' &&
      manifest.kind === 'web-layer' &&
      manifest.version === release.version &&
      manifest.shell === shellId
    ) {
      return choose(release, web, 'web-layer')
    }
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
  }
  return release
}

/**
 * 检查更新：返回最新正式版，以及它是否比当前版本新。
 * shellId 是本机电脑端程序的指纹；给了它，就在能用时选界面更新包。
 */
export const checkForUpdate = async (
  options: FeedOptions,
  currentVersion: string,
  signal?: AbortSignal,
  shellId?: string
): Promise<{ result: OnlineCheckResult; release?: ResolvedRelease }> => {
  try {
    const resolved = await resolveLatestRelease(options, signal)
    const latest = toVersionCode(resolved.version) ?? 0
    const current = toVersionCode(currentVersion) ?? Number.MAX_SAFE_INTEGER
    if (latest > current) {
      const release = await preferWebLayer(options, resolved, shellId, signal)
      if (!release.assetName) {
        // Mac 安装包可能比其他平台晚几个小时补上，这时不是出错，过一会儿再检查就有了
        if (isMac(options.platform)) {
          return { result: { status: 'preparing', currentVersion, latestVersion: release.version } }
        }
        throw noPackage(`v${release.version}`, release.version, options.platform)
      }
      const { version, notes, publishedAt, pageUrl, assetName, size, kind } = release
      return {
        result: {
          status: 'available',
          currentVersion,
          release: { version, notes, publishedAt, pageUrl, assetName, size, kind },
        },
        release,
      }
    }
    return { result: { status: 'latest', currentVersion, latestVersion: resolved.version } }
  } catch (error) {
    return { result: { status: 'error', currentVersion, message: message(error) } }
  }
}

/**
 * 下载更新包并校验：
 *   1. 整个文件的 SHA-256 必须与发布页 SHA256SUMS.txt 中的记录一致
 *   2. 包内 manifest.json 与安装程序再按“上传更新包”的规则校验（版本更高、平台、安装程序哈希）
 *   3. 包内版本号必须与发布版本一致
 */
export const downloadUpdate = async (
  options: FeedOptions,
  release: ResolvedRelease,
  currentVersion: string,
  dir: string,
  {
    signal,
    onProgress,
    shellId,
    publicKey,
  }: {
    signal?: AbortSignal
    onProgress?: (progress: UpdateDownloadProgress) => void
    /** 本机电脑端程序的指纹，校验界面更新包用 */
    shellId?: string
    /** 应用内置的更新包签名公钥（updateSignature.ts） */
    publicKey: string | null
  }
): Promise<UpdateInspection> => {
  const target = join(dir, release.assetName)
  const partial = `${target}.partial`
  const fail = (reason: UpdateRejectReason, detail?: string): UpdateInspection => ({
    ok: false,
    path: target,
    currentVersion,
    reason,
    detail,
  })
  const attempt = async (): Promise<UpdateInspection> => {
    await rm(dir, { recursive: true, force: true })
    await mkdir(dir, { recursive: true })
    const sums = parseSums(await getText(options, release.sumsUrl, signal))
    const expected = sums.get(release.assetName)
    if (!expected) {
      return fail('release-incomplete', `${release.assetName} is not listed in ${SUMS_FILE}`)
    }
    const response = await options.fetch(release.assetUrl, {
      headers: { 'User-Agent': options.userAgent, Accept: 'application/octet-stream' },
      signal,
    })
    if (!response.ok || !response.body) {
      return fail('download', `HTTP ${response.status}`)
    }
    // 压缩传输时 content-length 是压缩后的大小，不能用来核对
    const encoded = (response.headers.get('content-encoding') ?? 'identity') !== 'identity'
    const total = (encoded ? 0 : Number(response.headers.get('content-length'))) || release.size
    const hash = createHash('sha256')
    const file = createWriteStream(partial)
    // 每块等写入完成再读下一块（自然的背压）；关闭文件后才能在 Windows 上改名
    const write = (chunk: Uint8Array) =>
      new Promise<void>((resolve, reject) =>
        file.write(chunk, (error) => (error ? reject(error) : resolve()))
      )
    const closed = new Promise<void>((resolve) => file.once('close', () => resolve()))
    let received = 0
    let reported = 0
    const report = () => onProgress?.({ version: release.version, received, total })
    report()
    const reader = response.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        received += value.byteLength
        if (received > MAX_PACKAGE_BYTES || (total > 0 && received > total)) {
          throw new UpdateError('download', `unexpected size ${received} (expected ${total})`)
        }
        hash.update(value)
        await write(value)
        if (received - reported >= 512 * 1024) {
          reported = received
          report()
        }
      }
      file.end()
    } catch (error) {
      file.destroy()
      await reader.cancel().catch(() => undefined)
      throw error
    } finally {
      await closed
    }
    report()
    if (total > 0 && received !== total) {
      return fail('download', `incomplete download ${received}/${total}`)
    }
    if (hash.digest('hex') !== expected) {
      return fail('checksum', `${release.assetName} does not match ${SUMS_FILE}`)
    }
    await rename(partial, target)
    const inspection = await inspectUpdate(target, currentVersion, { publicKey, shellId })
    if (inspection.ok && inspection.manifest.version !== release.version) {
      return {
        ...fail('release-incomplete', `package version ${inspection.manifest.version}`),
        manifest: inspection.manifest,
      }
    }
    return inspection
  }
  const result = await attempt().catch((error: unknown) => {
    if (signal?.aborted) {
      return fail('cancelled')
    }
    if (error instanceof UpdateError) {
      return fail(error.reason, error.message)
    }
    return fail('download', message(error))
  })
  if (!result.ok) {
    // 未通过校验的文件不留在磁盘上
    await rm(partial, { force: true }).catch(() => undefined)
    await rm(target, { force: true }).catch(() => undefined)
  }
  return result
}
