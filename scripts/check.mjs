// 推送前的本地检查：在编程会话的容器里就能跑，不用等 GitHub Actions。
//   pnpm check          类型检查、代码检查、单元测试、网页构建（约半分钟）
//   pnpm check:all      再加上全部网页端到端测试（scripts/tests/e2e-*.mjs）和电脑端单元测试（约 4 分钟）
//   pnpm check:all -- e2e-artwork e2e-remote   只跑名字里含这些词的端到端测试
// 安卓模拟器、Windows 安装包、Mac 测试只能在 GitHub Actions 上跑：先开草稿 PR 试跑，见 CLAUDE.md。
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2).filter((arg) => arg !== '--')
const all = args.includes('--all')
const filters = args.filter((arg) => !arg.startsWith('--'))

const results = []
const run = (name, command, commandArgs, options = {}) => {
  console.log(`\n▶ ${name}`)
  const started = Date.now()
  const result = spawnSync(command, commandArgs, {
    cwd: options.cwd ?? ROOT,
    stdio: 'inherit',
    env: { ...process.env, FORCE_COLOR: '1', ...options.env },
    shell: process.platform === 'win32',
  })
  const ok = result.status === 0
  results.push({ name, ok, seconds: Math.round((Date.now() - started) / 1000) })
  return ok
}

// 新加的端到端测试要同时加进 CI，否则只有本地会跑
const e2eTests = readdirSync(join(ROOT, 'scripts/tests'))
  .filter((file) => /^e2e-.*\.mjs$/.test(file))
  .sort()
const buildYml = readFileSync(join(ROOT, '.github/workflows/build.yml'), 'utf8')
const missing = e2eTests.filter((file) => !buildYml.includes(`scripts/tests/${file}`))
results.push({
  name: `端到端测试都在 CI 里（${e2eTests.length} 个）`,
  ok: missing.length === 0,
  seconds: 0,
  detail: missing.length ? `build.yml 里没有：${missing.join('、')}` : '',
})

run('类型检查', 'pnpm', ['type'])
run('代码检查', 'pnpm', ['lint'])
run('单元测试', 'pnpm', ['test'])
const built = run('网页构建', 'pnpm', ['build'])

if (all && built) {
  const selected = filters.length
    ? e2eTests.filter((file) => filters.some((filter) => file.includes(filter)))
    : e2eTests
  const desktop = join(ROOT, 'desktop')
  const needsConnector = selected.some((file) => file.startsWith('e2e-remote'))
  if (!filters.length || needsConnector) {
    if (!existsSync(join(desktop, 'node_modules'))) {
      run('电脑端依赖', 'npm', ['ci', '--no-audit', '--no-fund'], {
        cwd: desktop,
        env: { ELECTRON_SKIP_BINARY_DOWNLOAD: '1' },
      })
    }
  }
  if (needsConnector) {
    run('构建远程操控连接器（测试用）', 'node', ['scripts/build.mjs', '--test-dist'], { cwd: desktop })
  }
  for (const file of selected) {
    run(`端到端测试 ${file}`, 'node', [`scripts/tests/${file}`])
  }
  if (!filters.length) {
    run('电脑端构建', 'npm', ['run', 'build'], { cwd: desktop })
    run('电脑端类型检查', 'npm', ['run', 'type'], { cwd: desktop })
    run(
      '电脑端单元测试（更新包、检查更新、Mac 更新脚本、数据位置、DSH 引擎、DSH 里的额度）',
      'node',
      [
        '--test',
        'scripts/test-update.mjs',
        'scripts/test-online-update.mjs',
        'scripts/test-web-layer.mjs',
        'scripts/test-mac-update.mjs',
        'scripts/test-data-dir.mjs',
        'scripts/test-dsh-engine.mjs',
        'scripts/test-dsh-quota.mjs',
      ],
      { cwd: desktop }
    )
  }
}

console.log('\n──────── 本地检查结果 ────────')
for (const { name, ok, seconds, detail } of results) {
  console.log(`${ok ? '✓' : '✗'} ${name}${seconds ? `（${seconds} 秒）` : ''}${detail ? `：${detail}` : ''}`)
}
const failed = results.filter((item) => !item.ok)
if (failed.length) {
  console.log(`\n✗ ${failed.length} 项没通过，先修好再推送`)
  process.exit(1)
}
console.log(
  all
    ? '\n✓ 本地能跑的检查全部通过。安卓 / Windows / Mac 的测试请用草稿 PR 试跑（见 CLAUDE.md）'
    : '\n✓ 快速检查通过。改了界面或网页逻辑时再跑 pnpm check:all'
)
