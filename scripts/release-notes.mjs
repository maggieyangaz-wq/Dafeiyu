#!/usr/bin/env node
// 生成 GitHub Release 说明（内容见 scripts/lib/release-notes.mjs）。
// 用法：node scripts/release-notes.mjs [版本号] [--missing=windows,mac,android]
//   --missing  还没发布的平台，下载表里写「还没有」
import { PLATFORMS, releaseNotes } from './lib/release-notes.mjs'
import { readVersion } from './lib/version.mjs'

const args = process.argv.slice(2)
const version = args.find((arg) => !arg.startsWith('--'))?.replace(/^v/, '') || readVersion()
const missing = (args.find((arg) => arg.startsWith('--missing='))?.slice('--missing='.length) ?? '')
  .split(',')
  .filter(Boolean)
const unknown = missing.filter((key) => !(key in PLATFORMS))
if (unknown.length) {
  console.error(
    `--missing 只能是 ${Object.keys(PLATFORMS).join('、')}，实际为 ${unknown.join('、')}`
  )
  process.exit(1)
}
console.log(releaseNotes(version, { missing }))
