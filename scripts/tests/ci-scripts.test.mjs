// CI 用的脚本：用一个假的 gh 命令，不访问 GitHub
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { ROOT } from '../lib/version.mjs'

const root = mkdtempSync(join(tmpdir(), 'dfy-ci-scripts-'))
after(() => rmSync(root, { recursive: true, force: true }))
const skip = process.platform === 'win32' ? '只在 Linux 上用' : false

/**
 * 假的 gh：
 *   gh api <地址>            按 responses 里的地址返回
 *   gh release download/upload/edit   在 release/ 文件夹里读写
 */
let counter = 0
const setup = ({ responses = {}, release = {} } = {}) => {
  const dir = join(root, String(counter++))
  mkdirSync(join(dir, 'bin'), { recursive: true })
  mkdirSync(join(dir, 'release'))
  for (const [name, data] of Object.entries(release)) {
    writeFileSync(join(dir, 'release', name), data)
  }
  writeFileSync(join(dir, 'responses.json'), JSON.stringify(responses))
  writeFileSync(
    join(dir, 'bin/gh'),
    `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path')
const args = process.argv.slice(2), dir = ${JSON.stringify(dir)}
const all = (name) => args.flatMap((arg, i) => (arg === name ? [args[i + 1]] : []))
fs.appendFileSync(path.join(dir, 'calls.log'), args.slice(0, 3).join(' ') + '\\n')
const release = path.join(dir, 'release')
if (args[0] === 'api') {
  const answer = JSON.parse(fs.readFileSync(path.join(dir, 'responses.json')))[args[1]]
  if (!answer) { console.error('404 ' + args[1]); process.exit(1) }
  console.log(JSON.stringify(answer))
} else if (args[1] === 'download') {
  for (const name of all('--pattern')) {
    if (fs.existsSync(path.join(release, name))) fs.copyFileSync(path.join(release, name), path.join(all('--dir')[0], name))
  }
} else if (args[1] === 'upload') {
  for (const file of args.slice(3).filter((arg) => arg.startsWith('/'))) fs.copyFileSync(file, path.join(release, path.basename(file)))
} else if (args[1] === 'edit') {
  fs.copyFileSync(all('--notes-file')[0], path.join(dir, 'notes.md'))
} else process.exit(2)
`
  )
  chmodSync(join(dir, 'bin/gh'), 0o755)
  const env = {
    ...process.env,
    PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_RUN_ID: '100',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
    GITHUB_OUTPUT: join(dir, 'output'),
  }
  return {
    run: (script, ...args) =>
      spawnSync(join(ROOT, script), args, { cwd: ROOT, env, encoding: 'utf8' }),
    env,
    read: (name) => readFileSync(join(dir, name), 'utf8'),
  }
}
const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const job = (name, conclusion, extra = {}) => ({
  name,
  conclusion,
  status: 'completed',
  runner_id: 7,
  steps: [{ name: 'run', conclusion: 'success' }],
  ...extra,
})

test('补 Mac 安装包：只加 Mac 的校验值和说明，其他平台原样；可以重复运行', { skip }, () => {
  const others = `${'a'.repeat(64)}  Dafeiyu-1.12.2-Windows-x64-Setup.exe\n${'b'.repeat(64)}  Dafeiyu-1.12.2-Android.apk\n`
  const { run, read } = setup({
    release: {
      'Dafeiyu-1.12.2-macOS-arm64.dmg': 'dmg',
      'Dafeiyu-1.12.2-macOS-arm64-Update.zip': 'zip',
      'SHA256SUMS.txt': others,
    },
  })
  for (let round = 0; round < 2; round++) {
    const { status, stdout, stderr } = run('scripts/ci/attach-mac.sh', '1.12.2')
    assert.equal(status, 0, stdout + stderr)
    assert.equal(
      read('release/SHA256SUMS.txt'),
      `${others}${sha256('dmg')}  Dafeiyu-1.12.2-macOS-arm64.dmg\n${sha256('zip')}  Dafeiyu-1.12.2-macOS-arm64-Update.zip\n`
    )
    assert.match(
      read('notes.md'),
      /\| Mac 应用内升级 \| `Dafeiyu-1\.12\.2-macOS-arm64-Update\.zip`/
    )
  }
  // 只动校验文件和说明
  assert.deepEqual(
    [...new Set(read('calls.log').trim().split('\n'))],
    ['release download v1.12.2', 'release upload v1.12.2', 'release edit v1.12.2']
  )
})

test('发布说明：Mac 安装包还没补上、没等到时写明白，其他平台不变', () => {
  const notes = (...args) =>
    execFileSync('node', [join(ROOT, 'scripts/release-notes.mjs'), '1.12.2', ...args], {
      encoding: 'utf8',
    })
  const ready = notes()
  assert.equal(notes('--mac=ready'), ready)
  assert.match(ready, /Dafeiyu-1\.12\.2-macOS-arm64\.dmg/)
  const rest = (text) => text.split('\n').filter((line) => !line.startsWith('| Mac'))
  for (const [state, words] of [
    ['pending', /排到后会自动补进这个版本/],
    ['missing', /暂时没有 Mac 安装包/],
  ]) {
    const text = notes(`--mac=${state}`)
    assert.match(text, words)
    assert.doesNotMatch(text, /macOS-arm64/)
    assert.deepEqual(rest(text), rest(ready))
  }
  assert.throws(() => notes('--mac=whatever'))
})

test('结果汇总：Mac 没跑写成「没跑」，不写成通过，也不写成没通过', { skip }, () => {
  const jobs = [
    job('构建与测试 / Web / iOS 网页应用', 'success'),
    job('Mac 测试', 'failure', { steps: [{ name: 'Mac 没跑', conclusion: 'failure' }] }),
    job('Mac 没通过时让正式 CI 失败', 'skipped', { steps: [], runner_id: null }),
    job('结果汇总', null, { status: 'in_progress' }),
  ]
  const macJobs = [
    job('Mac / Mac 构建与升级测试', 'success'),
    job('Mac / DSH', 'cancelled', { steps: [], runner_id: 0 }),
  ]
  const { run, env, read } = setup({
    responses: {
      'repos/o/r/actions/runs/100/attempts/1/jobs?per_page=100': { jobs },
      'repos/o/r/actions/runs/200/jobs?per_page=100': { jobs: macJobs },
    },
  })
  env.MAC_RUN_ID = '200'
  const { status, stdout } = run('scripts/ci/summarize-run.sh', 'true')
  assert.equal(status, 0)
  const summary = read('summary.md')
  assert.match(summary, /⏸️ Mac 测试：没跑/)
  assert.match(summary, /✅ Mac \/ Mac 构建与升级测试/)
  assert.match(summary, /⏸️ Mac \/ DSH：没跑/)
  assert.match(summary, /有任务没跑/)
  assert.doesNotMatch(summary, /全部通过。|试跑没通过|❌|让正式 CI 失败/)
  assert.match(stdout, /::warning title=没跑::/)
})

test('结果汇总：真的没通过、全部通过', { skip }, () => {
  const path = 'repos/o/r/actions/runs/100/attempts/1/jobs?per_page=100'
  const failed = setup({
    responses: {
      [path]: {
        jobs: [
          job('Mac 测试', 'failure', {
            steps: [{ name: 'Mac 测试没通过', conclusion: 'failure' }],
          }),
        ],
      },
    },
  })
  failed.run('scripts/ci/summarize-run.sh', 'true')
  assert.match(
    failed.read('summary.md'),
    /❌ Mac 测试：没通过的步骤「Mac 测试没通过」[^]*\*\*试跑没通过\*\*/
  )
  const passed = setup({ responses: { [path]: { jobs: [job('Mac 测试', 'success')] } } })
  passed.run('scripts/ci/summarize-run.sh', 'true')
  assert.match(passed.read('summary.md'), /全部通过。/)
})

test('转为正式时：只沿用 Mac 也跑完并通过的试跑', { skip }, () => {
  const base = 'b'.repeat(40)
  const all = [
    job('沿用试跑结果', 'skipped', { steps: [] }),
    job('构建与测试 / Web / iOS 网页应用', 'success'),
    job('Mac 测试', 'success'),
    job('Mac 没通过时让正式 CI 失败', 'skipped', { steps: [] }),
    job('结果汇总', 'success', {
      steps: [{ name: `List job results (base ${base})`, conclusion: 'success' }],
    }),
  ]
  const passed = (jobs) => {
    const { run, read } = setup({
      responses: {
        'repos/o/r/actions/runs?head_sha=abc&event=pull_request&status=completed&per_page=50': {
          workflow_runs: [{ id: 5, name: 'CI', conclusion: 'success' }],
        },
        'repos/o/r/actions/runs/5/jobs?per_page=100': { jobs },
      },
    })
    assert.equal(run('scripts/ci/find-passing-trial.sh', 'abc', base).status, 0)
    return read('output').trim()
  }
  const change = (name, value) => all.map((item) => (item.name === name ? value : item))
  assert.equal(passed(all), 'passed=true')
  assert.equal(
    passed(
      change(
        'Mac 测试',
        job('Mac 测试', 'failure', { steps: [{ name: 'Mac 没跑', conclusion: 'failure' }] })
      )
    ),
    'passed=false',
    'Mac 没跑'
  )
  assert.equal(
    passed(all.filter((item) => item.name !== 'Mac 测试')),
    'passed=false',
    '没有 Mac 任务'
  )
  assert.equal(
    passed(change('Mac 测试', job('Mac 测试', 'skipped', { steps: [] }))),
    'passed=false'
  )
})
