import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { rspack, type Configuration } from '@rspack/core'

const dev = process.env.NODE_ENV !== 'production'
const targets = ['chrome >= 105', 'edge >= 105', 'safari >= 16', 'firefox >= 110']
const root = path.dirname(fileURLToPath(import.meta.url))
const packageVersion = (
  JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
    version: string
  }
).version
/** 统一版本号：package.json 为唯一来源；CI 生成升级测试包时可用 DFY_VERSION 覆盖 */
const version = process.env.DFY_VERSION?.trim() || packageVersion
const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
const versionCode = major * 1_000_000 + minor * 1_000 + patch
const gitSha = (() => {
  // DFY_COMMIT：Mac 任务在单独的运行里，GITHUB_SHA 不一定是要构建的提交（.github/workflows/mac-jobs.yml）
  const commit = process.env.DFY_COMMIT || process.env.GITHUB_SHA
  if (commit) {
    return commit.slice(0, 7)
  }
  if (process.env.WORKERS_CI_COMMIT_SHA) {
    return process.env.WORKERS_CI_COMMIT_SHA.slice(0, 7)
  }
  try {
    return execSync('git rev-parse --short HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
  } catch {
    return 'unknown'
  }
})()
const buildTime = new Date().toISOString()

/**
 * 生成 PWA 的 Service Worker：预缓存入口资源，静态资源缓存优先，页面网络优先（离线回退）。
 * 缓存名包含版本号与构建时间，新版本激活时清理旧缓存。
 */
class ServiceWorkerPlugin {
  apply(compiler: import('@rspack/core').Compiler) {
    compiler.hooks.thisCompilation.tap('DafeiyuServiceWorker', (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: 'DafeiyuServiceWorker', stage: rspack.Compilation.PROCESS_ASSETS_STAGE_REPORT },
        () => {
          const precache = compilation
            .getAssets()
            .map((asset) => asset.name)
            .filter(
              (name) =>
                name === 'index.html' ||
                name === 'manifest.webmanifest' ||
                /^icons\/.+\.png$/.test(name) ||
                // 应用内配图（开屏插画、新对话页、头像等）；iPhone 系统开屏图由系统自己读取，不预缓存
                /^artwork\/.+\.webp$/.test(name) ||
                /^static\/(js|css)\/[^/]+\.(js|css)$/.test(name)
            )
            .map((name) => (name === 'index.html' ? './' : `./${name}`))
          const template = readFileSync(path.resolve(root, 'src/pwa/sw.template.js'), 'utf8')
          const source = template
            .replace('__CACHE_NAME__', JSON.stringify(`dafeiyu-${version}-${buildTime}`))
            .replace('__PRECACHE__', JSON.stringify(precache))
            .replace('__APP_VERSION__', JSON.stringify(version))
          compilation.emitAsset('sw.js', new rspack.sources.RawSource(source))
          compilation.emitAsset(
            'version.json',
            new rspack.sources.RawSource(
              `${JSON.stringify({ version, versionCode, commit: gitSha, buildTime }, null, 2)}\n`
            )
          )
        }
      )
    })
  }
}

const cssLoader = {
  loader: 'builtin:lightningcss-loader',
  options: { targets },
}

type ConfigOptions = {
  /** 公开 API 的地址，注入为 __API_ORIGIN__ */
  apiOrigin?: string
  /** 开发服务器配置，支持本地接口代理 */
  devServer?: Configuration['devServer']
}

/** 创建构建配置，支持自定义 API 地址和开发服务器选项 */
export const createConfig = ({
  apiOrigin = 'https://api.deepseek.com',
  devServer,
}: ConfigOptions = {}): Configuration => ({
  mode: dev ? 'development' : 'production',
  entry: './src/main.tsx',
  output: {
    path: path.resolve(root, 'dist'),
    // 运行时按当前脚本地址推导资源路径，file:// 下异步 chunk、字体都按相对位置加载
    publicPath: 'auto',
    filename: 'static/js/[name].[contenthash:8].js',
    chunkFilename: 'static/js/async/[name].[contenthash:8].js',
    cssFilename: 'static/css/[name].[contenthash:8].css',
    cssChunkFilename: 'static/css/async/[name].[contenthash:8].css',
    assetModuleFilename: 'static/media/[name].[contenthash:8][ext]',
    clean: true,
  },
  devtool: dev ? 'cheap-module-source-map' : false,
  // 开发模式预编译异步模块，保持首次加载代码高亮和公式时的页面状态
  lazyCompilation: false,
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    // 将 .js 导入路径解析到同名 .ts、.tsx 或 .js 文件
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  module: {
    // CSS Modules 使用默认导出：`import styles from './x.module.css'`
    parser: { 'css/module': { namedExports: false } },
    generator: { 'css/module': { localIdentName: '[local]-[hash:6]' } },
    rules: [
      { test: /\.module\.css$/, type: 'css/module', use: [cssLoader] },
      { test: /\.css$/, exclude: /\.module\.css$/, type: 'css', use: [cssLoader] },
      {
        test: /\.(j|t)sx?$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic', development: dev } },
            externalHelpers: true,
          },
          env: { targets },
        },
        type: 'javascript/auto',
      },
      { test: /\.(woff2?|ttf)$/, type: 'asset/resource' },
    ],
  },
  plugins: [
    // 经典 defer 脚本支持 file:// 页面的资源加载
    new rspack.HtmlRspackPlugin({
      template: './src/index.html',
      scriptLoading: 'defer',
      meta: { 'application-version': version },
    }),
    new rspack.DefinePlugin({
      __API_ORIGIN__: JSON.stringify(apiOrigin),
      __APP_VERSION__: JSON.stringify(version),
      __APP_VERSION_CODE__: JSON.stringify(versionCode),
      __GIT_SHA__: JSON.stringify(gitSha),
      __BUILD_TIME__: JSON.stringify(buildTime),
      __GITHUB_REPO__: JSON.stringify('maggieyangaz-wq/Dafeiyu'),
    }),
    new rspack.CopyRspackPlugin({
      patterns: [
        { from: path.resolve(root, 'LICENSE'), to: 'LICENSE', toType: 'file' },
        { from: path.resolve(root, 'THIRD_PARTY_NOTICES.md'), to: 'THIRD_PARTY_NOTICES.md', toType: 'file' },
        { from: path.resolve(root, 'public'), to: '.', noErrorOnMissing: true },
      ],
    }),
    ...(dev ? [] : [new ServiceWorkerPlugin()]),
  ],
  performance: { hints: false },
  devServer: { port: 8090, ...devServer },
})

// eslint-disable-next-line import/no-default-export
export default defineConfig(createConfig())
