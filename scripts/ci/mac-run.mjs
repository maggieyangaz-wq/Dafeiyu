#!/usr/bin/env node
// 在单独的运行里跑 Mac 任务（.github/workflows/build-mac.yml），并负责「排队」。
//
// 为什么单独跑：GitHub 的 Mac 机器经常不够。一个任务排队 15 分钟还没分到机器，GitHub 就把它取消，
// 并且把它所在的整次运行算成失败（continue-on-error 管不到这种取消），给启动这次运行的人发失败邮件。
//   - 单独的运行由 GITHUB_TOKEN 启动，启动人是 github-actions[bot]，不会给仓库主人发邮件；
//   - 其他平台的结果和发版不受 Mac 机器影响；
//   - 排不到就只重排没跑成的 Mac 任务，已经跑完的不重跑。
//
// 用法（只在 GitHub Actions 里用，需要 actions: write）：
//   node scripts/ci/mac-run.mjs test      启动 Mac 测试，排队、等它跑完（ci.yml）
//   node scripts/ci/mac-run.mjs start     启动 Mac 安装包构建，不等（release.yml）
//   node scripts/ci/mac-run.mjs settle    发布前看一眼：已经分到机器就等它跑完，还在排队就不等（release.yml）
//   node scripts/ci/mac-run.mjs handoff   启动「补 Mac 安装包」的运行，由它接着排队（release.yml、build-mac.yml）
//   node scripts/ci/mac-run.mjs follow    接着排队，直到跑完（build-mac.yml 的「补 Mac 安装包」）
//
// 结果写到 GITHUB_OUTPUT：
//   result  passed   每个 Mac 任务都在 Mac 机器上跑完并通过
//           failed   Mac 任务跑了，没通过
//           not-run  没跑成（一直没有空闲的 Mac 机器，或者 GitHub 接口出错）。不是通过，也不是没通过
//           pending  还在排队（只有 settle 会给出）
//   run-id、run-url  Mac 任务所在的运行
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { bumpVersion, readVersion } from '../lib/version.mjs'

const WORKFLOW = 'build-mac.yml'
const MINUTE = 60_000
/** GitHub 排队到 15 分钟会取消任务并算失败；在那之前自己取消，结论是「已取消」而不是「失败」 */
export const CANCEL_AFTER = 14 * MINUTE

const sleepFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 一个任务的情况：queued / running / passed / skipped / failed / no-machine（没分到机器）/ cancelled */
export const jobState = (job, cancelledByUs = false) => {
  if (job.status !== 'completed') {
    return job.status === 'in_progress' ? 'running' : 'queued'
  }
  if (job.conclusion === 'skipped') {
    return 'skipped'
  }
  if (job.conclusion === 'cancelled') {
    // 没分到机器的任务：结论是 cancelled，没有运行器，一个步骤都没有
    return cancelledByUs || (!job.runner_id && !job.steps?.length) ? 'no-machine' : 'cancelled'
  }
  // 试跑时任务设了 continue-on-error，结论可能显示成功，所以有失败的步骤就算失败
  return job.conclusion === 'success' && !job.steps?.some((step) => step.conclusion === 'failure')
    ? 'passed'
    : 'failed'
}

/** 整次运行的情况。expected 是应该在 Mac 机器上跑完的任务数，少一个都不算通过 */
export const runState = (run, jobs, { expected = 1, cancelledByUs = false } = {}) => {
  const states = jobs.map((job) => jobState(job, cancelledByUs))
  if (run.status !== 'completed') {
    if (states.includes('running')) {
      return { state: 'running' }
    }
    const since = jobs
      .filter((_, index) => states[index] === 'queued')
      .map((job) => Date.parse(job.created_at))
    return {
      state: 'queued',
      since: Math.min(...since, ...(since.length ? [] : [Date.parse(run.run_started_at)])),
    }
  }
  for (const state of ['failed', 'no-machine', 'cancelled']) {
    if (states.includes(state)) {
      return { state }
    }
  }
  return {
    state: states.filter((state) => state === 'passed').length >= expected ? 'passed' : 'failed',
  }
}

/** GitHub 接口。网络或服务器出错时重试，仍不行才抛出 */
export const createGitHub = ({ repo, token, apiBase, fetch, sleep = sleepFor, tries = 5 }) => {
  const request = async (method, path, body) => {
    for (let attempt = 1; ; attempt++) {
      let failure
      try {
        const response = await fetch(`${apiBase}/repos/${repo}${path}`, {
          method,
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
          },
          body: body ? JSON.stringify(body) : undefined,
        })
        const text = await response.text()
        if (response.ok) {
          return text ? JSON.parse(text) : {}
        }
        failure = Object.assign(new Error(`${method} ${path}: HTTP ${response.status} ${text}`), {
          // 权限不够、参数不对，重试也没用。刚启动的运行要过几秒才查得到，所以查询的 404 要重试
          final:
            [400, 401, 422].includes(response.status) ||
            (response.status === 404 && method !== 'GET'),
        })
      } catch (error) {
        failure = error
      }
      if (failure.final || attempt >= tries) {
        throw failure
      }
      console.log(`GitHub 接口出错，稍后重试（${attempt}/${tries}）：${failure.message}`)
      await sleep(attempt * 15_000)
    }
  }
  return {
    dispatch: async (ref, inputs) => {
      const run = await request('POST', `/actions/workflows/${WORKFLOW}/dispatches`, {
        ref,
        inputs,
        return_run_details: true,
      })
      if (!run.workflow_run_id) {
        throw new Error('GitHub 没有返回新运行的编号')
      }
      return run.workflow_run_id
    },
    read: async (runId) => {
      const run = await request('GET', `/actions/runs/${runId}`)
      const { jobs } = await request(
        'GET',
        `/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`
      )
      return { run, jobs }
    },
    cancel: (runId) => request('POST', `/actions/runs/${runId}/cancel`),
    rerun: (runId) => request('POST', `/actions/runs/${runId}/rerun-failed-jobs`),
    commit: async (ref) => (await request('GET', `/commits/${ref}`)).sha,
  }
}

/**
 * 等一次 Mac 运行跑完；没分到机器就只重排没跑成的任务，总共排 limit 毫秒左右。
 * settle 为 true 时不排队：已经分到机器就等它跑完，还没分到就马上返回 pending。
 */
export const followRun = async ({
  github,
  runId,
  expected = 1,
  limit = 0,
  settle = false,
  now = Date.now,
  sleep = sleepFor,
  log = console.log,
  poll = 30_000,
}) => {
  const started = now()
  const minutes = () => Math.round((now() - started) / MINUTE)
  let attempt = 1
  let rerunAt = 0
  let cancelledByUs = false
  let previous = ''
  while (true) {
    const { run, jobs } = await github.read(runId)
    if (run.run_attempt < attempt) {
      // 刚要求重排，接口还没反映出来
      if (now() - rerunAt > 5 * MINUTE) {
        throw new Error('要求重排以后，GitHub 一直没有开始新的一次')
      }
      await sleep(poll)
      continue
    }
    attempt = run.run_attempt
    const { state, since } = runState(run, jobs, { expected, cancelledByUs })
    if (state !== previous) {
      log(`第 ${attempt} 次排队，${minutes()} 分钟：${LABELS[state]}`)
      previous = state
    }
    if (state === 'passed' || state === 'failed') {
      return { result: state, attempt, minutes: minutes() }
    }
    if (settle && state !== 'running') {
      return { result: 'pending', attempt, minutes: minutes() }
    }
    if (state === 'cancelled') {
      return { result: 'not-run', reason: '运行到一半被取消了', attempt, minutes: minutes() }
    }
    if (state === 'no-machine') {
      if (now() - started >= limit) {
        return {
          result: 'not-run',
          reason: `排了 ${attempt} 次、共 ${minutes()} 分钟，GitHub 一直没有空闲的 Mac 机器`,
          attempt,
          minutes: minutes(),
        }
      }
      await github.rerun(runId)
      attempt += 1
      rerunAt = now()
      cancelledByUs = false
      previous = ''
    } else if (state === 'queued' && !cancelledByUs && now() - since >= CANCEL_AFTER) {
      log('快到 15 分钟了，自己先取消，再重新排队')
      cancelledByUs = true
      await github.cancel(runId).catch((error) => log(`取消没成功：${error.message}`))
    }
    await sleep(poll)
  }
}

const LABELS = {
  queued: '等 GitHub 分配 Mac 机器',
  running: '分到 Mac 机器了，正在跑',
  passed: '全部通过',
  failed: '没通过',
  'no-machine': '没分到 Mac 机器',
  cancelled: '被取消',
}

const main = async (command, env) => {
  const repo = env.GITHUB_REPOSITORY
  const github = createGitHub({
    repo,
    token: env.GH_TOKEN,
    apiBase: env.GITHUB_API_URL || 'https://api.github.com',
    fetch,
  })
  const output = (values) => {
    for (const [name, value] of Object.entries(values)) {
      console.log(`${name}=${value}`)
      if (env.GITHUB_OUTPUT) {
        appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`)
      }
    }
  }
  const summary = (text) => {
    console.log(text)
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`)
    }
  }
  const urlOf = (runId) =>
    `${env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/${runId}`

  const version = env.MAC_VERSION || readVersion()
  const dshTest = env.MAC_DSH_TEST === 'true'
  const start = async (mode) => {
    // 没给提交编号（补发以前的版本）就用这个版本的标签
    const sha = env.MAC_SHA || (await github.commit(`v${version}`))
    const runId = await github.dispatch(env.MAC_REF, {
      mode,
      key: env.MAC_KEY || version,
      label: env.MAC_LABEL || `Mac 安装包 · v${version}`,
      sha,
      version,
      next: bumpVersion(version, 'patch'),
      'dsh-test': String(dshTest),
      trial: String(env.MAC_TRIAL === 'true'),
    })
    output({ 'run-id': runId, 'run-url': urlOf(runId) })
    summary(`Mac 任务在单独的运行里：[运行 ${runId}](${urlOf(runId)})`)
    return runId
  }
  const follow = async (runId, options) => {
    const { result, reason } = await followRun({
      github,
      runId,
      expected: dshTest ? 2 : 1,
      limit: Number(env.MAC_LIMIT_MINUTES || 0) * MINUTE,
      ...options,
    })
    output({ result })
    const text = {
      passed: '✅ Mac 任务全部通过',
      failed: '❌ Mac 任务没通过，见上面的运行',
      'not-run': `⏸️ Mac 任务没跑：${reason}`,
      pending: '⏳ Mac 任务还在排队',
    }[result]
    summary(text)
  }

  if (command === 'start') {
    await start('release')
    return
  }
  if (command === 'handoff') {
    const runId = await github.dispatch(env.MAC_REF, {
      mode: 'attach',
      key: version,
      label: `补 Mac 安装包 · v${version}`,
      version,
      'run-id': env.MAC_RUN_ID || '',
      round: String(Number(env.MAC_ROUND || 0) + 1),
    })
    summary(
      `接着排队等 Mac 机器，排到后自动补上 v${version} 的 Mac 安装包：[运行 ${runId}](${urlOf(runId)})`
    )
    return
  }
  try {
    if (command === 'test') {
      await follow(await start('test'))
    } else if (command === 'settle') {
      if (env.MAC_RUN_ID) {
        await follow(env.MAC_RUN_ID, { settle: true })
      } else {
        output({ result: 'pending' })
      }
    } else if (command === 'follow') {
      await follow(env.MAC_RUN_ID || (await start('release')))
    } else {
      throw new Error(`未知命令：${command}`)
    }
  } catch (error) {
    // GitHub 接口出错：Mac 任务有没有跑、结果如何都不知道，按没跑处理，不能当作通过
    console.log(`::error::${error.message.replaceAll('\n', ' ')}`)
    output({ result: command === 'settle' ? 'pending' : 'not-run' })
    summary(`⏸️ Mac 任务没跑：GitHub 接口出错（${error.message.slice(0, 300)}）`)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv[2], process.env)
}
