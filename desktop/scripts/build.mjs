// 打包 Electron 主进程与 preload，并把根目录构建好的 Web 产物（dist/）复制到 desktop/dist/web
import { build } from 'esbuild'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..')
const webDist = join(desktop, '..', 'dist')
const out = join(desktop, 'dist')

if (!existsSync(join(webDist, 'index.html'))) {
  console.error('缺少 Web 产物，请先在仓库根目录运行 pnpm build')
  process.exit(1)
}

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
  sourcemap: false,
  logLevel: 'info',
}

await build({ ...common, entryPoints: [join(desktop, 'src/main.ts')], outfile: join(out, 'main.cjs') })
await build({ ...common, entryPoints: [join(desktop, 'src/preload.ts')], outfile: join(out, 'preload.cjs') })
// 不依赖 Electron 的 DSH 管理核心，供 CI 用普通 Node.js 测试；不进入安装包
await build({
  ...common,
  entryPoints: [join(desktop, 'src/dshCore.ts')],
  outfile: join(desktop, 'test-dist', 'dsh-core.cjs'),
})
await build({
  ...common,
  entryPoints: [join(desktop, 'src/update.ts')],
  outfile: join(desktop, 'test-dist', 'update.cjs'),
})
await build({
  ...common,
  entryPoints: [join(desktop, 'src/onlineUpdate.ts')],
  outfile: join(desktop, 'test-dist', 'online-update.cjs'),
})
await build({
  ...common,
  entryPoints: [join(desktop, 'src/dataLocation.ts')],
  outfile: join(desktop, 'test-dist', 'data-location.cjs'),
})
await build({
  ...common,
  entryPoints: [join(desktop, 'src/dshEngine.ts')],
  outfile: join(desktop, 'test-dist', 'dsh-engine.cjs'),
})

// Web 产物：Service Worker、Cloudflare 头文件、iPhone 开屏图在桌面端不需要
cpSync(webDist, join(out, 'web'), {
  recursive: true,
  filter: (source) => !/[\\/](sw\.js|_headers|ios-startup)$/.test(source),
})
console.log('✓ desktop build ready')
