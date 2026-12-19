// 打包 Electron 主进程与 preload，并把根目录构建好的 Web 产物（dist/）复制到 desktop/dist/web
import { build } from 'esbuild'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDesktopWebFile } from '../../scripts/lib/desktop-web.mjs'
import { shellId } from '../../scripts/lib/shell-id.mjs'
import { signingKey } from '../../scripts/lib/update-signing.mjs'

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..')
const webDist = join(desktop, '..', 'dist')
const out = join(desktop, 'dist')

// --test-dist：只构建给 Node.js 测试用的模块（不需要 Web 产物）
const testOnly = process.argv.includes('--test-dist')

if (!testOnly && !existsSync(join(webDist, 'index.html'))) {
  console.error('缺少 Web 产物，请先在仓库根目录运行 pnpm build')
  process.exit(1)
}

if (!testOnly) {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
}

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  // ws 的可选原生加速模块不打包，缺失时 ws 自动回退到纯 JS；
  // original-fs 是 Electron 自带的、不带 asar 支持的 fs（普通 Node.js 里没有，dshEngine.ts 会退回 node:fs）
  external: ['electron', 'original-fs', 'bufferutil', 'utf-8-validate'],
  sourcemap: false,
  logLevel: 'info',
}

// 电脑端程序指纹（见 scripts/lib/shell-id.mjs）：只有指纹相同的界面更新包才能直接换上
const SHELL_ID = shellId()
// 更新包签名公钥（见 scripts/lib/update-signing.mjs）：由 DFY_UPDATE_SIGNING_KEY 推出；
// 没有这个密钥的开发构建不接受任何更新包
const UPDATE_PUBLIC_KEY = signingKey({ required: false })?.publicKey ?? ''

if (!testOnly) {
  await build({
    ...common,
    define: {
      __DFY_SHELL_ID__: JSON.stringify(SHELL_ID),
      __DFY_UPDATE_PUBLIC_KEY__: JSON.stringify(UPDATE_PUBLIC_KEY),
    },
    entryPoints: [join(desktop, 'src/main.ts')],
    outfile: join(out, 'main.cjs'),
  })
  await build({
    ...common,
    entryPoints: [join(desktop, 'src/preload.ts')],
    outfile: join(out, 'preload.cjs'),
  })
}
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
await build({
  ...common,
  entryPoints: [join(desktop, 'src/processTree.ts')],
  outfile: join(desktop, 'test-dist', 'process-tree.cjs'),
})
await build({
  ...common,
  entryPoints: [join(desktop, 'src/macUpdate.ts')],
  outfile: join(desktop, 'test-dist', 'mac-update.cjs'),
})
await build({
  ...common,
  entryPoints: [join(desktop, 'src/shellPath.ts')],
  outfile: join(desktop, 'test-dist', 'shell-path.cjs'),
})
await build({
  ...common,
  entryPoints: [join(desktop, 'src/webLayer.ts')],
  outfile: join(desktop, 'test-dist', 'web-layer.cjs'),
})
await build({
  ...common,
  entryPoints: [join(desktop, 'src/remoteLink.ts')],
  outfile: join(desktop, 'test-dist', 'remote-link.cjs'),
})
await build({
  ...common,
  entryPoints: [join(desktop, 'src/dshQuota.ts')],
  outfile: join(desktop, 'test-dist', 'dsh-quota.cjs'),
})

if (testOnly) {
  console.log('✓ desktop test modules ready')
  process.exit(0)
}

// Web 产物：Service Worker、Cloudflare 头文件、iPhone 开屏图在桌面端不需要（规则与界面更新包相同）
cpSync(webDist, join(out, 'web'), { recursive: true, filter: isDesktopWebFile })
console.log(
  `✓ desktop build ready (shell ${SHELL_ID.slice(0, 12)}, update key ${UPDATE_PUBLIC_KEY ? UPDATE_PUBLIC_KEY.slice(0, 8) : 'none: updates disabled'})`
)
