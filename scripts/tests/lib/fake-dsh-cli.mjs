// 假的 dsh 命令行，供内嵌 DSH 工作台测试（desktop/scripts/test-dsh-embed.mjs）当作“已安装的 DSH 引擎”启动：
//   dsh web --no-open --host 127.0.0.1 --port 0
// 启动模拟 DSH 网页服务（fake-dsh.mjs），像 dsh web 一样打印 `dsh web: http://127.0.0.1:端口/?token=…`。
// 环境变量 FAKE_DSH_INFO 指向一个文件时，把收到的 API Key、工作文件夹、DSH_HOME、进程号、参数和 --patch 文件内容写进去，供测试检查。
import { readFileSync, writeFileSync } from 'node:fs'
import { startFakeDsh } from './fake-dsh.mjs'

if (process.argv[2] !== 'web') {
  console.error(`fake dsh: unsupported command ${process.argv.slice(2).join(' ')}`)
  process.exit(2)
}
const patchIndex = process.argv.indexOf('--patch')
// FAKE_DSH_NO_PATCH=1：像不认识 --patch 的旧版 dsh 一样报错退出
if (patchIndex > 0 && process.env.FAKE_DSH_NO_PATCH === '1') {
  console.error("error: unknown option '--patch'")
  process.exit(1)
}
const patch = patchIndex > 0 ? process.argv[patchIndex + 1] : null

const dsh = await startFakeDsh()
if (process.env.FAKE_DSH_INFO) {
  writeFileSync(
    process.env.FAKE_DSH_INFO,
    JSON.stringify({
      apiKey: process.env.DEEPSEEK_API_KEY ?? null,
      cwd: process.cwd(),
      home: process.env.DSH_HOME ?? null,
      pid: process.pid,
      port: dsh.port,
      args: process.argv.slice(2),
      patch: patch ? readFileSync(patch, 'utf8') : null,
    })
  )
}
console.log('fake dsh starting')
console.log(`dsh web: ${dsh.url}`)

const stop = () => {
  void dsh.close().finally(() => process.exit(0))
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
