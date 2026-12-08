#!/usr/bin/env node
// 用法：
//   node scripts/version.mjs show                 显示当前版本、标签、versionCode
//   node scripts/version.mjs get [field]          输出单个字段（version|tag|code|windows）
//   node scripts/version.mjs bump patch|minor|major|X.Y.Z   升级版本并同步到各端
//   node scripts/version.mjs check                校验各端版本是否一致
//   node scripts/version.mjs github-output        以 key=value 形式输出，供 GitHub Actions 使用
//   node scripts/version.mjs next [patch|minor|major]  输出下一个版本号（不修改文件，CI 生成升级测试包用）
//   node scripts/version.mjs is-newer <版本或标签>    当前版本更高时输出 true，否则输出 false
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  ROOT,
  PACKAGE_JSON,
  artifactNames,
  bumpVersion,
  compareVersions,
  readVersion,
  tagName,
  versionCode,
} from './lib/version.mjs'

const DESKTOP_PACKAGE = join(ROOT, 'desktop', 'package.json')
const DESKTOP_LOCK = join(ROOT, 'desktop', 'package-lock.json')

const info = (version) => ({
  version,
  tag: tagName(version),
  code: versionCode(version),
  windows: `${version}.0`,
  ...artifactNames(version),
})

const writeJsonVersion = (file, version) => {
  if (!existsSync(file)) {
    return
  }
  const json = JSON.parse(readFileSync(file, 'utf8'))
  json.version = version
  // package-lock.json 中根包的版本也要同步
  if (json.packages?.['']) {
    json.packages[''].version = version
  }
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`)
}

const [command = 'show', arg] = process.argv.slice(2)
const version = readVersion()

switch (command) {
  case 'show':
    console.log(JSON.stringify(info(version), null, 2))
    break
  case 'get': {
    const value = info(version)[arg ?? 'version']
    if (value === undefined) {
      console.error(`未知字段：${arg}`)
      process.exit(1)
    }
    console.log(value)
    break
  }
  case 'github-output':
    for (const [key, value] of Object.entries(info(version))) {
      console.log(`${key}=${value}`)
    }
    break
  case 'bump': {
    if (!arg) {
      console.error('请指定 patch、minor、major 或具体版本号')
      process.exit(1)
    }
    const next = bumpVersion(version, arg)
    writeJsonVersion(PACKAGE_JSON, next)
    writeJsonVersion(DESKTOP_PACKAGE, next)
    writeJsonVersion(DESKTOP_LOCK, next)
    console.log(`${version} -> ${next}（${tagName(next)}，versionCode ${versionCode(next)}）`)
    break
  }
  case 'next':
    console.log(bumpVersion(version, arg ?? 'patch'))
    break
  case 'is-newer': {
    const other = String(arg ?? '').replace(/^v/, '')
    console.log(other ? String(compareVersions(version, other) > 0) : 'true')
    break
  }
  case 'check': {
    const desktop = existsSync(DESKTOP_PACKAGE)
      ? JSON.parse(readFileSync(DESKTOP_PACKAGE, 'utf8')).version
      : version
    if (desktop !== version) {
      console.error(`desktop/package.json 版本 ${desktop} 与根目录 ${version} 不一致，请运行 node scripts/version.mjs bump ${version} 或手动同步`)
      process.exit(1)
    }
    console.log(`版本一致：${version}`)
    break
  }
  default:
    console.error(`未知命令：${command}`)
    process.exit(1)
}
