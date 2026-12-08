import { APP_VERSION_CODE, GITHUB_REPO } from './index.js'

export type ReleaseAsset = { name: string; url: string; size: number }

export type LatestRelease = {
  version: string
  versionCode: number
  tag: string
  pageUrl: string
  publishedAt: string
  notes: string
  assets: ReleaseAsset[]
}

const PATTERN = /^v?(\d{1,4})\.(\d{1,3})\.(\d{1,3})$/

/** 与 scripts/lib/version.mjs 相同的 versionCode 规则 */
export const toVersionCode = (version: string): number | null => {
  const match = PATTERN.exec(version.trim())
  if (!match) {
    return null
  }
  const [major, minor, patch] = match.slice(1).map(Number)
  return major * 1_000_000 + minor * 1_000 + patch
}

/** 读取 GitHub 上最新的正式发布 */
export const fetchLatestRelease = async (signal?: AbortSignal): Promise<LatestRelease> => {
  const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json' },
    signal,
  })
  if (!response.ok) {
    throw new Error(`GitHub ${response.status}`)
  }
  const body = (await response.json()) as {
    tag_name: string
    html_url: string
    published_at: string
    body?: string
    assets?: { name: string; browser_download_url: string; size: number }[]
  }
  const version = body.tag_name.replace(/^v/, '')
  const versionCode = toVersionCode(version)
  if (versionCode === null) {
    throw new Error(`无法识别的版本标签 ${body.tag_name}`)
  }
  return {
    version,
    versionCode,
    tag: body.tag_name,
    pageUrl: body.html_url,
    publishedAt: body.published_at,
    notes: body.body ?? '',
    assets: (body.assets ?? []).map((asset) => ({
      name: asset.name,
      url: asset.browser_download_url,
      size: asset.size,
    })),
  }
}

export const isNewerThanCurrent = (release: LatestRelease) => release.versionCode > APP_VERSION_CODE

export const findAsset = (release: LatestRelease, suffix: string) =>
  release.assets.find((asset) => asset.name.endsWith(suffix))
