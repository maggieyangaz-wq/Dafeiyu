/**
 * Mac：从“访达”、程序坞或登录项打开的应用只拿到很短的 PATH（/usr/bin:/bin:/usr/sbin:/sbin），
 * 找不到用 Homebrew、nvm 等装的 node / dsh，智能体运行命令时也缺少常用工具。
 * 启动时读一次登录 shell（默认 zsh）里的 PATH 合并进来，和在“终端”里一样。
 * 不依赖 Electron。
 */
import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'

const MARKER = '__DFY_PATH__'

/** 运行交互式登录 shell 读出它的 PATH；读不到（超时、shell 出错）返回 null */
export const readLoginShellPath = (
  shell = process.env.SHELL || '/bin/zsh',
  timeoutMs = 5000
): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(
      shell,
      ['-ilc', `printf '${MARKER}%s${MARKER}' "$PATH"`],
      {
        timeout: timeoutMs,
        // oh-my-zsh 等启动时不要检查更新、不要弹出提示
        env: { ...process.env, DISABLE_AUTO_UPDATE: 'true', ZSH_DISABLE_COMPFIX: 'true' },
        maxBuffer: 4 * 1024 * 1024,
      },
      (_error, stdout) => {
        const match = new RegExp(`${MARKER}(.*?)${MARKER}`, 's').exec(String(stdout ?? ''))
        resolve(match?.[1]?.trim() || null)
      }
    )
  })

/** Homebrew（Apple 芯片 / Intel）等常见位置，登录 shell 读不到时也加上 */
export const COMMON_MAC_PATHS = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin']

/** 合并 PATH：登录 shell 的在前，原来的在后，最后补上常见位置；去掉重复和相对路径 */
export const mergePath = (...lists: (string | null | undefined | string[])[]) => {
  const seen = new Set<string>()
  const result: string[] = []
  for (const list of lists) {
    const dirs = Array.isArray(list) ? list : (list ?? '').split(':')
    for (const raw of dirs) {
      const dir = raw.trim()
      if (dir && isAbsolute(dir) && !seen.has(dir)) {
        seen.add(dir)
        result.push(dir)
      }
    }
  }
  return result.join(':')
}

let ready: Promise<void> | null = null

/** 只在 Mac 上做一次；之后调用直接等第一次的结果 */
export const ensureShellPath = () => {
  if (process.platform !== 'darwin') {
    return Promise.resolve()
  }
  ready ??= readLoginShellPath().then((loginPath) => {
    process.env.PATH = mergePath(loginPath, process.env.PATH, COMMON_MAC_PATHS)
  })
  return ready
}
