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

yes | "$sdkmanager" --licenses >/dev/null || true
"$sdkmanager" --install "emulator" "platform-tools" "$image" >/dev/null
echo no | "$avdmanager" create avd --force -n "dfy-api${api}" -k "$image" -d pixel_6 >/dev/null

export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
nohup emulator -avd "dfy-api${api}" -no-window -no-audio -no-boot-anim -no-snapshot \
  -gpu swiftshader_indirect -camera-back none -camera-front none -memory 4096 \
  >"${RUNNER_TEMP:-/tmp}/emulator-${api}.log" 2>&1 &

adb wait-for-device
deadline=$((SECONDS + 600))
until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do
  if [ $SECONDS -gt $deadline ]; then
    echo "::error::模拟器 API ${api} 启动超时"
    tail -50 "${RUNNER_TEMP:-/tmp}/emulator-${api}.log" || true
    exit 1
  fi
  sleep 5
done
# 关闭动画、保持亮屏、解锁
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
adb shell svc power stayon true
adb shell input keyevent 82 || true
echo "✓ 模拟器 API ${api} 已启动：$(adb shell getprop ro.build.version.release | tr -d '\r')（WebView $(adb shell dumpsys webviewupdate | sed -n 's/.*Current WebView package (name, version): //p' | tr -d '\r')）"
