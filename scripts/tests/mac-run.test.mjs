// Mac 任务排队（scripts/ci/mac-run.mjs）：用假的 GitHub 和假的时钟，几毫秒走完几个小时
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGitHub, followRun, jobState, runState } from '../ci/mac-run.mjs'

const MINUTE = 60_000

/**
 * 假的 GitHub。plan 是每一次排队里各个任务的安排：
 *   { machineAfter: 分钟, runs: 分钟, conclusion }，machineAfter 为 null 表示一直分不到机器。
 * 和真的一样：排队 15 分钟没分到机器就取消任务；重排只重排没成功的任务，别的结果原样保留。
 */
const fakeGitHub = (plan, { killAt = 15 } = {}) => {
  let time = 0
  const calls = []
  let attempt = 1
  let started = 0
  let cancelledAt = null
  let kept = {}
  const view = () => {
    const minutes = (time - started) / MINUTE
    const stop = cancelledAt === null ? Infinity : (cancelledAt - started) / MINUTE
    const jobs = Object.entries(plan[attempt - 1]).map(([name, job]) => {
      if (kept[name]) {
        return kept[name]
      }
      const base = { name, created_at: new Date(started).toISOString(), steps: [], runner_id: 0 }
      const start = job.machineAfter ?? Infinity
      if (start < Math.min(stop, killAt) && minutes >= start) {
        const machine = { ...base, runner_id: 7, steps: [{ name: 'run', conclusion: null }] }
        const end = start + job.runs
        if (stop < end && minutes >= stop) {
          return { ...machine, status: 'completed', conclusion: 'cancelled' }
        }
        return minutes >= end
          ? { ...machine, status: 'completed', conclusion: job.conclusion ?? 'success' }
          : { ...machine, status: 'in_progress', conclusion: null }
      }
      return minutes >= Math.min(stop, killAt)
        ? { ...base, status: 'completed', conclusion: 'cancelled', runner_id: 0 }
        : { ...base, status: 'queued', conclusion: null }
    })
    const done = jobs.every((job) => job.status === 'completed')
    return {
      run: {
        run_attempt: attempt,
        run_started_at: new Date(started).toISOString(),
        status: done ? 'completed' : 'in_progress',
        // GitHub 自己取消的算失败（会发邮件），我们取消的算已取消
        conclusion: !done
          ? null
          : jobs.every((job) => job.conclusion === 'success')
            ? 'success'
            : cancelledAt !== null
              ? 'cancelled'
              : 'failure',
      },
      jobs,
    }
  }
  const conclusions = []
  return {
    calls,
    conclusions,
    now: () => time,
    sleep: async (ms) => {
      time += ms
    },
    github: {
      read: async () => view(),
      cancel: async () => {
        calls.push(`cancel@${Math.round(time / MINUTE)}`)
        cancelledAt = time
        return {}
      },
      rerun: async () => {
        const { run, jobs } = view()
        assert.equal(run.status, 'completed', '没结束的运行不能重排')
        conclusions.push(run.conclusion)
        calls.push('rerun')
        kept = Object.fromEntries(
          jobs.filter((job) => job.conclusion === 'success').map((job) => [job.name, job])
        )
        attempt += 1
        started = time
        cancelledAt = null
      },
    },
  }
}
const follow = (fake, options = {}) =>
  followRun({
    github: fake.github,
    runId: 1,
    now: fake.now,
    sleep: fake.sleep,
    log: () => {},
    limit: 150 * MINUTE,
    ...options,
  })

test('马上分到机器并通过', async () => {
  const fake = fakeGitHub([
    { build: { machineAfter: 0, runs: 5 }, dsh: { machineAfter: 1, runs: 5 } },
  ])
  const { result } = await follow(fake, { expected: 2 })
  assert.equal(result, 'passed')
  assert.deepEqual(fake.calls, [])
})

test('排不到机器：15 分钟之前自己取消（不算失败），只重排没跑成的任务', async () => {
  // PR 31 那次的情况：一个 Mac 任务跑完了，另一个一直没分到机器
  const fake = fakeGitHub([
    { build: { machineAfter: 0, runs: 4 }, dsh: { machineAfter: null } },
    { build: { machineAfter: null }, dsh: { machineAfter: 3, runs: 5 } },
  ])
  const { result, attempt } = await follow(fake, { expected: 2 })
  assert.equal(result, 'passed')
  assert.equal(attempt, 2)
  assert.deepEqual(fake.calls, ['cancel@14', 'rerun'])
  assert.deepEqual(fake.conclusions, ['cancelled'], '没有一次运行被算成失败')
})

test('别的 Mac 任务正在跑时不取消它，等它跑完再重排没分到机器的那个', async () => {
  const fake = fakeGitHub([
    { build: { machineAfter: 10, runs: 20 }, dsh: { machineAfter: null } },
    { build: { machineAfter: null }, dsh: { machineAfter: 0, runs: 5 } },
  ])
  const { result } = await follow(fake, { expected: 2 })
  assert.equal(result, 'passed')
  assert.deepEqual(fake.calls, ['rerun'])
})

test('取消的同时刚好分到机器：重排，不当成没通过', async () => {
  const fake = fakeGitHub([
    { build: { machineAfter: 14.2, runs: 5 } },
    { build: { machineAfter: 0, runs: 5 } },
  ])
  // 查询到「还在排队」之后、取消之前分到了机器
  const { cancel } = fake.github
  fake.github.cancel = async (runId) => {
    await fake.sleep(0.5 * MINUTE)
    return cancel(runId)
  }
  const { result } = await follow(fake)
  assert.equal(result, 'passed')
  assert.deepEqual(fake.calls, ['cancel@15', 'rerun'])
})

test('一直没有机器：排满时间后是「没跑」，绝不是通过', async () => {
  const fake = fakeGitHub(Array.from({ length: 20 }, () => ({ build: { machineAfter: null } })))
  const { result, reason, minutes } = await follow(fake)
  assert.equal(result, 'not-run')
  assert.match(reason, /没有空闲的 Mac 机器/)
  assert.ok(minutes >= 150 && minutes < 170, `${minutes}`)
  assert.ok(fake.conclusions.every((conclusion) => conclusion === 'cancelled'))
})

test('测试真的没通过：马上报没通过，不重排', async () => {
  const fake = fakeGitHub([{ build: { machineAfter: 0, runs: 5, conclusion: 'failure' } }])
  const { result } = await follow(fake)
  assert.equal(result, 'failed')
  assert.deepEqual(fake.calls, [])
})

test('发布前看一眼：在跑就等它跑完，在排队就不等', async () => {
  const running = fakeGitHub([{ build: { machineAfter: 0, runs: 12 } }])
  assert.equal((await follow(running, { settle: true })).result, 'passed')
  const queued = fakeGitHub([{ build: { machineAfter: 8, runs: 5 } }])
  const { result, minutes } = await follow(queued, { settle: true })
  assert.equal(result, 'pending')
  assert.equal(minutes, 0)
  assert.deepEqual(queued.calls, [], '不取消也不重排，留给「补 Mac 安装包」')
  const killed = fakeGitHub([{ build: { machineAfter: null } }])
  await killed.sleep(16 * MINUTE)
  assert.equal((await follow(killed, { settle: true })).result, 'pending')
})

test('任务和运行的结果判断', () => {
  const done = (conclusion, extra) => ({
    status: 'completed',
    conclusion,
    runner_id: 7,
    steps: [{}],
    ...extra,
  })
  assert.equal(jobState(done('success')), 'passed')
  // 试跑设了 continue-on-error：结论是成功，但有失败的步骤
  assert.equal(jobState(done('success', { steps: [{ conclusion: 'failure' }] })), 'failed')
  assert.equal(jobState(done('cancelled', { runner_id: 0, steps: [] })), 'no-machine')
  assert.equal(jobState(done('cancelled')), 'cancelled')
  assert.equal(jobState(done('timed_out')), 'failed')
  const run = { status: 'completed' }
  assert.equal(
    runState(run, [done('success')], { expected: 2 }).state,
    'failed',
    '少跑一个不算通过'
  )
  assert.equal(runState(run, [], {}).state, 'failed')
  assert.equal(runState(run, [done('skipped')], {}).state, 'failed', '跳过不算通过')
  assert.equal(runState(run, [done('success'), done('skipped')], {}).state, 'passed')
})

test('GitHub 接口：出错重试，权限或参数不对不重试；启动时拿到新运行的编号', async () => {
  const requests = []
  const answers = [
    [502, 'bad gateway'],
    [200, '{"workflow_run_id": 42}'],
    [404, '{"message":"Not Found"}'],
    [200, '{"sha": "abc"}'],
    [422, '{"message":"no workflow_dispatch trigger"}'],
  ]
  const github = createGitHub({
    repo: 'o/r',
    token: 't',
    apiBase: 'https://api.test',
    sleep: async () => {},
    fetch: async (url, init) => {
      requests.push([init.method, url, init.body && JSON.parse(init.body)])
      const [status, body] = answers.shift()
      return new Response(body, { status })
    },
  })
  assert.equal(await github.dispatch('main', { mode: 'test' }), 42)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1], [
    'POST',
    'https://api.test/repos/o/r/actions/workflows/build-mac.yml/dispatches',
    { ref: 'main', inputs: { mode: 'test' }, return_run_details: true },
  ])
  // 刚启动的运行、刚建的标签要过几秒才查得到
  assert.equal(await github.commit('v1.0.0'), 'abc')
  assert.equal(requests.length, 4)
  await assert.rejects(github.dispatch('main', {}), /422/)
  assert.equal(requests.length, 5)
})
