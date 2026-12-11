// 模拟 GitHub Releases，用于测试应用内“检查更新”（不访问真实的 GitHub）。
//   GET /repos/{repo}/releases/latest                  GitHub API：最新正式版（可模拟限流）
//   GET /{repo}/releases/latest/download/{file}        302 → 固定版本地址（与 github.com 相同）
//   GET /{repo}/releases/download/v{version}/{file}    302 → /assets/{file}（模拟跳转到下载 CDN）
//   GET /assets/{file}                                 文件内容
// 目录里放一个 Dafeiyu-X.Y.Z-Windows-x64-Update.zip（或 Mac 的 Dafeiyu-X.Y.Z-macOS-arm64-Update.zip、界面更新包 Dafeiyu-X.Y.Z-Desktop-Web-Update.zip 与 .json）即可；没有 SHA256SUMS.txt 时按目录内容生成。
//
// 命令行（CI 使用）：
//   node mock-release-server.mjs --dir <目录> --port-file <文件> [--api-status 403] [--repo owner/name]
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const UPDATE = /^Dafeiyu-(\d+\.\d+\.\d+)-(?:Windows-x64|macOS-arm64|Desktop-Web)-Update\.zip$/

/**
 * @param {{ dir: string, repo?: string, apiStatus?: number, omitSums?: boolean, chunkDelayMs?: number }} options
 */
export const startMockReleaseServer = async ({
  dir,
  repo = 'maggieyangaz-wq/Dafeiyu',
  apiStatus = 0,
  omitSums = false,
  chunkDelayMs = 0,
}) => {
  const files = () => {
    const names = readdirSync(dir).filter(
      (name) => !name.startsWith('.') && statSync(join(dir, name)).isFile()
    )
    const map = new Map(names.map((name) => [name, readFileSync(join(dir, name))]))
    if (!omitSums && !map.has('SHA256SUMS.txt')) {
      const sums = names.map(
        (name) => `${createHash('sha256').update(map.get(name)).digest('hex')}  ${name}`
      )
      map.set('SHA256SUMS.txt', Buffer.from(`${sums.join('\n')}\n`))
    }
    return map
  }
  const version = () => {
    const match = readdirSync(dir)
      .map((name) => UPDATE.exec(name))
      .find(Boolean)
    if (!match) {
      throw new Error(`no update package in ${dir}`)
    }
    return match[1]
  }
  const requests = []

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = decodeURIComponent(url.pathname)
    requests.push(path)
    const base = `http://127.0.0.1:${server.address().port}`
    const send = (status, body, headers = {}) => {
      res.writeHead(status, headers)
      res.end(body)
    }
    try {
      if (path === `/repos/${repo}/releases/latest`) {
        if (apiStatus) {
          send(apiStatus, JSON.stringify({ message: 'API rate limit exceeded (mock)' }), {
            'Content-Type': 'application/json',
          })
          return
        }
        const v = version()
        const assets = [...files()].map(([name, data]) => ({
          name,
          size: data.length,
          browser_download_url: `${base}/${repo}/releases/download/v${v}/${encodeURIComponent(name)}`,
        }))
        send(
          200,
          JSON.stringify({
            tag_name: `v${v}`,
            html_url: `${base}/${repo}/releases/tag/v${v}`,
            published_at: new Date().toISOString(),
            body: `## 大肥鱼 v${v}\n\n- 模拟发布说明`,
            draft: false,
            prerelease: false,
            assets,
          }),
          { 'Content-Type': 'application/json' }
        )
        return
      }
      const latest = path.match(new RegExp(`^/${repo}/releases/latest/download/([^/]+)$`))
      if (latest) {
        send(302, '', {
          Location: `${base}/${repo}/releases/download/v${version()}/${encodeURIComponent(latest[1])}`,
        })
        return
      }
      const pinned = path.match(new RegExp(`^/${repo}/releases/download/v([^/]+)/([^/]+)$`))
      if (pinned) {
        if (pinned[1] !== version() || !files().has(pinned[2])) {
          send(404, 'Not Found')
          return
        }
        send(302, '', { Location: `${base}/assets/${encodeURIComponent(pinned[2])}` })
        return
      }
      const asset = path.match(/^\/assets\/([^/]+)$/)
      const data = asset ? files().get(asset[1]) : undefined
      if (!data) {
        send(404, 'Not Found')
        return
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': data.length,
      })
      if (!chunkDelayMs) {
        res.end(data)
        return
      }
      for (let offset = 0; offset < data.length && !res.destroyed; offset += 64 * 1024) {
        res.write(data.subarray(offset, offset + 64 * 1024))
        await new Promise((r) => setTimeout(r, chunkDelayMs))
      }
      res.end()
    } catch (error) {
      send(500, String(error))
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${server.address().port}`
  return {
    origin,
    requests,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections?.()
        server.close(() => r())
      }),
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => {
    const index = process.argv.indexOf(`--${name}`)
    return index > 0 ? process.argv[index + 1] : undefined
  }
  const dir = arg('dir')
  if (!dir || !existsSync(dir)) {
    console.error(
      '用法: node mock-release-server.mjs --dir <目录> --port-file <文件> [--api-status 403]'
    )
    process.exit(2)
  }
  const server = await startMockReleaseServer({
    dir,
    repo: arg('repo'),
    apiStatus: Number(arg('api-status') ?? 0),
  })
  const portFile = arg('port-file')
  if (portFile) {
    writeFileSync(portFile, server.origin)
  }
  console.log(`${basename(dir)} → ${server.origin}`)
}
