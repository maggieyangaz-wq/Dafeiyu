#!/usr/bin/env bash
# 网络下载类命令失败时自动重试（GitHub Actions 用）：软件源、Maven、npm 偶尔限流或断线，
# 重跑一次通常就好，不该让整个 CI 变红、给仓库主人发失败邮件。
# 只用在「重跑没有副作用」的命令上（下载、安装、构建），不要包测试：测试失败要如实报告。
# 用法：scripts/ci/retry.sh <最多次数> <命令> [参数...]
set -uo pipefail
max="${1:?用法：retry.sh <最多次数> <命令> [参数...]}"
shift
attempt=1
while true; do
  "$@" && exit 0
  status=$?
  if [ "$attempt" -ge "$max" ]; then
    echo "::error::命令连续 ${max} 次失败（退出码 ${status}）：$*"
    exit "$status"
  fi
  wait_seconds=$((attempt * 30))
  echo "::warning::第 ${attempt} 次失败（退出码 ${status}），${wait_seconds} 秒后重试：$*"
  sleep "$wait_seconds"
  attempt=$((attempt + 1))
done
