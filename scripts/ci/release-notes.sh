#!/usr/bin/env bash
# 按 Mac 安装包的情况重写一个版本的发布说明。
# 用法：scripts/ci/release-notes.sh <版本号> <ready|pending|missing>（含义见 scripts/release-notes.mjs）
set -euo pipefail
version="${1:?用法：release-notes.sh <版本号> <ready|pending|missing>}"
mac="${2:?用法：release-notes.sh <版本号> <ready|pending|missing>}"
notes="$(mktemp)"
trap 'rm -f "$notes"' EXIT
node scripts/release-notes.mjs "$version" --mac="$mac" > "$notes"
gh release edit "v$version" --repo "$GITHUB_REPOSITORY" --notes-file "$notes"
