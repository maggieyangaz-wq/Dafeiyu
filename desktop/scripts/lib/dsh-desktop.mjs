// 测试用：安装官方 DSH 桌面版，以及查看哪些进程、文件还在占用某个文件夹。
// 供 test-dsh.mjs（普通 Node.js 启动各种 DSH）和 test-dsh-release.mjs（真实的大肥鱼 + DSH 桌面版）使用。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const isWin = process.platform === 'win32'

const DEFAULT_URL = {
  win32: 'https://download.deepseek.com/desktop/dsh-latest-windows-x64.exe',
  darwin: 'https://download.deepseek.com/desktop/dsh-latest-macos-arm64.dmg',
}

/** 下载文件；失败返回错误信息（官方下载站不可用时不算大肥鱼的错） */
const download = async (url, target) => {
  try {
    const response = await fetch(url)
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`)
    }
    await pipeline(Readable.fromWeb(response.body), createWriteStream(target))
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * Windows：结束 DSH 桌面版进程，静默卸载，并等卸载真的做完。
 * NSIS 的卸载程序会把自己复制到临时文件夹再启动，原来的进程马上退出，所以 spawnSync 返回时卸载往往还没做完；
 * 这时紧接着运行安装程序会失败（退出码 2）。卸载做完时安装文件夹里的卸载程序会被删掉，等它消失。
 * @param {string} root DSH 桌面版的安装文件夹
 */
export const uninstallOfficialDshDesktopWin = async (root) => {
  spawnSync('taskkill', ['/im', 'DeepSeek Harness.exe', '/t', '/f'], { stdio: 'ignore' })
  const uninstaller = existsSync(root) ? readdirSync(root).find((name) => /^uninstall.*\.exe$/i.test(name)) : undefined
  if (!uninstaller) {
    return
  }
  const path = join(root, uninstaller)
  spawnSync(path, ['/S'], { stdio: 'inherit', timeout: 5 * 60_000 })
  const started = Date.now()
  while (existsSync(path) && Date.now() - started < 3 * 60_000) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1000))
  }
  if (existsSync(path)) {
    console.log(`::warning::DSH 桌面版卸载 3 分钟后还没做完：${path}`)
  }
}

/**
 * 下载并安装官方 DSH 桌面版（Windows 静默安装；Mac 从 .dmg 拷到 ~/Applications）。
 * 下载不了时打印警告并返回 null。返回的 reinstall() 再运行一次安装程序（DSH 桌面版自己更新时也是这样覆盖安装），
 * uninstall() 结束还在运行的 DSH 桌面版进程并卸载，返回的 Promise 等卸载做完。
 * @param {string} work 放安装包的文件夹
 * @param {(root: string) => Promise<boolean>} [isInstalled] 安装好以后能不能找到它（Windows 上安装程序退出后可能还要等一会儿）
 */
export const installOfficialDshDesktop = async (work, isInstalled) => {
  const url = process.env.DSH_TEST_DESKTOP_URL || DEFAULT_URL[process.platform]
  if (!url || url === 'skip') {
    return null
  }
  const started = Date.now()
  if (isWin) {
    const setup = join(work, 'dsh-desktop-setup.exe')
    const failed = await download(url, setup)
    if (failed) {
      console.log(`::warning::未能下载官方 DSH 桌面版（${url}）：${failed}，跳过桌面版测试`)
      return null
    }
    console.log(`✓ downloaded DSH Desktop in ${Math.round((Date.now() - started) / 1000)}s`)
    const runSetup = (timeout = 10 * 60_000) => spawnSync(setup, ['/S'], { stdio: 'inherit', timeout }).status
    const status = runSetup()
    assert.equal(status, 0, `DSH Desktop installer exited with ${status}`)
    const root = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness')
    for (let attempt = 0; attempt < 60 && !(existsSync(root) && (!isInstalled || (await isInstalled(root)))); attempt++) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 2000))
    }
    return {
      root,
      reinstall: () => runSetup(5 * 60_000),
      uninstall: () => uninstallOfficialDshDesktopWin(root),
    }
  }
  if (process.platform === 'darwin') {
    const dmg = join(work, 'dsh-desktop.dmg')
    const failed = await download(url, dmg)
    if (failed) {
      console.log(`::warning::未能下载官方 DSH 桌面版（${url}）：${failed}，跳过桌面版测试`)
      return null
    }
    console.log(`✓ downloaded DSH Desktop in ${Math.round((Date.now() - started) / 1000)}s`)
    const applications = join(homedir(), 'Applications')
    const app = join(applications, 'DeepSeek Harness.app')
    const copy = () => {
      const mount = join(work, 'dsh-dmg')
      mkdirSync(mount, { recursive: true })
      const attach = spawnSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, dmg], { stdio: 'inherit' })
      assert.equal(attach.status, 0, 'hdiutil attach failed')
      try {
        const source = readdirSync(mount).find((name) => name.endsWith('.app'))
        assert.ok(source, `no .app in the DSH Desktop disk image: ${readdirSync(mount)}`)
        mkdirSync(applications, { recursive: true })
        rmSync(app, { recursive: true, force: true })
        return spawnSync('ditto', [join(mount, source), app], { stdio: 'inherit' }).status
      } finally {
        spawnSync('hdiutil', ['detach', mount, '-force'], { stdio: 'inherit' })
      }
    }
    assert.equal(copy(), 0, 'ditto failed')
    return {
      root: app,
      reinstall: copy,
      uninstall: async () => {
        for (const process of processesUnder(app)) {
          spawnSync('kill', ['-9', String(process.pid)], { stdio: 'ignore' })
        }
        rmSync(app, { recursive: true, force: true })
      },
    }
  }
  return null
}

/** 电脑上所有进程：进程号、父进程号、程序路径（Windows）、命令行 */
export const listProcesses = () => {
  if (isWin) {
    const script =
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress'
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    })
    const parsed = JSON.parse(result.stdout || '[]')
    return (Array.isArray(parsed) ? parsed : [parsed]).map((item) => ({
      pid: item.ProcessId,
      ppid: item.ParentProcessId,
      path: item.ExecutablePath ?? '',
      command: item.CommandLine ?? '',
    }))
  }
  const result = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return result.stdout
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), path: '', command: match[3] }))
}

const normalize = (path) => (isWin ? resolve(path).toLowerCase() : resolve(path))

/** 程序在 dir 里、或者命令行里带着 dir 的进程（不算这个测试自己） */
export const processesUnder = (dir) => {
  const base = normalize(dir)
  const inside = (path) => Boolean(path) && (normalize(path) === base || normalize(path).startsWith(base + sep))
  return listProcesses().filter(
    (item) =>
      item.pid !== process.pid &&
      (inside(item.path) || (isWin ? item.command.toLowerCase() : item.command).includes(base))
  )
}

/** 进程 pid 打开的、在 dir 里的文件（Mac / Linux 用 lsof；Windows 上没有自带的工具，返回 null） */
export const openFilesUnder = (pid, dir) => {
  if (isWin) {
    return null
  }
  const result = spawnSync('lsof', ['-n', '-P', '-p', String(pid), '-F', 'n'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.error) {
    return null
  }
  const base = resolve(dir)
  return result.stdout
    .split('\n')
    .filter((line) => line.startsWith('n'))
    .map((line) => line.slice(1))
    .filter((path) => path === base || path.startsWith(base + sep))
}

/** 打印进程列表（失败时看是哪些进程） */
export const describeProcesses = (list) =>
  list.map((item) => `  pid ${item.pid} (parent ${item.ppid}) ${item.path || ''} ${item.command}`.trimEnd()).join('\n')
