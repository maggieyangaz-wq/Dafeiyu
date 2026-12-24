// 让单元测试直接导入 src/ 里互相引用的模块：源码按 TypeScript 的写法用 './x.js' 引用 './x.ts'，
// Node 自己会去掉类型，但不会换扩展名，这里找不到 .js 时改找同名的 .ts。
// 用法：先 import './lib/ts-imports.mjs'，再用 await import('../../src/….ts')
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND' && /^\.{1,2}\/.*\.js$/.test(specifier)) {
        return nextResolve(specifier.replace(/\.js$/, '.ts'), context)
      }
      throw error
    }
  },
})
