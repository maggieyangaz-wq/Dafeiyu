import assert from 'node:assert/strict'
import { test } from 'node:test'
// 中转和电脑端共用的协议文件，只用两边都有的 API，Node 可以直接去掉类型后运行
import {
  decodeFrame,
  encodeWsMessage,
  FRAME,
  MAX_CHUNK,
  MAX_WS_MESSAGE,
  WsAssembler,
} from '../../remote/src/protocol.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** 和 DSH 的 remote.mux 一样的一条 JSON 文本消息，里面有中文（UTF-8 三字节），约 700KB */
const bigJson = () =>
  JSON.stringify({
    type: 'item',
    streamId: 7,
    value: {
      history: Array.from({ length: 4000 }, (_, i) => `第${i}条：大肥鱼的旧会话历史，`.repeat(3)),
    },
  })

const deliver = (frames, assembler = new WsAssembler()) => {
  const messages = []
  for (const frame of frames) {
    const decoded = decodeFrame(frame)
    const message = assembler.push(decoded.kind, decoded.id, decoded.payload)
    if (message) {
      messages.push(message)
    }
  }
  return messages
}

test('短消息只有一帧，收的一方原样拿到', () => {
  const frames = encodeWsMessage(false, 3, encoder.encode('{"type":"ready"}'))
  assert.equal(frames.length, 1)
  assert.equal(decodeFrame(frames[0]).kind, FRAME.wsText)
  const [message] = deliver(frames)
  assert.equal(message.binary, false)
  assert.equal(decoder.decode(message.data), '{"type":"ready"}')
})

test('空消息也是一帧', () => {
  const frames = encodeWsMessage(true, 3, new Uint8Array(0))
  assert.equal(frames.length, 1)
  const [message] = deliver(frames)
  assert.equal(message.binary, true)
  assert.equal(message.data.byteLength, 0)
})

test('超过 256KB 的文本消息切段后拼回一条完整、能解析的 JSON（中文不被切坏）', () => {
  const text = bigJson()
  const bytes = encoder.encode(text)
  assert.ok(bytes.byteLength > 2 * MAX_CHUNK, `测试消息要足够长：${bytes.byteLength}`)
  const frames = encodeWsMessage(false, 9, bytes)
  assert.equal(frames.length, Math.ceil(bytes.byteLength / MAX_CHUNK))
  const kinds = frames.map((frame) => decodeFrame(frame).kind)
  assert.deepEqual(kinds.slice(0, -1), Array(frames.length - 1).fill(FRAME.wsTextPart))
  assert.equal(kinds.at(-1), FRAME.wsText)
  const messages = deliver(frames)
  assert.equal(messages.length, 1, '手机只能收到一条消息')
  assert.equal(decoder.decode(messages[0].data), text)
  assert.doesNotThrow(() => JSON.parse(decoder.decode(messages[0].data)))
})

test('二进制长消息逐字节一致', () => {
  const bytes = new Uint8Array(MAX_CHUNK * 2 + 17)
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7) & 255
  const messages = deliver(encodeWsMessage(true, 1, bytes))
  assert.equal(messages.length, 1)
  assert.equal(messages[0].binary, true)
  assert.deepEqual(messages[0].data, bytes)
})

test('几条 WebSocket 的长消息交错到达，按编号各自拼好', () => {
  const a = encoder.encode('甲'.repeat(MAX_CHUNK))
  const b = encoder.encode('乙'.repeat(MAX_CHUNK))
  const fa = encodeWsMessage(false, 1, a)
  const fb = encodeWsMessage(false, 2, b)
  const mixed = []
  for (let i = 0; i < Math.max(fa.length, fb.length); i++) {
    if (fa[i]) mixed.push(fa[i])
    if (fb[i]) mixed.push(fb[i])
  }
  const messages = deliver(mixed)
  assert.equal(messages.length, 2)
  const texts = messages.map((m) => decoder.decode(m.data)).sort()
  assert.deepEqual(texts, ['乙'.repeat(MAX_CHUNK), '甲'.repeat(MAX_CHUNK)].sort())
})

test('收的帧是大缓冲区的视图：拼的时候不受之后覆盖的影响', () => {
  const bytes = encoder.encode('x'.repeat(MAX_CHUNK + 10))
  const frames = encodeWsMessage(false, 5, bytes)
  const assembler = new WsAssembler()
  const shared = new Uint8Array(frames[0].byteLength)
  shared.set(frames[0])
  const first = decodeFrame(shared)
  assert.equal(assembler.push(first.kind, first.id, first.payload), null)
  shared.fill(0)
  const last = decodeFrame(frames[1])
  const message = assembler.push(last.kind, last.id, last.payload)
  assert.equal(decoder.decode(message.data), 'x'.repeat(MAX_CHUNK + 10))
})

test('连接关了丢掉没拼完的内容，下一条消息不受影响', () => {
  const assembler = new WsAssembler()
  const frames = encodeWsMessage(false, 4, encoder.encode('y'.repeat(MAX_CHUNK + 1)))
  const first = decodeFrame(frames[0])
  assembler.push(first.kind, first.id, first.payload)
  assembler.drop(4)
  const [message] = deliver(encodeWsMessage(false, 4, encoder.encode('ok')), assembler)
  assert.equal(decoder.decode(message.data), 'ok')
})

test('拼起来超过上限就放弃这条连接，不在内存里无限攒', () => {
  const assembler = new WsAssembler()
  const chunk = new Uint8Array(MAX_CHUNK)
  let result = null
  let pushed = 0
  while (result !== 'too-big') {
    result = assembler.push(FRAME.wsBinaryPart, 8, chunk)
    pushed += chunk.byteLength
    assert.ok(pushed <= MAX_WS_MESSAGE + MAX_CHUNK, '超过上限后必须报 too-big')
  }
  // 丢掉以后同一编号重新开始
  const [message] = deliver(encodeWsMessage(false, 8, encoder.encode('again')), assembler)
  assert.equal(decoder.decode(message.data), 'again')
})

test('对方是不认切段的旧版本：退回每段一帧完整消息的旧做法', () => {
  const frames = encodeWsMessage(false, 2, encoder.encode('z'.repeat(MAX_CHUNK + 5)), false)
  assert.deepEqual(
    frames.map((frame) => decodeFrame(frame).kind),
    [FRAME.wsText, FRAME.wsText]
  )
})
