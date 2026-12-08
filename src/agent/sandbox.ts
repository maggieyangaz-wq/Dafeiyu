/** 在独立 Web Worker 中运行模型生成的 JavaScript：没有 DOM、页面存储与文件访问，超时即终止 */

export type SandboxResult = { ok: boolean; logs: string[]; result?: string; error?: string; timedOut: boolean }

const WORKER_SOURCE = `
const format = (value) => {
  if (typeof value === 'string') return value
  if (value === undefined) return 'undefined'
  try { return JSON.stringify(value, null, 2) } catch { return String(value) }
}
self.onmessage = async (event) => {
  const logs = []
  const push = (prefix) => (...args) => {
    if (logs.length < 500) logs.push(prefix + args.map(format).join(' '))
  }
  const sandboxConsole = { log: push(''), info: push(''), debug: push(''), warn: push('[warn] '), error: push('[error] ') }
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
    const run = new AsyncFunction('console', '"use strict";\\n' + event.data.code)
    const value = await run(sandboxConsole)
    self.postMessage({ ok: true, logs, result: value === undefined ? undefined : format(value) })
  } catch (error) {
    self.postMessage({ ok: false, logs, error: error && error.stack ? String(error.stack) : String(error) })
  }
}
`

let workerUrl: string | null = null

export const runInSandbox = (code: string, timeoutMs: number, signal?: AbortSignal) =>
  new Promise<SandboxResult>((resolve) => {
    workerUrl ??= URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }))
    const worker = new Worker(workerUrl)
    let settled = false
    const finish = (result: SandboxResult) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      worker.terminate()
      resolve(result)
    }
    const onAbort = () => finish({ ok: false, logs: [], error: 'aborted', timedOut: false })
    const timer = setTimeout(
      () => finish({ ok: false, logs: [], error: `timed out after ${timeoutMs} ms`, timedOut: true }),
      timeoutMs
    )
    signal?.addEventListener('abort', onAbort)
    worker.onmessage = (event: MessageEvent<Omit<SandboxResult, 'timedOut'>>) =>
      finish({ ...event.data, timedOut: false })
    worker.onerror = (event) => {
      event.preventDefault()
      finish({ ok: false, logs: [], error: event.message || 'worker error', timedOut: false })
    }
    worker.postMessage({ code })
  })
