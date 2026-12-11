#!/usr/bin/env bash
# 运行一项测试，并把结果写进本次运行的摘要页（GITHUB_STEP_SUMMARY），失败时用测试名标出错误，
# 打开运行页面第一眼就能看到是哪一项没过，不用翻几千行日志。
# 用法：scripts/ci/run-test.sh [--retry] "<测试名>" <命令> [参数...]
#   --retry  失败后再跑一次（只给依赖系统界面、偶尔会抖的模拟器测试用），第二次通过记为警告。
#            重跑前会先执行环境变量 RETRY_SETUP 里的命令（例如清空应用数据）。
set -uo pipefail
retry=false
if [ "${1:-}" = "--retry" ]; then
  retry=true
  shift
fi
name="${1:?用法：run-test.sh [--retry] \"<测试名>\" <命令> [参数...]}"
shift
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

started=$SECONDS
"$@"
status=$?
if [ "$status" -ne 0 ] && [ "$retry" = true ]; then
  echo "::warning title=${name}::第一次失败（退出码 ${status}），重跑一次"
  if [ -n "${RETRY_SETUP:-}" ]; then
    bash -c "$RETRY_SETUP" || true
  fi
  "$@"
  status=$?
  if [ "$status" -eq 0 ]; then
    echo "::warning title=${name}::第一次失败，重跑后通过（可能是偶发问题，留意是否反复出现）"
    echo "- ⚠️ ${name}：第一次失败，重跑后通过（$((SECONDS - started)) 秒）" >> "$summary"
    exit 0
  fi
fi
if [ "$status" -eq 0 ]; then
  echo "- ✅ ${name}（$((SECONDS - started)) 秒）" >> "$summary"
  exit 0
fi
echo "::error title=${name}::测试没通过（退出码 ${status}），错误信息见这一步的日志末尾"
echo "- ❌ **${name}**：没通过（退出码 ${status}），错误信息见这一步的日志末尾" >> "$summary"
exit "$status"
