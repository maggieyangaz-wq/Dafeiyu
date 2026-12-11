import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  artifactNames,
  bumpVersion,
  compareVersions,
  parseVersion,
  readVersion,
  tagName,
  versionCode,
} from '../lib/version.mjs'

test('parseVersion 接受合法版本号', () => {
  assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3 })
  assert.deepEqual(parseVersion('2099.999.999'), { major: 2099, minor: 999, patch: 999 })
})

test('parseVersion 拒绝不合规版本号', () => {
  for (const bad of ['1.2', 'v1.2.3', '1.2.3-beta', '01.2.3', '1.1000.0', '2100.0.0', '']) {
    assert.throws(() => parseVersion(bad), bad)
  }
})

test('versionCode 单调递增并且不超过安卓上限', () => {
  assert.equal(versionCode('1.0.0'), 1_000_000)
  assert.equal(versionCode('1.2.3'), 1_002_003)
  assert.ok(versionCode('1.0.999') < versionCode('1.1.0'))
  assert.ok(versionCode('1.999.999') < versionCode('2.0.0'))
  assert.ok(versionCode('2099.999.999') <= 2_100_000_000)
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0)
})

test('bumpVersion', () => {
  assert.equal(bumpVersion('1.2.3', 'patch'), '1.2.4')
  assert.equal(bumpVersion('1.2.3', 'minor'), '1.3.0')
  assert.equal(bumpVersion('1.2.3', 'major'), '2.0.0')
  assert.equal(bumpVersion('1.2.3', '1.5.0'), '1.5.0')
  assert.throws(() => bumpVersion('1.2.3', '1.2.3'))
  assert.throws(() => bumpVersion('1.2.3', '1.0.0'))
})

test('readVersion 可被 DFY_VERSION 覆盖', () => {
  const saved = process.env.DFY_VERSION
  try {
    process.env.DFY_VERSION = '3.4.5'
    assert.equal(readVersion(), '3.4.5')
    process.env.DFY_VERSION = 'bad'
    assert.throws(() => readVersion())
  } finally {
    if (saved === undefined) {
      delete process.env.DFY_VERSION
    } else {
      process.env.DFY_VERSION = saved
    }
  }
})

test('标签与产物命名', () => {
  assert.equal(tagName('1.0.0'), 'v1.0.0')
  assert.deepEqual(artifactNames('1.0.0'), {
    windowsSetup: 'Dafeiyu-1.0.0-Windows-x64-Setup.exe',
    windowsUpdate: 'Dafeiyu-1.0.0-Windows-x64-Update.zip',
    macDmg: 'Dafeiyu-1.0.0-macOS-arm64.dmg',
    macUpdate: 'Dafeiyu-1.0.0-macOS-arm64-Update.zip',
    macApp: 'Dafeiyu-1.0.0-macOS-arm64-App.zip',
    android: 'Dafeiyu-1.0.0-Android.apk',
    web: 'Dafeiyu-1.0.0-Web.zip',
    desktopWebUpdate: 'Dafeiyu-1.0.0-Desktop-Web-Update.zip',
    desktopWebManifest: 'Dafeiyu-1.0.0-Desktop-Web-Update.json',
    desktopWeb: 'Dafeiyu-1.0.0-Desktop-Web.zip',
    source: 'Dafeiyu-1.0.0-Source.zip',
    checksums: 'SHA256SUMS.txt',
  })
})
