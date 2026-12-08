#!/usr/bin/env bash
# 校验 APK 签名证书与仓库登记的正式证书（android/release-cert.sha256）一致。
# 签名证书一旦变化，用户将无法覆盖升级，因此发版前必须校验。
# 用法：scripts/android/verify-signature.sh <apk>
set -euo pipefail
apk="$1"
root="$(cd "$(dirname "$0")/../.." && pwd)"
build_tools="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
expected="$(tr -d ':[:space:]' < "$root/android/release-cert.sha256" | tr 'A-F' 'a-f')"
output="$("$build_tools/apksigner" verify --print-certs "$apk" 2>/dev/null)"
echo "$output" | grep -E "certificate (DN|SHA-256 digest):" | sort -u
# 不同版本 apksigner 的前缀不同（"Signer #1 certificate" / "V2 Signer: certificate"）
digests="$(echo "$output" | sed -n 's/^.*certificate SHA-256 digest: //p' | tr -d '[:blank:]' | sort -u)"
if [ "$(echo "$digests" | grep -c .)" -ne 1 ]; then
  echo "::error::APK 应只有一个签名证书，实际：$digests"
  exit 1
fi
actual="$digests"
if [ "$actual" != "$expected" ]; then
  echo "::error::APK 签名证书 SHA-256 为 ${actual:-未知}，与登记的正式证书 $expected 不一致"
  exit 1
fi
echo "✓ 签名证书与正式证书一致"
