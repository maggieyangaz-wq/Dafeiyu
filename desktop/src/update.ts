import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { UpdateInspection, UpdatePackageManifest } from '../../src/platform/desktopApi.js'
import { toVersionCode } from './versionRules.js'
import { SIGNATURE_ENTRY, checkManifestSignature } from './updateSignature.js'
import { extractEntry, hashEntry, listEntries, openZip, readEntryBytes, readEntryText } from './zip.js'

/** 更新包要求的平台；测试时可用 DFY_UPDATE_PLATFORM 覆盖 */
const expectedPlatform = () => process.env.DFY_UPDATE_PLATFORM || process.platform
const expectedArch = () => process.env.DFY_UPDATE_ARCH || process.arch
/** Windows 的更新包里是 NSIS 安装程序，Mac 的是压缩好的 Dafeiyu.app */
const expectedKind = () => (expectedPlatform() === 'darwin' ? 'macos-app' : 'windows-installer')

const isManifest = (value: unknown): value is UpdatePackageManifest => {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    typeof record.app === 'string' &&
    typeof record.kind === 'string' &&
    typeof record.platform === 'string' &&
    typeof record.arch === 'string' &&
    typeof record.version === 'string' &&
    typeof record.versionCode === 'number' &&
    typeof record.file === 'string' &&
    typeof record.sha256 === 'string'
  )
}

/**
 * 校验更新包（ZIP）：manifest.json 描述版本与安装程序，安装程序的 SHA-256 必须一致，
 * 版本必须高于当前版本（不允许降级与重复安装）。
 *
 * manifest.json 必须带发布密钥的签名（manifest.sig，见 updateSignature.ts）：被改过或不是我们发布的包会被拒绝。
 * publicKey 是应用内置的公钥；没有公钥的构建拒绝所有更新包。
 *
 * 也接受 Windows / Mac 通用、只更新界面的小更新包（kind 为 web-layer，见 webLayer.ts）：
 * 包里的电脑端程序指纹必须与 shellId（已安装程序的指纹）相同，否则要用完整更新包。
 */
export const inspectUpdate = async (
  path: string,
  currentVersion: string,
  { publicKey, shellId }: { publicKey: string | null; shellId?: string }
): Promise<UpdateInspection> => {
  const fail = (
    reason: Extract<UpdateInspection, { ok: false }>['reason'],
    detail?: string,
    manifest?: UpdatePackageManifest
  ): UpdateInspection => ({ ok: false, path, currentVersion, reason, detail, manifest })
  let zip
  try {
    zip = await openZip(path)
  } catch (error) {
    return fail('unreadable', error instanceof Error ? error.message : String(error))
  }
  try {
    const entries = await listEntries(zip)
    const manifestEntry = entries.find((entry) => entry.fileName === 'manifest.json')
    if (!manifestEntry) {
      return fail('bad-manifest', 'manifest.json not found')
    }
    let manifestBytes: Buffer
    let manifest: unknown
    try {
      manifestBytes = await readEntryBytes(zip, manifestEntry)
      manifest = JSON.parse(manifestBytes.toString('utf8'))
    } catch (error) {
      return fail('bad-manifest', error instanceof Error ? error.message : String(error))
    }
    // 先验签名：签名不对的包里写的任何东西都不可信
    const signatureEntry = entries.find((entry) => entry.fileName === SIGNATURE_ENTRY)
    const signature = signatureEntry ? await readEntryText(zip, signatureEntry, 4096) : null
    const signatureProblem = checkManifestSignature(manifestBytes, signature, publicKey)
    if (signatureProblem) {
      return fail('bad-signature', signatureProblem, isManifest(manifest) ? manifest : undefined)
    }
    if (!isManifest(manifest)) {
      return fail('bad-manifest', 'missing fields')
    }
    if (manifest.app !== 'dafeiyu') {
      return fail('wrong-app', undefined, manifest)
    }
    const webLayer = manifest.kind === 'web-layer'
    // 别的平台的更新包（例如在 Mac 上选了 Windows 的更新包）；界面更新包 Windows / Mac 通用
    if (
      webLayer
        ? manifest.platform !== 'any' || manifest.arch !== 'any'
        : manifest.kind !== expectedKind() ||
          manifest.platform !== expectedPlatform() ||
          manifest.arch !== expectedArch()
    ) {
      return fail('wrong-platform', `${manifest.platform}-${manifest.arch}`, manifest)
    }
    const nextCode = toVersionCode(manifest.version)
    const currentCode = toVersionCode(currentVersion)
    if (nextCode === null || nextCode !== manifest.versionCode || currentCode === null) {
      return fail('bad-manifest', `invalid version ${manifest.version}`, manifest)
    }
    if (nextCode < currentCode) {
      return fail('older', undefined, manifest)
    }
    if (nextCode === currentCode) {
      return fail('same', undefined, manifest)
    }
    // 界面更新包只能换到电脑端程序相同的版本上（新界面可能要用到新版电脑端程序的功能）
    if (webLayer && (!shellId || manifest.shell !== shellId)) {
      return fail('needs-full-update', `shell ${String(manifest.shell).slice(0, 12)}`, manifest)
    }
    const installer = entries.find((entry) => entry.fileName === manifest.file)
    if (!installer || basename(manifest.file) !== manifest.file) {
      return fail('bad-manifest', `installer ${manifest.file} not found`, manifest)
    }
    const sha256 = await hashEntry(zip, installer)
    if (sha256.toLowerCase() !== manifest.sha256.toLowerCase()) {
      return fail('checksum', undefined, manifest)
    }
    return { ok: true, path, currentVersion, manifest }
  } catch (error) {
    return fail('unreadable', error instanceof Error ? error.message : String(error))
  } finally {
    zip.close()
  }
}

const hashFile = async (path: string) => {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

/** 解出安装程序（Mac：应用压缩包）并再次校验，返回它的路径 */
export const extractInstaller = async (inspection: Extract<UpdateInspection, { ok: true }>) => {
  const dir = join(tmpdir(), `dafeiyu-update-${inspection.manifest.version}`)
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const target = join(dir, inspection.manifest.file)
  const zip = await openZip(inspection.path)
  try {
    const entry = (await listEntries(zip)).find((item) => item.fileName === inspection.manifest.file)
    if (!entry) {
      throw new Error('installer disappeared from the package')
    }
    await extractEntry(zip, entry, target)
  } finally {
    zip.close()
  }
  if ((await hashFile(target)) !== inspection.manifest.sha256.toLowerCase()) {
    throw new Error('installer checksum mismatch after extraction')
  }
  return target
}

/**
 * Windows：以静默模式启动 NSIS 安装程序：稍等当前进程退出后覆盖安装，完成后自动重新打开应用。
 * Mac：见 macUpdate.ts（main.ts 直接调用 launchMacUpdate）。
 * 调用方随后应立即退出应用。
 */
export const launchInstaller = (installer: string) => {
  if (process.platform !== 'win32') {
    throw new Error('the NSIS installer only runs on Windows')
  }
  const command = `ping -n 3 127.0.0.1 >nul & "${installer}" /S --updated --force-run`
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
  })
  child.unref()
}
