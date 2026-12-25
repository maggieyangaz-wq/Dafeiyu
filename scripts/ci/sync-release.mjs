#!/usr/bin/env node
// 让一个版本的 Release 和已经上传的文件保持一致。每个平台通过测试、上传完自己的文件后各跑一次，互不等待：
//   - 文件齐全的平台写进 SHA256SUMS.txt；还没有的平台在发布说明里写「还没有」
//   - 共用的测试通过（web 任务上传了网页包、小更新包、源码）并且至少有一个平台的文件齐全时，把草稿正式发布
//   - 以后哪个平台补上了，再跑一次就加进去，别的平台的文件不动
// 几个平台同时跑也没关系：每次都按 Release 里现有的文件重新算，写完再读一遍，对得上才结束。
//
// 用法（只在 GitHub Actions 里用，需要 contents: write 和环境变量 GH_TOKEN）：
//   node scripts/ci/sync-release.mjs <版本号> --uploaded <文件...>   刚上传完这些文件：等接口里看得到它们，再同步
//                                                       （各平台的最后一步，见 publish-files.sh）
//   node scripts/ci/sync-release.mjs <版本号> --check    上传之前：确认这个 Release 属于现在这个提交，不是就失败
//   node scripts/ci/sync-release.mjs <版本号> --finish   发版最后：再同步一次，列出还没有的平台；共用的测试没通过时
//                                                       删除草稿；一个平台都没发出来时失败（草稿留给还在排队的 Mac）
//   node scripts/ci/sync-release.mjs <版本号> --cancel   发版被取消：还没发布就删除草稿，已经发布的不动
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLATFORMS, SHARED_FILES, releaseNotes } from '../lib/release-notes.mjs'
import { artifactNames, compareVersions, tagName } from '../lib/version.mjs'

const sleepFor = (ms) => new Promise((done) => setTimeout(done, ms))
const sameText = (a, b) => {
  const normal = (text) => (text ?? '').replaceAll('\r\n', '\n').trimEnd()
  return normal(a) === normal(b)
}

/** 按 Release 里现有的文件，算出它应该是什么样 */
export const plan = (version, assets) => {
  const names = artifactNames(version)
  // 上传到一半的文件（state 不是 uploaded，或者还没有 digest）不算
  const digests = new Map(
    assets
      .filter((asset) => asset.state === 'uploaded' && asset.digest?.startsWith('sha256:'))
      .map((asset) => [asset.name, asset.digest.slice('sha256:'.length)])
  )
  const complete = (keys) => keys.every((key) => digests.has(names[key]))
  const ready = Object.keys(PLATFORMS).filter((key) => complete(PLATFORMS[key].files))
  const missing = Object.keys(PLATFORMS).filter((key) => !ready.includes(key))
  const listed = [...ready.flatMap((key) => PLATFORMS[key].files), ...SHARED_FILES]
  return {
    digests,
    shared: complete(SHARED_FILES),
    ready,
    missing,
    sums: listed
      .filter((key) => digests.has(names[key]))
      .map((key) => `${digests.get(names[key])}  ${names[key]}\n`)
      .join(''),
    sumsDigest: digests.get(names.checksums),
    notes: releaseNotes(version, { missing }),
  }
}

/** 找这个版本的 Release。别的任务正好在改它时，接口可能一时看不到，所以多看几次才算没有 */
const findRelease = async (github, version, sleep) => {
  for (let attempt = 1; ; attempt++) {
    const releases = await github.releases()
    const release = releases.find((item) => item.tag_name === tagName(version))
    if (release || attempt >= 4) {
      return { releases, release }
    }
    await sleep(5000)
  }
}

/**
 * 同步一次，返回 { state, ready, missing }：
 *   published   已发布（ready 里的平台）
 *   no-platform 共用的测试通过了，但还没有一个平台的文件齐全，仍是草稿
 *   not-shared  共用的测试还没通过，仍是草稿
 *   gone        没有这个版本的 Release
 * uploaded：刚上传的文件名。接口里可能要过几秒才看得到，看到了才算
 */
export const syncRelease = async ({
  github,
  version,
  log = console.log,
  sleep = sleepFor,
  tries = 20,
  publish = true,
  uploaded = [],
}) => {
  const names = artifactNames(version)
  for (let attempt = 1; attempt <= tries; attempt++) {
    const { releases, release } = await findRelease(github, version, sleep)
    if (!release) {
      return { state: 'gone', ready: [], missing: Object.keys(PLATFORMS) }
    }
    const { digests, shared, ready, missing, sums, sumsDigest, notes } = plan(
      version,
      release.assets
    )
    const unseen = uploaded.filter((name) => !digests.has(name))
    if (unseen.length) {
      log(`等 GitHub 处理刚上传的文件：${unseen.join('、')}`)
      await sleep(5000)
      continue
    }
    if (release.draft && (!shared || !ready.length)) {
      return { state: shared ? 'no-platform' : 'not-shared', ready, missing, release }
    }
    try {
      if (sumsDigest !== createHash('sha256').update(sums).digest('hex')) {
        log(`更新 ${names.checksums}：${ready.map((key) => PLATFORMS[key].label).join('、')}`)
        const old = release.assets.find((asset) => asset.name === names.checksums)
        if (old) {
          await github.deleteAsset(old.id)
        }
        await github.uploadAsset(release, names.checksums, sums)
      } else if ((release.draft && publish) || !sameText(release.body, notes)) {
        const values = {
          // 改草稿时一定要带上标签：不带的话 GitHub 会把它改成 untagged-…，以后就找不到这个版本了
          tag_name: tagName(version),
          target_commitish: release.target_commitish,
          body: notes,
        }
        if (release.draft && publish) {
          // 补发很久以前的版本时不能抢走「最新版」
          const newer = releases.some(
            (item) =>
              !item.draft &&
              /^v\d+\.\d+\.\d+$/.test(item.tag_name) &&
              compareVersions(item.tag_name.slice(1), version) > 0
          )
          values.draft = false
          values.make_latest = newer ? 'false' : 'true'
        }
        log(values.draft === false ? `正式发布 ${tagName(version)}` : '更新发布说明')
        await github.updateRelease(release.id, values)
      } else {
        // 刚读到的内容全部对得上，才算完成
        return { state: release.draft ? 'ready' : 'published', ready, missing, release }
      }
    } catch (error) {
      // 另一个平台正好同时在改：重新读一遍再来
      if (![404, 409, 422].includes(error.status)) {
        throw error
      }
      log(`和别的任务撞上了，重新来（${error.message.slice(0, 200)}）`)
    }
    await sleep(1000 + Math.random() * 4000)
  }
  throw new Error(`试了 ${tries} 次，Release 的内容还是对不上`)
}

/** 这个 Release 是不是给这个提交准备的；不是就说明原因 */
export const mismatch = async ({ github, version, commit, sleep = sleepFor }) => {
  const { release } = await findRelease(github, version, sleep)
  if (!release) {
    return `没有 v${version} 的 Release（草稿已经删除）。要重新发版，请重跑整个 Release 运行，不要只重跑一个任务`
  }
  // 草稿还没有标签，看它准备打在哪个提交上
  const expected = release.draft
    ? release.target_commitish
    : await github.commit(`refs/tags/${tagName(version)}`)
  return expected === commit
    ? ''
    : `v${version} 的 Release 属于提交 ${expected}，不是现在这个 ${commit}，不能把两个提交的安装包混在一起`
}

export const createReleaseApi = ({ repo, token, apiBase, fetch, sleep = sleepFor, tries = 5 }) => {
  const request = async (method, url, body, type = 'application/json') => {
    for (let attempt = 1; ; attempt++) {
      let failure
      try {
        const response = await fetch(url, {
          method,
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            ...(body === undefined ? {} : { 'Content-Type': type }),
          },
          body,
        })
        const text = await response.text()
        if (response.ok) {
          return text ? JSON.parse(text) : {}
        }
        failure = Object.assign(new Error(`${method} ${url}: HTTP ${response.status} ${text}`), {
          status: response.status,
        })
      } catch (error) {
        failure = error
      }
      if ([400, 401, 404, 409, 422].includes(failure.status) || attempt >= tries) {
        throw failure
      }
      console.log(`GitHub 接口出错，稍后重试（${attempt}/${tries}）：${failure.message}`)
      await sleep(attempt * 10_000)
    }
  }
  const base = `${apiBase}/repos/${repo}`
  return {
    commit: async (ref) => (await request('GET', `${base}/commits/${encodeURIComponent(ref)}`)).sha,
    /** 草稿也在列表里；按标签查询的接口查不到草稿 */
    releases: () => request('GET', `${base}/releases?per_page=100`),
    updateRelease: (id, values) =>
      request('PATCH', `${base}/releases/${id}`, JSON.stringify(values)),
    deleteRelease: (id) => request('DELETE', `${base}/releases/${id}`),
    deleteAsset: (id) => request('DELETE', `${base}/releases/assets/${id}`),
    uploadAsset: (release, name, data) =>
      request(
        'POST',
        `${release.upload_url.replace(/\{.*$/, '')}?name=${encodeURIComponent(name)}`,
        data,
        'text/plain; charset=utf-8'
      ),
  }
}

const main = async ([version, mode, ...files], env) => {
  if (!version) {
    throw new Error(
      '用法：sync-release.mjs <版本号> [--uploaded <文件...>|--check|--finish|--cancel]'
    )
  }
  const github = createReleaseApi({
    repo: env.GITHUB_REPOSITORY,
    token: env.GH_TOKEN,
    apiBase: env.GITHUB_API_URL || 'https://api.github.com',
    fetch,
  })
  const say = (text) => {
    console.log(text)
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`)
    }
  }
  if (mode === '--check') {
    const problem = await mismatch({ github, version, commit: env.DFY_COMMIT || env.GITHUB_SHA })
    if (problem) {
      throw new Error(problem)
    }
    return
  }
  const { state, ready, missing, release } = await syncRelease({
    github,
    version,
    publish: mode !== '--cancel',
    uploaded: files.map((file) => basename(file)),
  })
  const labels = (keys) => keys.map((key) => PLATFORMS[key].label).join('、')
  if (env.GITHUB_OUTPUT) {
    appendFileSync(env.GITHUB_OUTPUT, `state=${state}\nmissing=${missing.join(',')}\n`)
  }
  if (state === 'published') {
    say(
      `### 已发布 [大肥鱼 v${version}](${release.html_url})\n\n已有：${labels(ready)}${missing.length ? `\n\n还没有：${labels(missing)}` : ''}`
    )
    if (mode === '--finish' && missing.length) {
      console.log(
        `::warning title=v${version} 还缺安装包::${labels(missing)}。见 CLAUDE.md「发版」`
      )
    }
    return
  }
  if (state === 'gone') {
    if (mode === '--cancel') {
      return
    }
    throw new Error(`没有 v${version} 的 Release`)
  }
  if (mode === '--cancel' || (mode === '--finish' && state === 'not-shared')) {
    await github.deleteRelease(release.id)
    say(
      `已删除草稿 Release v${version}：${mode === '--cancel' ? '发版被取消' : '各平台共用的测试没通过'}`
    )
    return
  }
  say(
    state === 'not-shared'
      ? `v${version} 先不发布：各平台共用的测试还没通过`
      : `v${version} 先不发布：还没有一个平台的安装包`
  )
  if (mode === '--finish') {
    console.log(`::error::v${version} 一个平台都没有发布出来`)
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2), process.env)
}
