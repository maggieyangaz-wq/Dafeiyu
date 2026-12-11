#!/usr/bin/env bash
# Mac 安装 / 运行 / 升级测试（GitHub Actions macOS 运行器，Apple 芯片）。
#   1. 打开 .dmg：里面有 Dafeiyu.app 和「应用程序」的快捷方式；应用是本机签名（ad-hoc）且签名完整
#   2. 像用户一样把 Dafeiyu.app 拷到 /Applications，冒烟测试（加载界面、版本号、桌面桥接）
#   3. 本版本更新包对已安装的同版本必须被拒绝；去掉发布签名的更新包必须被拒绝
#   4. “检查更新”：本地模拟 GitHub Releases 提供下一版本，应用在线下载、校验，退出后由升级脚本换成新版并重新打开
#   5. 旧版本更新包被拒绝（不允许降级）
#   6. 重新装回本版本，“上传更新包”升级到下一版本
#   7. 更改数据存放位置：搬到别的文件夹（带空格和中文），聊天数据（Chromium 存储）跟着搬，旧位置只剩指针文件；
#      升级后仍用新位置；最后搬回默认位置
#   8. 应用不在能写入的位置（直接从磁盘映像打开）时，更新包校验会提示先移到「应用程序」
#   9. “只更新界面”的小更新包：电脑端程序没变时，检查更新只下载界面（约 8MB），装到数据文件夹，
#      版本号和界面换成新版，应用本身（签名）不变；比它旧的完整更新包被拒绝
# 用法：scripts/macos/upgrade-test.sh <Dmg> <本版本 Update.zip> <下一版本 Update.zip> <输出文件夹> <界面小更新包 Desktop-Web-Update.zip>
set -euo pipefail

DMG="$1"
UPDATE="$2"
NEXT_UPDATE="$3"
OUT="$4"
WEB_UPDATE="$5"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MOCK_SERVER="$ROOT/desktop/scripts/mock-release-server.mjs"
APP=/Applications/Dafeiyu.app
EXE="$APP/Contents/MacOS/Dafeiyu"
DEFAULT_DATA="$HOME/Library/Application Support/Dafeiyu"
LOG_DIR="$HOME/Library/Logs/Dafeiyu"
mkdir -p "$OUT"

manifest() { unzip -p "$1" manifest.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(`${JSON.parse(s)[process.argv[1]]}\n`))' "$2"; }
# 读 JSON 字段（不用 console.log：FORCE_COLOR 时 true / 数字会带颜色代码）
json() { node -e 'const v=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const r=process.argv[2].split(".").reduce((o,k)=>o?.[k],v);process.stdout.write(`${typeof r==="object"&&r!==null?JSON.stringify(r):r}\n`)' "$1" "$2"; }
installed_version() { /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist"; }
fail() { echo "::error::$*"; exit 1; }

CURRENT="$(manifest "$UPDATE" version)"
NEXT="$(manifest "$NEXT_UPDATE" version)"
WEB_NEXT="$(manifest "$WEB_UPDATE" version)"
echo "本版本 ${CURRENT}，下一版本测试包 ${NEXT}，界面小更新包 $WEB_NEXT"
[ "$(manifest "$WEB_UPDATE" kind)" = web-layer ] || fail "界面小更新包类型不对"
[ "$(manifest "$UPDATE" kind)" = macos-app ] || fail "更新包类型不对"
[ "$(manifest "$UPDATE" platform)-$(manifest "$UPDATE" arch)" = darwin-arm64 ] || fail "更新包平台不对"

# 退出所有正在运行的大肥鱼（升级后自动重新打开的）
quit_app() {
  pkill -f "$EXE" 2>/dev/null || true
  for _ in $(seq 1 50); do
    pgrep -f "$EXE" >/dev/null || return 0
    sleep 0.2
  done
  pkill -9 -f "$EXE" 2>/dev/null || true
}

# ---------- 1. 磁盘映像 ----------
MOUNT="$OUT/dmg"
mkdir -p "$MOUNT"
hdiutil attach -nobrowse -readonly -mountpoint "$MOUNT" "$DMG" >/dev/null
ls -la "$MOUNT"
[ -d "$MOUNT/Dafeiyu.app" ] || fail ".dmg 里没有 Dafeiyu.app"
[ -L "$MOUNT/Applications" ] || fail ".dmg 里没有「应用程序」快捷方式"
HELP="$MOUNT/打不开请看这里.txt"
[ -f "$HELP" ] || fail ".dmg 里没有「打不开请看这里.txt」"
grep -q 'xattr -dr com.apple.quarantine /Applications/Dafeiyu.app' "$HELP" || fail "说明里没有放行命令"
codesign --verify --deep --strict --verbose=2 "$MOUNT/Dafeiyu.app"
codesign -dv "$MOUNT/Dafeiyu.app" 2>&1 | tee "$OUT/codesign.txt"
grep -q 'Signature=adhoc' "$OUT/codesign.txt" || fail "应该是本机签名（ad-hoc）"
# 没有 Apple 开发者账号：Gatekeeper 不认可，第一次打开要用说明里的 xattr 命令放行（这里只记录结果）
spctl --assess --type execute --verbose=2 "$MOUNT/Dafeiyu.app" 2>&1 || true
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$MOUNT/Dafeiyu.app/Contents/Info.plist")" = "$CURRENT" ] || fail "版本号不对"
lipo -archs "$MOUNT/Dafeiyu.app/Contents/MacOS/Dafeiyu" | grep -q arm64 || fail "不是 arm64"
echo "✓ .dmg：Dafeiyu.app ${CURRENT}（arm64，本机签名）+「应用程序」快捷方式 + 打不开时的说明"

# 8. 直接从磁盘映像里运行：更新包校验提示先移到「应用程序」（磁盘映像只读）
set +e
"$MOUNT/Dafeiyu.app/Contents/MacOS/Dafeiyu" --inspect-update="$NEXT_UPDATE" --result="$OUT/inspect-from-dmg.json"
set -e
[ "$(json "$OUT/inspect-from-dmg.json" reason)" = app-location ] || fail "从磁盘映像运行时应提示先移到「应用程序」：$(cat "$OUT/inspect-from-dmg.json")"
echo "✓ 从磁盘映像直接打开时，升级前提示先移到「应用程序」（$(json "$OUT/inspect-from-dmg.json" detail)）"

install_from_dmg() {
  quit_app
  rm -rf "$APP"
  ditto "$MOUNT/Dafeiyu.app" "$APP"
  [ "$(installed_version)" = "$CURRENT" ] || fail "安装后版本不对"
}

# ---------- 2. 安装与冒烟测试 ----------
smoke() {
  local label="$1" expected="$2" file="$OUT/smoke-$1.json"
  "$EXE" --smoke-test="$file"
  [ "$(json "$file" ok)" = true ] || fail "冒烟测试失败（${label}）：$(cat "$file")"
  [ "$(json "$file" version)" = "$expected" ] || fail "冒烟测试版本不对（${label}）"
  echo "✓ 冒烟测试（${label}）：版本 ${expected}，数据位置 $(json "$file" userData)"
}
install_from_dmg
# 浏览器下载的 .dmg 带隔离属性，拖进「应用程序」的副本里每个文件也都带着（第一次打开因此被拦）。
# 模拟一下，再运行说明里的那行命令，确认它能把隔离属性全部去掉
find "$APP" -exec xattr -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;" {} +
xattr -p com.apple.quarantine "$APP/Contents/MacOS/Dafeiyu" >/dev/null || fail "没能模拟隔离属性"
FIX="$(grep -o 'xattr -dr com.apple.quarantine /Applications/Dafeiyu.app' "$HELP")"
$FIX
LEFT="$(xattr -rl "$APP" | grep com.apple.quarantine || true)"
[ -z "$LEFT" ] || fail "说明里的命令没有去掉全部隔离属性：$(echo "$LEFT" | head -3)"
codesign --verify --deep --strict "$APP" || fail "放行后签名校验失败"
echo "✓ 说明里的放行命令去掉了全部隔离属性，签名仍然有效"
smoke installed "$CURRENT"

# ---------- 3. 同版本被拒绝 ----------
inspect() {
  local zip="$1" file="$OUT/inspect-$(basename "$1").json"
  set +e
  "$EXE" --inspect-update="$zip" --result="$file"
  set -e
  json "$file" reason
}
[ "$(inspect "$UPDATE")" = same ] || fail "同版本更新包应被拒绝"
echo "✓ 同版本更新包被拒绝"
# 去掉签名的更新包（模拟被人改过或不是我们发布的包）必须被拒绝
cp "$NEXT_UPDATE" "$OUT/unsigned-update.zip"
zip -q -d "$OUT/unsigned-update.zip" manifest.sig
[ "$(inspect "$OUT/unsigned-update.zip")" = bad-signature ] || fail "没有签名的更新包应被拒绝"
echo "✓ 没有发布签名的更新包被拒绝"

# 升级脚本换好应用后会重新打开大肥鱼
wait_upgraded() {
  local target="$1"
  for _ in $(seq 1 150); do
    if [ "$(installed_version 2>/dev/null)" = "$target" ] && grep -q '完成' "$LOG_DIR/update.log" 2>/dev/null; then
      break
    fi
    sleep 0.4
  done
  cat "$LOG_DIR/update.log" || true
  [ "$(installed_version)" = "$target" ] || fail "没有升级到 $target"
  codesign --verify --deep --strict "$APP" || fail "升级后签名不完整"
  [ ! -e "$APP.dafeiyu-old" ] || fail "旧版没有清理"
  for _ in $(seq 1 50); do
    pgrep -f "$EXE" >/dev/null && break
    sleep 0.2
  done
  pgrep -f "$EXE" >/dev/null || fail "升级后没有重新打开大肥鱼"
  echo "✓ 已换成 $target 并重新打开"
  quit_app
}

# ---------- 4. 检查更新（在线升级） ----------
RELEASE_DIR="$OUT/mock-release"
rm -rf "$RELEASE_DIR" && mkdir -p "$RELEASE_DIR"
cp "$NEXT_UPDATE" "$RELEASE_DIR/"
PORT_FILE="$OUT/mock-release.port"
rm -f "$PORT_FILE"
node "$MOCK_SERVER" --dir "$RELEASE_DIR" --port-file "$PORT_FILE" &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true; quit_app; hdiutil detach "$MOUNT" -force >/dev/null 2>&1 || true' EXIT
for _ in $(seq 1 60); do [ -s "$PORT_FILE" ] && break; sleep 0.5; done
ORIGIN="$(cat "$PORT_FILE")"
export DFY_UPDATE_API="$ORIGIN" DFY_UPDATE_WEB="$ORIGIN"
"$EXE" --check-update --result="$OUT/check-update.json"
[ "$(json "$OUT/check-update.json" status)" = available ] || fail "检查更新应发现新版本：$(cat "$OUT/check-update.json")"
[ "$(json "$OUT/check-update.json" release.assetName)" = "Dafeiyu-$NEXT-macOS-arm64-Update.zip" ] || fail "应下载 Mac 更新包"
echo "✓ 检查更新发现新版本 ${NEXT}（$(json "$OUT/check-update.json" release.assetName)）"
rm -f "$LOG_DIR/update.log"
"$EXE" --online-update --result="$OUT/online-update.json" || fail "--online-update 失败：$(cat "$OUT/online-update.json")"
echo "✓ 已下载并通过 SHA256SUMS.txt 与更新包校验，升级脚本已启动"
wait_upgraded "$NEXT"
unset DFY_UPDATE_API DFY_UPDATE_WEB
smoke online-updated "$NEXT"

# ---------- 5. 降级被拒绝 ----------
[ "$(inspect "$UPDATE")" = older ] || fail "旧版本更新包应被拒绝"
echo "✓ 旧版本更新包被拒绝（不允许降级）"

# ---------- 6. 上传更新包 ----------
install_from_dmg
smoke reinstalled "$CURRENT"
rm -f "$LOG_DIR/update.log"
"$EXE" --apply-update="$NEXT_UPDATE" --result="$OUT/apply-update.json" || fail "--apply-update 失败：$(cat "$OUT/apply-update.json")"
wait_upgraded "$NEXT"
smoke uploaded "$NEXT"

# ---------- 7. 数据存放位置 ----------
install_from_dmg
smoke before-move "$CURRENT"
MARKER="$(json "$OUT/smoke-before-move.json" storageMarker.next)"
PICKED="$OUT/外接 硬盘/我的 文件"
mkdir -p "$PICKED" && echo keep > "$PICKED/别的文件.txt"
"$EXE" --set-data-dir="$PICKED" --result="$OUT/set-data-dir.json" --locale=zh-CN || fail "选择数据位置失败：$(cat "$OUT/set-data-dir.json")"
TARGET="$(json "$OUT/set-data-dir.json" target)"
[ "$TARGET" = "$PICKED/Dafeiyu" ] || fail "已有别的文件时应在里面建 Dafeiyu 子文件夹：$TARGET"
"$EXE" --migrate-data-dir --result="$OUT/migrate.json" || fail "搬移失败：$(cat "$OUT/migrate.json")"
[ "$(ls -A "$DEFAULT_DATA")" = data-location.json ] || fail "旧位置应只剩指针文件：$(ls -A "$DEFAULT_DATA")"
smoke moved "$CURRENT"
[ "$(json "$OUT/smoke-moved.json" userData)" = "$TARGET" ] || fail "没有用新位置"
[ "$(json "$OUT/smoke-moved.json" storageMarker.previous)" = "$MARKER" ] || fail "聊天数据没有跟着搬"
echo "✓ 数据搬到 ${TARGET}，聊天数据跟着过去"
rm -f "$LOG_DIR/update.log"
"$EXE" --apply-update="$NEXT_UPDATE" --result="$OUT/apply-update-moved.json" || fail "--apply-update 失败"
wait_upgraded "$NEXT"
smoke moved-updated "$NEXT"
[ "$(json "$OUT/smoke-moved-updated.json" userData)" = "$TARGET" ] || fail "升级后没有沿用新位置"
echo "✓ 升级后仍用新位置"
"$EXE" --set-data-dir="$DEFAULT_DATA" --exact=1 --result="$OUT/set-back.json" --locale=zh-CN || fail "搬回失败：$(cat "$OUT/set-back.json")"
"$EXE" --migrate-data-dir --result="$OUT/migrate-back.json" || fail "搬回失败：$(cat "$OUT/migrate-back.json")"
smoke moved-back "$NEXT"
[ "$(json "$OUT/smoke-moved-back.json" userData)" = "$DEFAULT_DATA" ] || fail "没有搬回默认位置"
echo "✓ 搬回默认位置"

# ---------- 9. 只更新界面的小更新包 ----------
# 发布里同时有完整更新包时也应选小更新包；这里只放小更新包，选错了就找不到文件
rm -rf "$RELEASE_DIR" && mkdir -p "$RELEASE_DIR"
cp "$WEB_UPDATE" "${WEB_UPDATE%.zip}.json" "$RELEASE_DIR/"
export DFY_UPDATE_API="$ORIGIN" DFY_UPDATE_WEB="$ORIGIN"
"$EXE" --check-update --result="$OUT/check-web-layer.json" || fail "检查更新失败：$(cat "$OUT/check-web-layer.json")"
[ "$(json "$OUT/check-web-layer.json" release.version)" = "$WEB_NEXT" ] || fail "检查更新应发现 ${WEB_NEXT}：$(cat "$OUT/check-web-layer.json")"
[ "$(json "$OUT/check-web-layer.json" release.kind)" = web-layer ] || fail "应只更新界面：$(cat "$OUT/check-web-layer.json")"
echo "✓ 检查更新发现 ${WEB_NEXT}，只需下载界面（$(json "$OUT/check-web-layer.json" release.size) 字节）"
"$EXE" --online-update --result="$OUT/online-web-layer.json" || fail "--online-update 失败：$(cat "$OUT/online-web-layer.json")"
unset DFY_UPDATE_API DFY_UPDATE_WEB
quit_app
[ "$(installed_version)" = "$NEXT" ] || fail "只更新界面时不应换掉应用"
codesign --verify --deep --strict "$APP" || fail "只更新界面后应用签名应仍然完整"
"$EXE" --print-version="$OUT/print-version-web-layer.json"
[ "$(json "$OUT/print-version-web-layer.json" version)" = "$WEB_NEXT" ] || fail "装上小更新包后版本应为 ${WEB_NEXT}：$(cat "$OUT/print-version-web-layer.json")"
[ "$(json "$OUT/print-version-web-layer.json" webLayer)" = "$WEB_NEXT" ] || fail "没有用上小更新包"
[ -f "$DEFAULT_DATA/web-update/$WEB_NEXT/index.html" ] || fail "数据文件夹里没有新界面"
smoke web-layer "$WEB_NEXT"
[ "$(json "$OUT/smoke-web-layer.json" webLayer)" = "$WEB_NEXT" ] || fail "冒烟测试应使用小更新包里的界面"
[ "$(inspect "$NEXT_UPDATE")" = older ] || fail "比界面版本旧的完整更新包应被拒绝"
echo "✓ 小更新包装到数据文件夹，大肥鱼版本 ${WEB_NEXT}（应用仍是 ${NEXT}，签名完整）；比它旧的完整更新包被拒绝"

echo "✓ Mac 安装、升级、只更新界面与数据位置测试全部通过"
