#!/usr/bin/env bash
# PR 转为正式（ready_for_review）时运行：找同一个提交、同一个 main 上已经跑完的完整 CI（通常是草稿时的试跑）。
# 如果那次每个任务都通过了，就沿用它的结果，正式 CI 不再把全部测试重跑一遍。
# 原因：2026-12-11 PR #18 试跑全绿，转正式后重跑全部测试，两个 Mac 任务排队 15 分钟没分到 GitHub 的 Mac 机器、
# 被 GitHub 取消，整次运行算失败，又发了一封失败邮件。同一份代码只完整跑一次，而且是在不发邮件的试跑里。
# 结果写到 GITHUB_OUTPUT 的 passed=true|false；这个脚本自己永远不失败（找不到就 passed=false，正式 CI 照常全部重跑）。
# 用法：scripts/ci/find-passing-trial.sh <PR head sha> <PR base sha>
set -uo pipefail
head_sha="${1:?用法：find-passing-trial.sh <head sha> <base sha>}"
base_sha="${2:?用法：find-passing-trial.sh <head sha> <base sha>}"
output="${GITHUB_OUTPUT:-/dev/stdout}"
summary="${GITHUB_STEP_SUMMARY:-/dev/stdout}"

finish() {
  echo "passed=$1" >> "$output"
  echo "$2" >> "$summary"
  echo "$2"
  exit 0
}

if ! runs="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs?head_sha=${head_sha}&event=pull_request&status=completed&per_page=50")"; then
  finish false "读不到这个提交以前的运行，照常完整运行正式 CI。"
fi

for run_id in $(jq -r --arg self "${GITHUB_RUN_ID:-0}" \
  '.workflow_runs[] | select(.name == "CI" and .conclusion == "success" and (.id | tostring) != $self) | .id' <<<"$runs"); do
  jobs="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/${run_id}/jobs?per_page=100")" || continue
  # 完整运行：除了「沿用试跑结果」（只在转为正式时运行）和「Mac 没通过时让正式 CI 失败」（平时跳过）以外，
  # 每个任务都 success（没有跳过、失败、取消的任务，也没有失败的步骤），有「构建与测试」任务和「Mac 测试」任务
  # （Mac 没跑时「Mac 测试」是失败的，不会被沿用），并且「结果汇总」记下的 main 提交和现在一样（main 变了就要重新测）
  verdict="$(jq -r --arg base "$base_sha" '
    [.jobs[] | select(.name | startswith("构建与测试 / "))] as $build
    | [.jobs[] | select(.name == "Mac 测试" and .conclusion == "success")] as $mac
    | ([.jobs[] | select(.conclusion != "success" and .name != "沿用试跑结果"
        and (.name != "Mac 没通过时让正式 CI 失败" or .conclusion != "skipped"))] | length) as $notok
    | ([.jobs[].steps[]? | select(.conclusion == "failure")] | length) as $failedSteps
    | ([.jobs[].steps[]? | select(.name | contains("(base " + $base + ")"))] | length) as $sameBase
    | if ($build | length) > 0 and ($mac | length) > 0 and $notok == 0 and $failedSteps == 0 and $sameBase > 0 then "yes" else "no" end
  ' <<<"$jobs")"
  if [ "$verdict" = "yes" ]; then
    url="https://github.com/${GITHUB_REPOSITORY}/actions/runs/${run_id}"
    finish true "### 沿用试跑结果

同一个提交（${head_sha:0:7}）、同一个 main（${base_sha:0:7}）已经完整跑过并全部通过：[运行 ${run_id}](${url})。正式 CI 不再重跑全部测试。"
  fi
done

finish false "### 没有可沿用的试跑

这个提交在当前 main 上还没有全部通过的完整运行，正式 CI 照常全部重跑。"
