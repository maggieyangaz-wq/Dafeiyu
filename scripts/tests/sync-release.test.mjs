// 各平台各自发布（scripts/ci/sync-release.mjs）：用内存里的假 Release，不访问 GitHub
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createReleaseApi, mismatch, plan, syncRelease } from '../ci/sync-release.mjs'
import { PLATFORMS, SHARED_FILES, releaseNotes } from '../lib/release-notes.mjs'
import { artifactNames } from '../lib/version.mjs'

const VERSION = '1.13.0'
const names = artifactNames(VERSION)
const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const fail = (status) => Object.assign(new Error(`HTTP ${status}`), { status })

/** 假的 GitHub：每个接口都要「等一会儿」，几个平台同时跑时先后顺序由 random 打乱 */
const fakeGitHub = ({ releases = [], random = () => 0 } = {}) => {
  let ids = 100
  const state = [
    ...releases,
    {
      id: 1,
      tag_name: `v${VERSION}`,
      draft: true,
      target_commitish: 'commit-a',
      body: '',
      assets: [],
    },
  ]
  const writes = []
  const pause = async () => {
    for (let i = Math.floor(random() * 6); i > 0; i--) {
      await new Promise((done) => setImmediate(done))
    }
  }
  const find = (id) => state.find((item) => item.id === id) ?? assert.fail('没有这个 Release')
  const add = (release, name, data) => {
    if (release.assets.some((asset) => asset.name === name)) {
      throw fail(422)
    }
    release.assets.push({
      id: ids++,
      name,
      state: 'uploaded',
      digest: `sha256:${sha256(data)}`,
      data,
    })
  }
  const release = state.at(-1)
  return {
    release,
    writes,
    pause,
    /** 相当于 gh release upload */
    put: (...keys) => keys.forEach((key) => add(release, names[key], `内容 ${key}`)),
    sums: () => release.assets.find((asset) => asset.name === names.checksums)?.data,
    github: {
      commit: async () => 'commit-a',
      releases: async () => {
        await pause()
        const seen = structuredClone(state)
        await pause()
        return seen
      },
      updateRelease: async (id, values) => {
        await pause()
        writes.push(values)
        const target = find(id)
        // 和真的一样：改草稿时不带标签，标签就丢了
        const lost = target.draft && !values.tag_name ? { tag_name: `untagged-${id}` } : {}
        Object.assign(target, lost, values)
      },
      deleteAsset: async (id) => {
        await pause()
        const index = release.assets.findIndex((asset) => asset.id === id)
        if (index === -1) {
          throw fail(404)
        }
        release.assets.splice(index, 1)
      },
      uploadAsset: async ({ id }, name, data) => {
        await pause()
        add(find(id), name, data)
      },
    },
  }
}
const sync = (fake, options) =>
  syncRelease({
    github: fake.github,
    version: VERSION,
    log: () => {},
    sleep: fake.pause,
    ...options,
  })
const line = (key) => `${sha256(`内容 ${key}`)}  ${names[key]}\n`
const sums = (...platforms) =>
  [...platforms.flatMap((key) => PLATFORMS[key].files), ...SHARED_FILES].map(line).join('')

test('谁先通过谁先发布，后面通过的自己加进去，别的平台的文件不动', async () => {
  const fake = fakeGitHub()
  // Mac 先跑完：共用的测试还没通过，先不发布
  fake.put(...PLATFORMS.mac.files)
  assert.equal((await sync(fake)).state, 'not-shared')
  assert.equal(fake.release.draft, true)
  assert.deepEqual(fake.writes, [])

  fake.put(...SHARED_FILES)
  assert.deepEqual(await sync(fake).then(({ state, ready }) => [state, ready]), [
    'published',
    ['mac'],
  ])
  assert.equal(fake.release.draft, false)
  assert.equal(fake.release.make_latest, 'true')
  assert.equal(fake.release.target_commitish, 'commit-a')
  assert.equal(fake.sums(), sums('mac'))
  assert.match(fake.release.body, /\| Windows \| 还没有 \|/)
  assert.match(fake.release.body, /\| 安卓 \| 还没有 \|/)

  // Windows 只上传了一半不算
  fake.put('windowsSetup')
  assert.deepEqual((await sync(fake)).ready, ['mac'])
  assert.equal(fake.sums(), sums('mac'))

  const before = fake.release.assets.filter((asset) => asset.name !== names.checksums)
  fake.put('windowsUpdate', 'android')
  const { state, missing } = await sync(fake)
  assert.equal(state, 'published')
  assert.deepEqual(missing, [])
  assert.equal(fake.sums(), sums('windows', 'mac', 'android'))
  assert.equal(fake.release.body, releaseNotes(VERSION))
  before.forEach((asset) => assert.ok(fake.release.assets.includes(asset), asset.name))

  // 都对得上时什么都不改
  const count = fake.writes.length
  const same = structuredClone(fake.release)
  await sync(fake)
  assert.equal(fake.writes.length, count)
  assert.deepEqual(fake.release, same)
})

test('一个平台都没有时不发布；发版被取消时只核对、不发布', async () => {
  const fake = fakeGitHub()
  fake.put(...SHARED_FILES, 'windowsSetup')
  assert.equal((await sync(fake)).state, 'no-platform')
  fake.put('android')
  assert.equal((await sync(fake, { publish: false })).state, 'ready')
  assert.equal(fake.release.draft, true)
  assert.equal(fake.release.tag_name, `v${VERSION}`)
  const gone = await sync(fake, { version: '9.9.9' })
  assert.equal(gone.state, 'gone')
})

test('重新打包以后文件变了：校验文件跟着变；上传到一半的文件不算', async () => {
  const fake = fakeGitHub()
  fake.put(...SHARED_FILES, 'android')
  await sync(fake)
  const apk = fake.release.assets.find((asset) => asset.name === names.android)
  apk.digest = `sha256:${'0'.repeat(64)}`
  await sync(fake)
  assert.ok(fake.sums().includes(`${'0'.repeat(64)}  ${names.android}\n`))
  apk.state = 'starter'
  apk.digest = null
  assert.deepEqual(plan(VERSION, fake.release.assets).ready, [])
})

test('刚上传的文件接口里还看不到时，等看到了再同步', async () => {
  const fake = fakeGitHub()
  fake.put(...SHARED_FILES, 'android')
  let waits = 0
  const { ready } = await sync(fake, {
    uploaded: PLATFORMS.windows.files.map((key) => names[key]),
    sleep: async () => {
      if (++waits === 3) {
        fake.put(...PLATFORMS.windows.files)
      }
    },
  })
  assert.deepEqual(ready, ['windows', 'android'])
  assert.equal(fake.sums(), sums('windows', 'android'))
  await assert.rejects(sync(fake, { uploaded: ['没有上传.zip'] }), /还是对不上/)
})

test('接口一时看不到这个 Release 时多看几次', async () => {
  const fake = fakeGitHub()
  fake.put(...SHARED_FILES, 'android')
  const { releases } = fake.github
  let misses = 2
  fake.github.releases = async () => (misses-- > 0 ? [] : releases())
  assert.equal((await sync(fake)).state, 'published')
})

test('补发以前的版本时不抢「最新版」', async () => {
  const other = { id: 2, tag_name: 'v1.13.1', draft: false, assets: [] }
  const fake = fakeGitHub({ releases: [other] })
  fake.put(...SHARED_FILES, 'android')
  await sync(fake)
  assert.equal(fake.release.draft, false)
  assert.equal(fake.release.make_latest, 'false')
})

test('三个平台同时跑完：不管谁先谁后，最后都齐全', async () => {
  for (let seed = 1; seed <= 300; seed++) {
    let value = seed
    const random = () => {
      value = (value * 48_271) % 2_147_483_647
      return value / 2_147_483_647
    }
    const fake = fakeGitHub({ random })
    const job = async (...keys) => {
      for (const key of keys) {
        await fake.pause()
        fake.put(key)
      }
      return sync(fake, { tries: 60 })
    }
    await Promise.all([
      job(...SHARED_FILES),
      ...Object.values(PLATFORMS).map(({ files }) => job(...files)),
    ])
    assert.equal(fake.release.draft, false, `seed ${seed}`)
    assert.equal(fake.sums(), sums('windows', 'mac', 'android'), `seed ${seed}`)
    assert.equal(fake.release.body, releaseNotes(VERSION), `seed ${seed}`)
  }
})

test('不把两个提交的安装包混进同一个版本', async () => {
  const fake = fakeGitHub()
  const check = (commit, version = VERSION) =>
    mismatch({ github: fake.github, version, commit, sleep: fake.pause })
  assert.equal(await check('commit-a'), '')
  assert.match(await check('commit-b'), /属于提交 commit-a/)
  assert.match(await check('commit-a', '9.9.9'), /草稿已经删除/)
  // 发布以后看标签在哪个提交上
  fake.release.draft = false
  fake.release.target_commitish = 'main'
  assert.equal(await check('commit-a'), '')
})

test('GitHub 接口：出错重试，撞上别的任务（404、422）马上交给上一层', async () => {
  const requests = []
  const answers = [
    [502, 'bad gateway'],
    [200, '[]'],
    [201, '{"id": 5}'],
    [422, '{"message":"already_exists"}'],
  ]
  const github = createReleaseApi({
    repo: 'o/r',
    token: 't',
    apiBase: 'https://api.test',
    sleep: async () => {},
    fetch: async (url, init) => {
      requests.push([init.method, url, init.body])
      const [status, body] = answers.shift()
      return new Response(body, { status })
    },
  })
  assert.deepEqual(await github.releases(), [])
  assert.equal(requests.length, 2)
  const upload_url = 'https://uploads.test/repos/o/r/releases/1/assets{?name,label}'
  await github.uploadAsset({ upload_url }, 'SHA256SUMS.txt', 'abc')
  assert.deepEqual(requests[2], [
    'POST',
    'https://uploads.test/repos/o/r/releases/1/assets?name=SHA256SUMS.txt',
    'abc',
  ])
  await assert.rejects(github.deleteAsset(3), { status: 422 })
  assert.equal(requests.length, 4)
})
