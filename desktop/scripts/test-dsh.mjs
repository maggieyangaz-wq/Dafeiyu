// DSH 引擎端到端测试（纯 Node.js）：下载便携 Node.js 24 → npm 安装 @deepseek-ai/dsh →
// 启动 dsh web → 访问工作台地址 → 停止 → 把数据文件夹搬到别处（与“更改数据存放位置”相同的复制）→
// 在新位置再次启动 → 卸载。
// 用法：node scripts/test-dsh.mjs [--keep]
// 环境变量：DSH_TEST_NODE_MIRROR（默认 https://nodejs.org/dist）、DSH_TEST_REGISTRY（默认 npmjs）
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { DshCore } = require('../test-dist/dsh-core.cjs')
const { moveDataDir } = require('../test-dist/data-location.cjs')

const keep = process.argv.includes('--keep')
const root = mkdtempSync(join(tmpdir(), 'dfy-dsh-test-'))
const events = []
// 与应用相同的布局：数据文件夹下的 dsh-engine 与 dsh-home
const makeCore = (dataDir) =>
  new DshCore({
    baseDir: join(dataDir, 'dsh-engine'),
    homeDir: join(dataDir, 'dsh-home'),
    fetch: (url) => fetch(url),
    emit: (event) => {
      events.push(event)
      if (event.type === 'log') {
        console.log(`  ${event.line}`)
      } else if (event.type === 'status') {
        console.log(`[status] ${event.status.state}${event.status.error ? ` ${event.status.error}` : ''}`)
      }
    },
  })
let core = makeCore(join(root, 'data'))

/** 启动 dsh web，用令牌登录并打开工作台，再停止 */
const checkRunning = async (label) => {
  // dsh web 启动时不校验 API Key，这里用占位值即可
  const running = await core.start({ apiKey: 'sk-dafeiyu-test', workspace: root })
  assert.equal(running.state, 'running', running.error)
  assert.match(running.url ?? '', /^http:\/\/127\.0\.0\.1:\d+\/\?token=/)
  // 带令牌访问根路径：303 跳转并下发登录 Cookie；带 Cookie 再访问得到工作台页面
  const login = await fetch(running.url, { redirect: 'manual' })
  assert.equal(login.status, 303)
  const cookie = login.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ')
  assert.ok(cookie, 'no login cookie')
  const response = await fetch(new URL(login.headers.get('location') ?? './', running.url), { headers: { cookie } })
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /<html/i)
  const denied = await fetch(new URL('/', running.url))
  assert.equal(denied.status, 401, 'dsh web must require the launch token')
  // 日志里不应出现访问令牌
  const token = new URL(running.url).searchParams.get('token')
  assert.ok(!events.some((event) => event.type === 'log' && event.line.includes(token)), 'token leaked into logs')
  console.log(`✓ dsh web reachable (${label})`)

  const stopped = await core.stop()
  assert.equal(stopped.state, 'stopped', stopped.error)
  console.log('✓ stopped')
}

const started = Date.now()
try {
  assert.equal((await core.status()).state, 'not-installed')
  const installed = await core.install({
    nodeMirror: process.env.DSH_TEST_NODE_MIRROR || 'https://nodejs.org/dist',
    registry: process.env.DSH_TEST_REGISTRY || 'https://registry.npmjs.org/',
  })
  assert.equal(installed.state, 'installed')
  assert.match(installed.nodeVersion ?? '', /^v24\./)
  assert.ok(installed.dshVersion, 'dsh version missing')
  console.log(`✓ installed node ${installed.nodeVersion}, dsh ${installed.dshVersion} in ${Math.round((Date.now() - started) / 1000)}s`)

  await checkRunning('installed')

  // 更改数据存放位置：整个数据文件夹复制到新位置（路径带空格和中文）后，DSH 在新位置照常启动
  const moved = join(root, 'moved drive', '大肥鱼 数据')
  const moveStarted = Date.now()
  const result = await moveDataDir({ from: join(root, 'data'), to: moved, forceCopy: true, commit: () => {} })
  console.log(
    `✓ moved ${result.files} files (${Math.round(result.bytes / 1024 / 1024)} MB) to ${moved} in ${Math.round((Date.now() - moveStarted) / 1000)}s`
  )
  core = makeCore(moved)
  const relocated = await core.status()
  assert.equal(relocated.state, 'installed')
  assert.equal(relocated.dshVersion, installed.dshVersion)
  assert.equal(relocated.installDir, join(moved, 'dsh-engine'))
  await checkRunning('after moving the data folder')

  if (!keep) {
    const removed = await core.uninstall()
    assert.equal(removed.state, 'not-installed')
    console.log('✓ uninstalled')
  }
  console.log(`✓ DSH engine test passed in ${Math.round((Date.now() - started) / 1000)}s`)
} finally {
  await core.stop().catch(() => {})
  if (!keep) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}
