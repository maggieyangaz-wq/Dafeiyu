#!/usr/bin/env bash
# 在 GitHub Actions 的 Ubuntu 运行器上启动无界面安卓模拟器（需要 KVM）。
# 用法：scripts/android/start-emulator.sh <API 级别> [google_apis|default] [x86_64]
set -euo pipefail
api="${1:-30}"
target="${2:-google_apis}"
arch="${3:-x86_64}"
image="system-images;android-${api};${target};${arch}"
sdkmanager="$(ls "$ANDROID_HOME"/cmdline-tools/*/bin/sdkmanager | sort -V | tail -1)"
avdmanager="$(dirname "$sdkmanager")/avdmanager"

# 允许当前用户使用 KVM 硬件加速
if [ -e /dev/kvm ]; then
  echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules >/dev/null
  sudo udevadm control --reload-rules
  sudo udevadm trigger --name-match=kvm
fi

log="${RUNNER_TEMP:-/tmp}/emulator-${api}.log"
fail() {
  echo "::error::$1"
  echo "---- emulator log ----"
  tail -80 "$log" 2>/dev/null || true
  exit 1
}

echo "→ 安装 $image"
yes 2>/dev/null | "$sdkmanager" --licenses >/dev/null 2>&1 || true
# 下载偶尔断线：没装上就再下一次
for attempt in 1 2 3; do
  yes 2>/dev/null | timeout 900 "$sdkmanager" --install "emulator" "platform-tools" "$image" | grep -vE '^\[=*\s*\]|^$' | tail -5 || true
  [ -d "$ANDROID_HOME/system-images/android-${api}/${target}/${arch}" ] && break
  [ "$attempt" -lt 3 ] || fail "系统镜像 $image 安装失败（试了 3 次）"
  echo "::warning::系统镜像 $image 第 ${attempt} 次没装上，30 秒后重试"
  sleep 30
done
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
mkdir -p "$ANDROID_AVD_HOME"
echo no | "$avdmanager" create avd --force -n "dfy-api${api}" -k "$image" -p "$ANDROID_AVD_HOME/dfy-api${api}.avd" || fail "创建 AVD 失败"
[ -f "$ANDROID_AVD_HOME/dfy-api${api}.ini" ] || fail "AVD 配置文件不存在：$ANDROID_AVD_HOME/dfy-api${api}.ini"
# 常见手机屏幕尺寸，便于截图检查
cat >> "$ANDROID_AVD_HOME/dfy-api${api}.avd/config.ini" <<'CONFIG'
hw.lcd.width=1080
hw.lcd.height=2400
hw.lcd.density=420
hw.keyboard=yes
CONFIG

export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
emulator -accel-check || true
# 后置摄像头用模拟画面：附件菜单测试要用系统相机真的拍一张照片
boot() {
  echo "→ 启动模拟器 $*"
  nohup emulator -avd "dfy-api${api}" -no-window -no-audio -no-boot-anim -no-snapshot \
    -gpu swiftshader_indirect -camera-back emulated -camera-front none -memory 4096 "$@" \
    >"$log" 2>&1 &
  local emulator_pid=$!
  local deadline=$((SECONDS + 600))
  until [ "$(timeout 10 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do
    if ! kill -0 "$emulator_pid" 2>/dev/null; then
      echo "模拟器 API ${api} 进程已退出"
      return 1
    fi
    if [ $SECONDS -gt $deadline ]; then
      echo "模拟器 API ${api} 启动超时"
      return 1
    fi
    sleep 5
  done
}
# 模拟器偶尔第一次起不来（卡在开机、进程崩溃），清空数据再试一次；两次都不行才算失败
if ! boot; then
  echo "::warning::模拟器 API ${api} 第一次没启动起来，清空数据重试一次"
  echo "---- 第一次的模拟器日志 ----"
  tail -40 "$log" 2>/dev/null || true
  "$(dirname "$0")/stop-emulator.sh"
  boot -wipe-data || fail "模拟器 API ${api} 两次都没启动起来"
fi
# 关闭动画、保持亮屏、解锁
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
adb shell svc power stayon true
# 不弹出其他应用的崩溃 / 无响应对话框（模拟器启动初期系统应用常常卡顿）
adb shell settings put global hide_error_dialogs 1 || true
adb shell settings put secure anr_show_background 0 || true
adb shell input keyevent 82 || true
echo "✓ 模拟器 API ${api} 已启动：$(adb shell getprop ro.build.version.release | tr -d '\r')（WebView $(adb shell dumpsys webviewupdate | sed -n 's/.*Current WebView package (name, version): //p' | tr -d '\r')）"
