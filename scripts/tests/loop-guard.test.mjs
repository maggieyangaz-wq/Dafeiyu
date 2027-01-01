import assert from 'node:assert/strict'
import { test } from 'node:test'
// 这个模块只引用类型，Node 可以直接去掉类型后运行
import { createLoopGuard, LOOP_REPEATS } from '../../src/agent/loopGuard.ts'

let nextId = 0
/** 一步：一个工具调用和它的结果 */
const step = (name, input, output, extra = []) => {
  const id = `toolu_${nextId++}`
  return [[...extra, { type: 'tool_use', id, name, input }], { [id]: { output, isError: false } }]
}
/** 依次喂给检查器，返回在第几步判定卡住；一直没有就返回 0 */
const stuckAt = (steps) => {
  const isLooping = createLoopGuard()
  return steps.findIndex(([blocks, results]) => isLooping(blocks, results)) + 1
}
const times = (count, create) => Array.from({ length: count }, (_, index) => create(index))

test('每一步都有进展的长任务不会被停下', () => {
  assert.equal(stuckAt(times(500, (i) => step('write_file', { path: `${i}.txt` }, 'ok'))), 0)
})

test('同样的操作、同样的结果连着重复 10 遍才停下', () => {
  assert.equal(LOOP_REPEATS, 10)
  assert.equal(stuckAt(times(9, () => step('read_file', { path: 'a' }, 'x'))), 0)
  assert.equal(stuckAt(times(30, () => step('read_file', { path: 'a' }, 'x'))), 10)
})

test('思考和文字不同、操作和结果都一样，仍然算重复', () => {
  const steps = times(30, (i) =>
    step('read_file', { path: 'a' }, 'x', [
      { type: 'thinking', thinking: `想法 ${i}` },
      { type: 'text', text: `再试第 ${i} 次` },
    ])
  )
  assert.equal(stuckAt(steps), 10)
})

test('结果有变化就是有进展，例如反复查看进度', () => {
  assert.equal(stuckAt(times(100, (i) => step('run_command', { command: 'status' }, `${i}%`))), 0)
})

test('中间做了别的事就重新数', () => {
  const same = () => step('read_file', { path: 'a' }, 'x')
  const steps = [...times(9, same), step('write_file', { path: 'a' }, 'ok'), ...times(9, same)]
  assert.equal(stuckAt(steps), 0)
})

test('几步一组来回重复也算卡住，最多 4 步一组', () => {
  const cycle = (size) => times(200, (i) => step('read_file', { path: `${i % size}` }, 'x'))
  assert.equal(stuckAt(cycle(2)), 20)
  assert.equal(stuckAt(cycle(4)), 40)
  assert.equal(stuckAt(cycle(5)), 0)
})

test('同一步里的联网搜索不同，不算重复', () => {
  const steps = times(50, (i) =>
    step('todo_write', { todos: [] }, 'ok', [
      { type: 'server_tool_use', id: `s${i}`, name: 'deepseek_web_search', input: { query: `问题 ${i}` } },
    ])
  )
  assert.equal(stuckAt(steps), 0)
})
