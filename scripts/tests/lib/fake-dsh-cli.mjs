// 假的 dsh 命令行，供内嵌 DSH 工作台测试（desktop/scripts/test-dsh-embed.mjs）当作“已安装的 DSH 引擎”启动：
//   dsh web --no-open --host 127.0.0.1 --port 0
// 启动模拟 DSH 网页服务（fake-dsh.mjs），像 dsh web 一样打印 `dsh web: http://127.0.0.1:端口/?token=…`。
// 环境变量 FAKE_DSH_INFO 指向一个文件时，把收到的 API Key、工作文件夹、DSH_HOME 和进程号写进去，供测试检查。
import { writeFileSync } from 'node:fs'
import { startFakeDsh } from './fake-dsh.mjs'

if (process.argv[2] !== 'web') {
  console.error(`fake dsh: unsupported command ${process.argv.slice(2).join(' ')}`)
  process.exit(2)
}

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
