/** 与 scripts/lib/version.mjs 相同的版本号规则 */
const PATTERN = /^(\d{1,4})\.(\d{1,3})\.(\d{1,3})$/

export const toVersionCode = (version: string): number | null => {
  const match = PATTERN.exec(version.trim())
  if (!match) {
    return null
  }
  const [major, minor, patch] = match.slice(1).map(Number)
  return major * 1_000_000 + minor * 1_000 + patch
}
