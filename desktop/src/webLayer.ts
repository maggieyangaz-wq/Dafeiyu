// 只更新界面的小更新包（Dafeiyu-X.Y.Z-Desktop-Web-Update.zip）：
// 电脑端程序（Electron 主进程、preload）没变、只有网页界面变了的版本，不用下载约 120MB 的完整更新包，
// 只下载约 8MB 的界面文件，装到数据文件夹的 web-update/ 里；app:// 协议优先从这里提供界面。
//
//   web-update/current.json   当前用的界面：{ version, shell, dir }
//   web-update/<版本号>/       界面文件
//
// 启动时（resolveWebRoot）只有满足下面全部条件才用它，否则删掉 web-update/ 用安装包里的界面：
//   - 电脑端程序指纹与 current.json 里的相同（装了改过电脑端程序的完整更新以后就不再相同）
//   - 版本比安装包里的界面新（装了同版本或更新的完整更新以后就不再更新）
//   - 界面文件还在
// 不依赖 Electron，CI 用普通 Node.js 测试（scripts/test-web-layer.mjs）。
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { UpdateInspection } from '../../src/platform/desktopApi.js'
import { extractInstaller } from './update.js'
import { toVersionCode } from './versionRules.js'
import { extractAll } from './zip.js'

export const WEB_UPDATE_DIR = 'web-update'
const STATE_FILE = 'current.json'

export type WebLayerState = { version: string; shell: string; dir: string; installedAt?: string }

export type WebRoot = {
  /** 提供界面的文件夹 */
  root: string
  /** 界面的版本（用了小更新包时比安装包的版本新） */
  version: string
  /** 正在用的小更新包；用安装包里的界面时为 null */
  layer: WebLayerState | null
  /** 有小更新包但没用上（已删除）的原因 */
  discarded?: 'unreadable' | 'shell-changed' | 'superseded' | 'missing-files'
}

const isState = (value: unknown): value is WebLayerState => {
  const record = value as Record<string, unknown> | null
  return (
    typeof record === 'object' &&
    record !== null &&
    typeof record.version === 'string' &&
    typeof record.shell === 'string' &&
    typeof record.dir === 'string' &&
    // 只能是 web-update/ 下面的一个文件夹名
    record.dir !== '' &&
    basename(record.dir) === record.dir &&
    !record.dir.startsWith('.')
  )
}

/** 删掉小更新包（失败时忽略：下次启动再删） */
export const discardWebLayer = (dataDir: string) => {
  try {
    rmSync(join(dataDir, WEB_UPDATE_DIR), { recursive: true, force: true })
  } catch (error) {
    console.error(error)
  }
}

/** 启动时决定从哪里提供界面 */
export const resolveWebRoot = ({
  bundledRoot,
  bundledVersion,
  dataDir,
  shellId,
}: {
  bundledRoot: string
  bundledVersion: string
  dataDir: string
  shellId: string
}): WebRoot => {
  const base = join(dataDir, WEB_UPDATE_DIR)
  const bundled: WebRoot = { root: bundledRoot, version: bundledVersion, layer: null }
  if (!existsSync(base)) {
    return bundled
  }
  let discarded: NonNullable<WebRoot['discarded']>
  try {
    const state: unknown = JSON.parse(readFileSync(join(base, STATE_FILE), 'utf8'))
    const code = isState(state) ? toVersionCode(state.version) : null
    if (!isState(state) || code === null) {
      discarded = 'unreadable'
    } else if (state.shell !== shellId) {
      discarded = 'shell-changed'
    } else if (code <= (toVersionCode(bundledVersion) ?? Number.MAX_SAFE_INTEGER)) {
      discarded = 'superseded'
    } else if (!existsSync(join(base, state.dir, 'index.html'))) {
      discarded = 'missing-files'
    } else {
      // 顺手清掉以前没删干净的旧版本界面
      for (const name of readdirSync(base)) {
        if (name !== state.dir && name !== STATE_FILE) {
          try {
            rmSync(join(base, name), { recursive: true, force: true })
          } catch {
            // 下次再删
          }
        }
      }
      return { root: join(base, state.dir), version: state.version, layer: state }
    }
  } catch {
    discarded = 'unreadable'
  }
  discardWebLayer(dataDir)
  return { ...bundled, discarded }
}

/**
 * 装上已经通过 inspectUpdate 校验的界面更新包：解出界面文件压缩包并再次校验哈希，
 * 解压到 web-update/<版本号>.partial，完整后改名，最后才改 current.json（中途失败时仍用原来的界面）。
 * 调用方随后重新启动应用，新界面才会生效。
 */
export const installWebLayer = async (
  inspection: Extract<UpdateInspection, { ok: true }>,
  dataDir: string
) => {
  const { manifest } = inspection
  if (manifest.kind !== 'web-layer' || !manifest.shell) {
    throw new Error(`not a web-layer update package: ${manifest.kind}`)
  }
  const base = join(dataDir, WEB_UPDATE_DIR)
  await mkdir(base, { recursive: true })
  const archive = await extractInstaller(inspection)
  const dir = manifest.version
  const staging = join(base, `${dir}.partial`)
  const target = join(base, dir)
  try {
    await rm(staging, { recursive: true, force: true })
    await extractAll(archive, staging, false)
    if (!existsSync(join(staging, 'index.html'))) {
      throw new Error('index.html missing from the web-layer package')
    }
    await rm(target, { recursive: true, force: true })
    await rename(staging, target)
    const state: WebLayerState = {
      version: manifest.version,
      shell: manifest.shell,
      dir,
      installedAt: new Date().toISOString(),
    }
    const temp = join(base, `${STATE_FILE}.tmp`)
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`)
    await rename(temp, join(base, STATE_FILE))
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    throw error
  } finally {
    await rm(dirname(archive), { recursive: true, force: true }).catch(() => undefined)
  }
  // 旧版本的界面文件可能正被当前窗口使用（Windows 上删不掉），删不掉的留到下次启动
  for (const name of await readdir(base)) {
    if (name !== dir && name !== STATE_FILE) {
      await rm(join(base, name), { recursive: true, force: true }).catch(() => undefined)
    }
  }
  return { root: target, version: manifest.version }
}
