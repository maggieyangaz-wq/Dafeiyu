// 电脑端（Windows / Mac）用的网页界面文件：根目录 dist/ 去掉电脑端用不到的文件。
// desktop/scripts/build.mjs 打进安装包、scripts/make-web-update-package.mjs 打进界面更新包，都按这同一条规则，
// 保证小更新包换上的界面和完整安装包里的一模一样。
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Service Worker、Cloudflare 头文件、iPhone 开屏图在桌面端不需要 */
export const isDesktopWebFile = (path) => !/[\\/](sw\.js|_headers|ios-startup)$/.test(path)

/** 列出 webDist 里电脑端要用的文件（相对路径，用 / 分隔，已排序） */
export const desktopWebFiles = (webDist) => {
  const files = []
  const walk = (dir) => {
    for (const name of readdirSync(join(webDist, dir)).sort()) {
      const path = dir ? `${dir}/${name}` : name
      if (!isDesktopWebFile(`/${path}`)) {
        continue
      }
      if (statSync(join(webDist, path)).isDirectory()) {
        walk(path)
      } else {
        files.push(path)
      }
    }
  }
  walk('')
  return files
}
