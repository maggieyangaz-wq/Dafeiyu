#!/usr/bin/env bash
# 发版后补上 Mac 安装包：Mac 任务已经把两个文件上传到 Release，这里核对后写进 SHA256SUMS.txt 和发布说明。
# 其他平台的文件和校验值原样保留，不重新构建、不重新发布。可以重复运行。
# 用法：scripts/ci/attach-mac.sh <版本号>
set -euo pipefail
version="${1:?用法：attach-mac.sh <版本号>}"
files=("Dafeiyu-${version}-macOS-arm64.dmg" "Dafeiyu-${version}-macOS-arm64-Update.zip")
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT

scripts/ci/retry.sh 3 gh release download "v$version" --repo "$GITHUB_REPOSITORY" --dir "$dir" --clobber \
  --pattern "${files[0]}" --pattern "${files[1]}" --pattern SHA256SUMS.txt
for file in "${files[@]}" SHA256SUMS.txt; do
  [ -s "$dir/$file" ] || { echo "::error::v$version 的 Release 里没有 $file"; exit 1; }
done

(
  cd "$dir"
  # 去掉以前的 Mac 记录（重复运行时），其他平台的记录一行不动
  awk -v a="${files[0]}" -v b="${files[1]}" '$2 != a && $2 != b' SHA256SUMS.txt > merged.txt
  sha256sum "${files[@]}" >> merged.txt
  mv merged.txt SHA256SUMS.txt
  cat SHA256SUMS.txt
)
scripts/ci/retry.sh 3 gh release upload "v$version" "$dir/SHA256SUMS.txt" --repo "$GITHUB_REPOSITORY" --clobber
scripts/ci/retry.sh 3 scripts/ci/release-notes.sh "$version" ready
echo "已把 Mac 安装包补进 v$version"
