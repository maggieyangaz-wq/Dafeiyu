import { PAIR_CODE_ALPHABET } from './protocol.js'

const encoder = new TextEncoder()

const toHex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

/** 128 位随机编号（32 个十六进制字符） */
export const randomId = () => toHex(crypto.getRandomValues(new Uint8Array(16)))

/** 256 位随机密钥（43 个 base64url 字符） */
export const randomSecret = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)))

/** 手动输入的 8 位配对码（40 位随机） */
export const randomPairCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return [...bytes].map((byte) => PAIR_CODE_ALPHABET[byte & 31]).join('')
}

export const sha256 = async (text: string) =>
  toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))))

/** 比较两个哈希值，耗时与内容无关 */
export const sameHash = (a: string, b: string) => {
  const left = encoder.encode(a)
  const right = encoder.encode(b)
  if (left.byteLength !== right.byteLength) {
    return false
  }
  return crypto.subtle.timingSafeEqual(left, right)
}

/** 比较两个口令：先各自取哈希，长度不同也不会提前返回 */
export const sameSecret = async (a: string, b: string) => sameHash(await sha256(a), await sha256(b))
