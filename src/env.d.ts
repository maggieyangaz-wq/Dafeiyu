declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}

declare module '*.css' {}

/** 公开 API 的地址，见 rspack.config.ts 的 createConfig */
declare const __API_ORIGIN__: string

/** Prism 语言包通过副作用注册到全局 Prism */
declare module 'prismjs/components/*' {}

/** KaTeX 化学公式扩展通过副作用注册到 KaTeX */
declare module 'katex/contrib/mhchem' {}

/** 统一版本号（package.json），见 scripts/lib/version.mjs */
declare const __APP_VERSION__: string
/** 安卓 versionCode 同款整数：MAJOR * 1000000 + MINOR * 1000 + PATCH */
declare const __APP_VERSION_CODE__: number
declare const __GIT_SHA__: string
declare const __BUILD_TIME__: string
/** 发布仓库 owner/name，用于检查更新 */
declare const __GITHUB_REPO__: string
