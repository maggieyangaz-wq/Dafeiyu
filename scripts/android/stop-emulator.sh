#!/usr/bin/env bash
# 关闭 start-emulator.sh 启动的模拟器，便于同一任务内接着启动另一个 API 级别。
set -uo pipefail
export PATH="$ANDROID_HOME/platform-tools:$PATH"
adb emu kill >/dev/null 2>&1 || true
for _ in $(seq 1 30); do
  pgrep -f 'qemu-system|emulator64|/emulator/emulator' >/dev/null || break
  sleep 2
done
pkill -9 -f 'qemu-system' >/dev/null 2>&1 || true
adb kill-server >/dev/null 2>&1 || true
echo "✓ 模拟器已关闭"
