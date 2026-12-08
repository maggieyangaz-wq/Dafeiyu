#!/usr/bin/env bash
# 安卓安装 / 运行 / 覆盖升级测试（在已启动的模拟器上运行）。
#   1. 若提供上一正式版：先安装上一版，再覆盖安装本版本（真实升级路径）
#   2. 否则直接安装本版本
#   3. 启动并检查界面、截图
#   4. 再用同一签名的“下一版本”测试包覆盖升级，确认本版本今后可被覆盖升级
#   5. 降级安装必须被系统拒绝（versionCode 单调递增）
# 用法：scripts/android/upgrade-test.sh <本版本.apk> <下一版本测试.apk> <临时输出目录> [上一正式版.apk] [--require-ui]
set -euo pipefail
current="$1"
next="$2"
out="$3"
previous="${4:-}"
require_ui="${5:-}"
pkg=com.dafeiyu.app
mkdir -p "$out"
build_tools="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
api="$(adb shell getprop ro.build.version.sdk | tr -d '\r')"

apk_version() { "$build_tools/aapt2" dump badging "$1" | sed -n "s/^package: .*versionName='\([^']*\)'.*/\1/p"; }
installed_field() { adb shell dumpsys package "$pkg" | tr -d '\r' | sed -n "s/^ *$1=//p" | head -1; }

install_apk() {
  local apk="$1" label="$2"
  echo "→ 安装 $label：$(basename "$apk")（$(apk_version "$apk")）"
  local result
  result="$(adb install -r "$apk" 2>&1 | tr -d '\r' || true)"
  echo "$result"
  if ! grep -q '^Success' <<<"$result"; then
    echo "::error::安装 $label 失败（API $api）：$result"
    exit 1
  fi
  local expected installed
  expected="$(apk_version "$apk")"
  installed="$(installed_field versionName)"
  if [ "$installed" != "$expected" ]; then
    echo "::error::安装后版本为 $installed，期望 $expected"
    exit 1
  fi
}

# 不上传测试产物，失败时把关键信息直接打印到日志
diagnose() {
  local label="$1"
  echo "---- 界面文字（$label，API $api）----"
  grep -o 'text="[^"]\+"\|content-desc="[^"]\+"' "$out/ui-$label.xml" 2>/dev/null | head -40 || true
  echo "---- logcat（$label，API $api）----"
  grep -iE "$pkg|chromium|AndroidRuntime|Capacitor" "$out/logcat-api${api}-$label.txt" 2>/dev/null | tail -60 || true
}

# 模拟器偶尔弹出系统界面的“无响应”对话框（如 Pixel Launcher），会挡住界面树；点“等待”关掉它
dismiss_system_dialogs() {
  local xml="$1" bounds x1 y1 x2 y2
  grep -qE "isn't responding|没有响应|无响应" "$xml" 2>/dev/null || return 1
  bounds="$(grep -oE 'text="(Wait|等待)"[^>]*bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' "$xml" | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]' | head -1)"
  if [ -n "$bounds" ]; then
    read -r x1 y1 x2 y2 <<<"$(tr '[],' '   ' <<<"$bounds")"
    adb shell input tap $(((x1 + x2) / 2)) $(((y1 + y2) / 2)) || true
  else
    adb shell input keyevent KEYCODE_ENTER || true
  fi
  echo "ℹ︎ 关闭了系统“无响应”对话框"
  return 0
}

launch_and_check() {
  local label="$1"
  adb logcat -c || true
  adb shell am force-stop "$pkg" || true
  adb shell am start -W -n "$pkg/.MainActivity" | tr -d '\r'
  local text="" pid=""
  for _ in $(seq 1 20); do
    sleep 3
    pid="$(adb shell pidof "$pkg" | tr -d '\r' || true)"
    adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
    adb pull /sdcard/ui.xml "$out/ui-$label.xml" >/dev/null 2>&1 || true
    if dismiss_system_dialogs "$out/ui-$label.xml"; then
      continue
    fi
    text="$(cat "$out/ui-$label.xml" 2>/dev/null || true)"
    if grep -qE '大肥鱼|Dafeiyu|API Key' <<<"$text"; then
      break
    fi
  done
  adb exec-out screencap -p > "$out/screen-api${api}-$label.png" || true
  adb logcat -d > "$out/logcat-api${api}-$label.txt" || true
  if [ -z "$pid" ]; then
    diagnose "$label"
    echo "::error::$label 启动后进程不存在（API $api）"
    exit 1
  fi
  if grep -A5 "FATAL EXCEPTION" "$out/logcat-api${api}-$label.txt" | grep "$pkg" >/dev/null; then
    diagnose "$label"
    echo "::error::$label 运行时崩溃（API $api），见上方 logcat"
    exit 1
  fi
  if grep -q '无法在当前浏览器内核中运行' <<<"$text" && [ "$api" -ge 33 ] && [ -z "${retried:-}" ]; then
    # 新系统自带的 WebView 足够新；首次启动若显示了提示，记录信息后重启应用再看一次
    echo "::warning::API $api 首次启动显示了 WebView 过旧提示，重启应用后重试"
    diagnose "$label"
    retried=1 launch_and_check "$label-retry"
    return
  fi
  if grep -q '无法在当前浏览器内核中运行' <<<"$text"; then
    echo "ℹ︎ API $api 的系统 WebView 过旧，应用显示了更新 WebView 的提示（真机会通过应用商店更新 WebView）"
    if [ -n "$require_ui" ]; then
      diagnose "$label"
      echo "::error::API $api 上应用界面未能运行"
      exit 1
    fi
  elif grep -qE '大肥鱼|Dafeiyu|API Key' <<<"$text"; then
    echo "✓ $label 界面已显示"
  elif [ -n "$require_ui" ]; then
    diagnose "$label"
    echo "::error::$label 未检测到应用界面（API $api）"
    exit 1
  else
    echo "::warning::$label 未能从界面树读到应用文字（API $api），进程运行正常"
    diagnose "$label"
  fi
}

adb uninstall "$pkg" >/dev/null 2>&1 || true

if [ -n "$previous" ] && [ -f "$previous" ]; then
  install_apk "$previous" "上一正式版"
  launch_and_check previous
  first="$(installed_field firstInstallTime)"
  install_apk "$current" "本版本（覆盖升级）"
  if [ "$(installed_field firstInstallTime)" != "$first" ]; then
    echo "::error::覆盖升级后 firstInstallTime 改变，说明不是原地升级"
    exit 1
  fi
  echo "✓ 上一正式版 → 本版本 覆盖升级成功"
else
  install_apk "$current" "本版本"
fi
launch_and_check current

first="$(installed_field firstInstallTime)"
install_apk "$next" "下一版本测试包（覆盖升级）"
if [ "$(installed_field firstInstallTime)" != "$first" ]; then
  echo "::error::覆盖升级后 firstInstallTime 改变，说明不是原地升级"
  exit 1
fi
launch_and_check next
echo "✓ 本版本 → 下一版本 覆盖升级成功（数据保留，签名一致）"

downgrade="$(adb install -r "$current" 2>&1 | tr -d '\r' || true)"
if grep -q '^Success' <<<"$downgrade"; then
  echo "::error::降级安装没有被拒绝"
  exit 1
fi
echo "✓ 降级安装被拒绝：$(grep -o 'INSTALL_FAILED_[A-Z_]*' <<<"$downgrade" | head -1 || true)"
echo "✓ 安卓测试通过（API $api）"
