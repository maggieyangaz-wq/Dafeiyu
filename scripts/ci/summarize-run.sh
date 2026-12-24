#!/usr/bin/env bash
# 「结果汇总」：列出本次运行每个任务的结果，没通过的写明是哪个步骤，写进运行的摘要页。
# 试跑（草稿 PR）时任务失败不会让整次运行失败，所以要看这里或各任务的结果，不能只看运行是绿的。
# 没跑（GitHub 没有空闲机器）单独标成 ⏸️：不是没通过，但也绝不写成通过。
# 这一步自己永远不失败（试跑时更不能失败，否则又会发失败邮件）。
# 用法：scripts/ci/summarize-run.sh <true|false：是否试跑>
# 环境变量 MAC_RUN_ID：Mac 测试所在的运行，把它的任务也列出来
set -uo pipefail
trial="${1:-false}"
summary="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
self="${SUMMARY_JOB_NAME:-结果汇总}"

if ! jobs="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/${GITHUB_RUN_ATTEMPT:-1}/jobs?per_page=100")"; then
  echo "::warning::读不到本次运行的任务列表，跳过汇总"
  exit 0
fi
mac_jobs='{"jobs":[]}'
if [ -n "${MAC_RUN_ID:-}" ]; then
  mac_jobs="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$MAC_RUN_ID/jobs?per_page=100")" || mac_jobs='{"jobs":[]}'
fi

lines="$(jq -rn --arg self "$self" --argjson main "$jobs" --argjson mac "$mac_jobs" '
  ($main.jobs[]
    | select(.name != $self and (.name | endswith(" / " + $self) | not))
    # 只在正式 CI 里 Mac 没通过时才用得上的任务，平时跳过，不用列
    | select((.name == "Mac 没通过时让正式 CI 失败" and .conclusion == "skipped") | not)),
  ($mac.jobs[] | select(.conclusion != "skipped"))
  | ([.steps[]? | select(.conclusion == "failure") | .name] | join("、")) as $steps
  # 没分到机器：GitHub 取消了任务，没有运行器，一个步骤都没有。「Mac 测试」用步骤「Mac 没跑」表示（ci.yml）
  | (if $steps == "Mac 没跑" then "not-run"
     elif .conclusion == "cancelled" and (.runner_id // 0) == 0 and (.steps // [] | length) == 0 then "not-run"
     # 试跑时任务设了 continue-on-error，任务本身的结论可能不显示失败，所以有失败的步骤就算失败
     elif $steps != "" then "failure"
     else (.conclusion // .status) end) as $result
  | (if $result == "success" then "✅"
     elif $result == "failure" then "❌"
     elif $result == "skipped" then "⏭️"
     elif $result == "not-run" then "⏸️"
     elif $result == "cancelled" then "⏹️"
     else "❔" end) as $icon
  | "\($result)\t\($icon) \(.name)\(
      if $result == "not-run" then "：没跑，GitHub 没有空闲的机器"
      elif $steps != "" then "：没通过的步骤「" + $steps + "」"
      else "" end)"
')"

pick() { printf '%s\n' "$lines" | awk -F'\t' -v want="$1" '$1 == want { sub(/^[^ ]+ /, "", $2); print $2 }'; }
failed="$(pick failure)"
not_run="$(pick not-run)"
other="$(printf '%s\n' "$lines" | awk -F'\t' '$1 != "success" && $1 != "skipped" && $1 != "failure" && $1 != "not-run"')"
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
  fi
  if [ -n "$not_run" ]; then
    echo "**有任务没跑**：标 ⏸️ 的任务没等到 GitHub 的机器，不是没通过，但也不能当作通过。过一会儿只重跑这些任务。"
  fi
  if [ -z "$failed$not_run" ]; then
    if [ -n "$other" ]; then
      echo "有任务被取消或没有结果，不能当作全部通过。"
    else
      echo "全部通过。"
    fi
  fi
} >> "$summary"

warn() {
  while IFS= read -r line; do
    [ -n "$line" ] && echo "::warning title=$1::${line}"
  done
}
warn "$([ "$trial" = "true" ] && echo 试跑没通过 || echo 没通过)" <<<"$failed"
warn "没跑" <<<"$not_run"
exit 0
