#!/usr/bin/env bash
# 「结果汇总」：列出本次运行每个任务的结果，没通过的写明是哪个步骤，写进运行的摘要页。
# 试跑（草稿 PR）时任务失败不会让整次运行失败，所以要看这里或各任务的结果，不能只看运行是绿的。
# 这一步自己永远不失败（试跑时更不能失败，否则又会发失败邮件）。
# 用法：scripts/ci/summarize-run.sh <true|false：是否试跑>
set -uo pipefail
trial="${1:-false}"
summary="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
self="${SUMMARY_JOB_NAME:-结果汇总}"

if ! jobs="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/${GITHUB_RUN_ATTEMPT:-1}/jobs?per_page=100")"; then
  echo "::warning::读不到本次运行的任务列表，跳过汇总"
  exit 0
fi

lines="$(jq -r --arg self "$self" '
  .jobs[]
  | select(.name != $self and (.name | endswith(" / " + $self) | not))
  | ([.steps[]? | select(.conclusion == "failure") | .name] | join("、")) as $steps
  # 试跑时任务设了 continue-on-error，任务本身的结论可能不显示失败，所以有失败的步骤就算失败
  | (if $steps != "" then "failure" else (.conclusion // .status) end) as $result
  | (if $result == "success" then "✅"
     elif $result == "failure" then "❌"
     elif $result == "skipped" then "⏭️"
     elif $result == "cancelled" then "⏹️"
     else "❔" end) as $icon
  | "\($result)\t\($icon) \(.name)\(if $steps != "" then "：没通过的步骤「" + $steps + "」" else "" end)"
' <<<"$jobs")"

failed="$(printf '%s\n' "$lines" | awk -F'\t' '$1 == "failure" { sub(/^[^ ]+ /, "", $2); print $2 }')"
{
  if [ "$trial" = "true" ]; then
    echo "## 试跑结果（草稿 PR，失败不发邮件）"
  else
    echo "## 运行结果"
  fi
  echo
  printf '%s\n' "$lines" | cut -f2 | sed 's/^/- /'
  echo
  if [ -n "$failed" ]; then
    if [ "$trial" = "true" ]; then
      echo "**试跑没通过**：修好再推送，全部通过后才能把 PR 转为正式（Ready for review）。"
    else
      echo "**没通过**：见上面标 ❌ 的任务和步骤。"
    fi
  else
    echo "全部通过。"
  fi
} >> "$summary"

if [ -n "$failed" ]; then
  while IFS= read -r line; do
    [ -n "$line" ] && echo "::warning title=$([ "$trial" = "true" ] && echo 试跑没通过 || echo 没通过)::${line}"
  done <<<"$failed"
fi
exit 0
