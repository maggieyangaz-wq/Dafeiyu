// 更新包签名校验（Ed25519）：包里的 manifest.sig 必须是发布密钥对 manifest.json 的签名。
// 签名格式见 scripts/lib/update-signing.mjs（发版时签名）；公钥在构建时写入应用。
import { createPublicKey, verify } from 'node:crypto'

export const SIGNATURE_ENTRY = 'manifest.sig'
const SIGNED_PREFIX = 'dafeiyu-update-manifest-v1\n'
// Ed25519 公钥（SPKI DER）的固定前缀，后面接 32 字节公钥
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

/**
 * 返回 null 表示签名正确，否则返回原因（写进拒绝的 detail）。
 * publicKey 为 32 字节原始公钥的 base64；为空（没有签名密钥的开发构建）时一律拒绝。
 */
export const checkManifestSignature = (
  manifestBytes: Buffer,
  signature: string | null,
  publicKey: string | null | undefined
): string | null => {
  if (!publicKey) {
    return 'this build has no update signing key'
  }
  if (!signature) {
    return 'manifest.sig missing'
  }
  try {
    const raw = Buffer.from(publicKey, 'base64')
    const sig = Buffer.from(signature.trim(), 'base64')
    if (raw.length !== 32 || sig.length !== 64) {
      return 'malformed key or signature'
    }
    const key = createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, raw]),
      format: 'der',
      type: 'spki',
    })
    const message = Buffer.concat([Buffer.from(SIGNED_PREFIX, 'utf8'), manifestBytes])
    return verify(null, message, key, sig) ? null : 'signature does not match'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
