// 更新包签名（Ed25519）：发版时用仓库密钥 DFY_UPDATE_SIGNING_KEY 给每个更新包的 manifest.json 签名，
// 签名放在包里的 manifest.sig；应用里内置对应的公钥（构建时由同一个密钥算出），
// “检查更新”下载的包和手动上传的包都要签名对得上才装，被改过或不是我们发布的包会被拒绝。
//
// DFY_UPDATE_SIGNING_KEY 是一段 32 位以上的随机密码（只存在仓库的 Actions 密钥里），
// 私钥由它的 SHA-256 推出，所以不用另外生成和保管密钥文件。
// 同一段密码永远推出同一对钥匙：换了密码，已安装的旧版就不认新签名的包，只能重新下载安装。
// 桌面端的校验在 desktop/src/updateSignature.ts，两边的格式必须一致。
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SIGNING_ENV = 'DFY_UPDATE_SIGNING_KEY'
export const SIGNATURE_ENTRY = 'manifest.sig'
/** 签名的内容 = 这一行 + manifest.json 的原始字节（防止拿别处的签名来用） */
export const SIGNED_PREFIX = 'dafeiyu-update-manifest-v1\n'
const MIN_SECRET_LENGTH = 32
// Ed25519 私钥（PKCS#8 DER）的固定前缀，后面接 32 字节种子
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

/** 由密码推出签名私钥和公钥（公钥为 32 字节原始公钥的 base64） */
export const keyFromSecret = (secret) => {
  const value = String(secret ?? '').trim()
  if (value.length < MIN_SECRET_LENGTH) {
    throw new Error(`${SIGNING_ENV} 至少要 ${MIN_SECRET_LENGTH} 个字符（现在 ${value.length} 个）`)
  }
  const seed = createHash('sha256').update(value, 'utf8').digest()
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  })
  const publicKey = createPublicKey(privateKey)
    .export({ format: 'der', type: 'spki' })
    .subarray(-32)
    .toString('base64')
  return { privateKey, publicKey }
}

/** 读环境变量里的签名密码；required 时缺少就报错退出（发版和打更新包必须签名） */
export const signingKey = ({ required }) => {
  const secret = process.env[SIGNING_ENV]
  if (!secret) {
    if (required) {
      console.error(
        `缺少 ${SIGNING_ENV}：更新包必须签名。发版时请在仓库 Settings → Secrets and variables → Actions 里添加这个密钥（32 位以上的随机密码）`
      )
      process.exit(1)
    }
    return null
  }
  try {
    return keyFromSecret(secret)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}

/** 给 manifest.json 的原始字节签名，返回 base64 签名（写进 manifest.sig） */
export const signManifest = (manifestBytes, privateKey) =>
  sign(
    null,
    Buffer.concat([Buffer.from(SIGNED_PREFIX, 'utf8'), manifestBytes]),
    privateKey
  ).toString('base64')

// node scripts/lib/update-signing.mjs：显示当前密码对应的公钥（检查用）
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const key = signingKey({ required: true })
  console.log(key.publicKey)
}
