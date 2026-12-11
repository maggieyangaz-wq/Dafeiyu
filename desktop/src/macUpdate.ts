/**
 * Mac 版应用内升级（“检查更新”和“上传更新包”共用最后一步）。
 *
 * 更新包 Dafeiyu-X.Y.Z-macOS-arm64-Update.zip 里是 manifest.json 和 Dafeiyu-X.Y.Z-macOS-arm64-App.zip
 * （用 ditto 压缩的 Dafeiyu.app）。校验通过后，大肥鱼写一个 sh 脚本并在后台运行它，然后自己退出；脚本：
 *   1. 等大肥鱼完全退出
 *   2. 用 ditto 解压新的 Dafeiyu.app（保留应用包里的符号链接），检查签名完整（Apple 芯片上签名不对的程序打不开）
 *   3. 把旧的 Dafeiyu.app 换成新的（失败时放回旧的），去掉“从网上下载”的隔离标记
 *   4. 重新打开大肥鱼；没换成功时写下原因，重新打开的旧版会提示一次
 *
 * 应用要放在自己能写入的位置（一般是「应用程序」文件夹）。直接从磁盘映像里打开、
 * 或被 macOS 隔离运行（App Translocation）时换不了，提前提示用户先把大肥鱼拖进「应用程序」。
 *
 * 不依赖 Electron，CI 在 macOS 上用普通 Node.js 和真实的 sh / ditto 测试。
 */
import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

/** 进程所在的 .app（/Applications/Dafeiyu.app/Contents/MacOS/Dafeiyu → /Applications/Dafeiyu.app） */
export const appBundlePath = (execPath: string) => {
  const macos = dirname(execPath)
  const contents = dirname(macos)
  const bundle = dirname(contents)
  return basename(macos) === 'MacOS' && basename(contents) === 'Contents' && bundle.endsWith('.app')
    ? bundle
    : null
}

export type MacInstallProblem =
  /** 不是从 .app 里运行的（开发时用 electron . 启动） */
  | 'not-bundle'
  /** macOS 把没挪过位置的下载应用放到只读的临时位置运行（App Translocation） */
  | 'translocated'
  /** 直接从磁盘映像（.dmg）里打开的 */
  | 'disk-image'
  /** 应用所在的文件夹不能写入 */
  | 'not-writable'

const writable = (path: string) => {
  try {
    accessSync(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** 能不能就地替换这个 .app；能换时返回 null */
export const macInstallProblem = (
  bundle: string | null,
  check: { writable(path: string): boolean } = { writable }
): MacInstallProblem | null => {
  if (!bundle) {
    return 'not-bundle'
  }
  if (bundle.includes('/AppTranslocation/')) {
    return 'translocated'
  }
  if (!check.writable(dirname(bundle))) {
    return bundle.startsWith('/Volumes/') ? 'disk-image' : 'not-writable'
  }
  if (!check.writable(bundle)) {
    return 'not-writable'
  }
  return null
}

/** sh 单引号字符串 */
export const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

export type MacUpdatePlan = {
  /** 当前大肥鱼进程，脚本等它退出 */
  pid: number
  /** 校验过的 Dafeiyu-X.Y.Z-macOS-arm64-App.zip */
  appZip: string
  /** 要替换的 .app */
  bundle: string
  /** 新版本号（写进日志和失败记录） */
  version: string
  /** 脚本、解压用的临时文件夹 */
  workDir: string
  /** 升级日志 */
  logFile: string
  /** 换失败时写下原因的文件，旧版打开后提示一次 */
  resultFile: string
  /** 换好后重新打开大肥鱼（测试时可以不打开） */
  relaunch?: boolean
}

/** 升级脚本（/bin/sh） */
export const macUpdateScript = (plan: MacUpdatePlan) => {
  const q = shellQuote
  return `#!/bin/sh
# 大肥鱼 Mac 版升级到 ${plan.version}：等旧版退出 → 解压新版 → 检查签名 → 替换 → 重新打开
PID=${plan.pid}
ZIP=${q(plan.appZip)}
APP=${q(plan.bundle)}
STAGE=${q(join(plan.workDir, 'stage'))}
OLD=${q(`${plan.bundle}.dafeiyu-old`)}
LOG=${q(plan.logFile)}
RESULT=${q(plan.resultFile)}
VERSION=${q(plan.version)}
RELAUNCH=${plan.relaunch === false ? 0 : 1}
mkdir -p "$(dirname "$LOG")"
exec >>"$LOG" 2>&1
echo "== $(date '+%Y-%m-%d %H:%M:%S') 升级到 $VERSION：$APP"

fail() {
  echo "失败：$1"
  printf '{"ok":false,"version":"%s","error":"%s","at":"%s"}\\n' "$VERSION" "$1" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$RESULT"
  rm -rf "$STAGE"
  if [ "$RELAUNCH" = 1 ]; then /usr/bin/open "$APP"; fi
  exit 1
}

# 1. 等大肥鱼退出（最多 60 秒）
i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 300 ]; then fail "old-app-still-running"; fi
  sleep 0.2
done

# 2. 解压并检查新版
rm -rf "$STAGE"
mkdir -p "$STAGE" || fail "stage"
/usr/bin/ditto -x -k "$ZIP" "$STAGE" || fail "unzip"
NEW=""
for candidate in "$STAGE"/*.app; do
  if [ -d "$candidate" ]; then NEW="$candidate"; break; fi
done
[ -n "$NEW" ] || fail "no-app-in-package"
/usr/bin/codesign --verify --deep --strict "$NEW" || fail "signature"
/usr/bin/xattr -dr com.apple.quarantine "$NEW" 2>/dev/null

# 3. 替换：先把旧版挪开，放不进去就挪回来
rm -rf "$OLD"
mv "$APP" "$OLD" || fail "move-old"
if ! mv "$NEW" "$APP"; then
  rm -rf "$APP"
  mv "$OLD" "$APP"
  fail "move-new"
fi
rm -rf "$OLD" "$STAGE" "$ZIP"
rm -f "$RESULT"
echo "完成"

# 4. 重新打开
if [ "$RELAUNCH" = 1 ]; then /usr/bin/open "$APP"; fi
exit 0
`
}

/** 写好脚本并在后台运行（不随大肥鱼退出），调用方随后应立即退出 */
export const launchMacUpdate = async (plan: MacUpdatePlan) => {
  await mkdir(plan.workDir, { recursive: true })
  const script = join(plan.workDir, 'update.sh')
  writeFileSync(script, macUpdateScript(plan), { mode: 0o755 })
  const child = spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' })
  child.unref()
  return script
}

/** 默认的日志和失败记录位置：~/Library/Logs/Dafeiyu */
export const macUpdateLogDir = () => join(homedir(), 'Library', 'Logs', 'Dafeiyu')

export type MacUpdateFailure = { ok: false; version?: string; error?: string; at?: string }

/** 上次升级没换成功：读出原因并删掉记录（只提示一次） */
export const takeMacUpdateFailure = (resultFile: string): MacUpdateFailure | null => {
  if (!existsSync(resultFile)) {
    return null
  }
  try {
    const value = JSON.parse(readFileSync(resultFile, 'utf8')) as MacUpdateFailure
    return value && value.ok === false ? value : null
  } catch {
    return null
  } finally {
    rmSync(resultFile, { force: true })
  }
}
