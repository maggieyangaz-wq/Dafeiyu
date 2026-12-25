#!/usr/bin/env bash
# 发版时一个平台的最后一步：测试都通过了，把它的文件上传到这个版本的 Release 并发布，不等别的平台。
# 用法：scripts/ci/publish-files.sh <版本号> <文件...>（环境变量 GH_TOKEN，需要 contents: write）
set -euo pipefail
version="${1:?用法：publish-files.sh <版本号> <文件...>}"
shift
ci="$(dirname "$0")"
# 先确认这个 Release 是给现在这个提交准备的，不把两个提交的安装包混进同一个版本
node "$ci/sync-release.mjs" "$version" --check
"$ci/retry.sh" 3 gh release upload "v$version" "$@" --repo "$GITHUB_REPOSITORY" --clobber
node "$ci/sync-release.mjs" "$version" --uploaded "$@"
