// 跨平台构建 Web 产物到 dist/（Cloudflare、安卓、Windows 共用）
import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './lib/version.mjs'

rmSync(join(ROOT, 'dist'), { recursive: true, force: true })
const result = spawnSync('rspack', ['build', '-c', 'rspack.config.ts'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, NODE_ENV: 'production' },
})
process.exit(result.status ?? 1)
