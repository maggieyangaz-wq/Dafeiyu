#!/usr/bin/env bash
# 下载上一正式版的安装包，用来测试从上一版升级。各平台各自发布，最新的 Release 不一定有这个平台的安装包，
# 所以找「有这个平台安装包的」最新一版。没有或下载失败时只提醒，升级测试会跳过这一项。
# 用法：scripts/ci/download-previous.sh <文件名结尾，例如 -Android.apk> <存到哪个文件夹>
# 环境变量 RELEASING：发版时填正在发布的版本号，不拿它自己当上一版
set -uo pipefail
suffix="${1:?用法：download-previous.sh <文件名结尾> <文件夹>}"
dir="${2:?用法：download-previous.sh <文件名结尾> <文件夹>}"
mkdir -p "$dir"
tag="$(gh api "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq "
  [ .[]
    | select((.draft or .prerelease) | not)
    | select(.tag_name | test(\"^v[0-9]+[.][0-9]+[.][0-9]+\$\"))
    | select(.tag_name != \"v${RELEASING:-}\")
    | select(any(.assets[]; .state == \"uploaded\" and (.name | endswith(\"$suffix\"))))
    | .tag_name ]
  | max_by(ltrimstr(\"v\") | split(\".\") | map(tonumber)) // \"\"")"
if [ -z "$tag" ]; then
  echo "::warning::没有找到带 *$suffix 的上一正式版"
  exit 0
fi
echo "上一正式版：$tag"
"$(dirname "$0")/retry.sh" 3 gh release download "$tag" --repo "$GITHUB_REPOSITORY" \
  --pattern "*$suffix" --dir "$dir" --clobber \
  || echo "::warning::未能下载上一正式版 $tag 的 *$suffix"
exit 0
