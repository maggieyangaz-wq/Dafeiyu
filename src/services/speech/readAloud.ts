import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { ApiError } from '../api/client.js'
import { classifyApiError } from '../api/errors.js'
import { synthesize, TTS_SAMPLE_RATE } from '../api/speech.js'
import { useSettings } from '../settings.js'
import { segmentSpeech, type SegmentRule } from './segments.js'
import { speechText } from './speechText.js'

/**
 * 朗读：同一时间只读一条回复。
 * 正文切成约 30 秒一段，每段请求一次 TTS 的裸 PCM 流，边收边用 AudioContext 按顺序排程播放，首帧到达即出声；
 * 没播完的声音不多时才请求下一段。朗读按提交的字数计费，中途停下时后面的段不会提交，也不收费。
 * 状态：loading（在等声音）→ playing → 结束回到 idle；播到一半等下一段时回到 loading。
 */
export type ReadAloudStatus = 'idle' | 'loading' | 'playing'

type ReadAloudState = {
  /** 正在朗读的回复 id */
  messageId: string | null
  status: ReadAloudStatus
}

export const useReadAloud = create<ReadAloudState>(() => ({ messageId: null, status: 'idle' }))

/** 首帧前多缓冲一点，减少网络抖动造成的断续 */
const START_DELAY = 0.1
/** 一次最多 10,000 计费字符，汉字算 2 个，所以 5,000 个字符以内一定放得下 */
const SEGMENT_RULE: SegmentRule = { targetMs: 30_000, maxCharacters: 5_000 }
/** 没播完的声音不超过这么多秒时，请求下一段 */
const REQUEST_AHEAD = 15
/** 等声音播完时多等一点，醒来时音频时钟已经走过去了 */
const WAIT_SLACK = 0.02

let current: { controller: AbortController; context: AudioContext } | null = null

const finish = (controller: AbortController) => {
  if (current?.controller !== controller) {
    return
  }
  void current.context.close()
  current = null
  useReadAloud.setState({ messageId: null, status: 'idle' })
}

/** 停止当前朗读（发送、停止生成、切换会话等场景调用） */
export const stopReadAloud = () => {
  if (current) {
    const { controller } = current
    controller.abort()
    finish(controller)
  }
}

/** 16-bit 小端 PCM 转成 Float32；奇数字节留到下一段 */
const toFloat32 = (bytes: Uint8Array) => {
  const samples = new Float32Array(bytes.length >> 1)
  const view = new DataView(bytes.buffer, bytes.byteOffset, samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    samples[i] = view.getInt16(i * 2, true) / 0x8000
  }
  return samples
}

export const describeReadAloudError = (error: unknown): TranslationMessage | string => {
  if (error instanceof ApiError && error.kind === 'protocol') {
    return error.message
  }
  // 400 表示这段正文服务端无法合成，与其余失败区分开
  if (error instanceof ApiError && error.status === 400) {
    return { key: 'ttsUnavailable' }
  }
  switch (classifyApiError(error)) {
    case 'unauthorized':
      return { key: 'apiKeyInvalidRetry' }
    case 'insufficientBalance':
      return { key: 'insufficientBalance' }
    case 'rateLimited':
      return { key: 'rateLimited' }
    default:
      return { key: 'ttsFailed' }
  }
}

/** 按收到的顺序无缝播放裸 PCM；已排好的声音都播完时调用 onDrained */
const createPlayer = (context: AudioContext, onDrained: () => void) => {
  let last: AudioBufferSourceNode | null = null
  /** 已排好的声音在音频时钟的什么时候播完；还没有声音时是 0 */
  let end = 0
  return {
    enqueue: (samples: Float32Array<ArrayBuffer>) => {
      const buffer = context.createBuffer(1, samples.length, TTS_SAMPLE_RATE)
      buffer.copyToChannel(samples, 0)
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      source.onended = () => {
        if (source === last) {
          onDrained()
        }
      }
      last = source
      // 网络慢于播放时从当前时间续上，不补播过去的时间
      const start = Math.max(end, context.currentTime + (end ? 0 : START_DELAY))
      source.start(start)
      end = start + buffer.duration
    },
    /** 还有多少秒没播完 */
    remaining: () => Math.max(0, end - context.currentTime),
  }
}

/**
 * 开始朗读一条回复的正文（Markdown）；同一条正在朗读时调用等于停止。
 * 必须在点击事件中同步调用：AudioContext 需要用户手势才能出声。
 */
export const toggleReadAloud = (
  messageId: string,
  markdown: string,
  onError: (error: unknown) => void
) => {
  const reading = useReadAloud.getState().messageId
  stopReadAloud()
  if (reading === messageId) {
    return
  }
  const text = speechText(markdown)
  const segments = segmentSpeech(text, SEGMENT_RULE)
  if (segments.length === 0) {
    // 没有能读的文字（例如只有代码或表格），和服务端的 400 一样提示
    onError(new ApiError('http', 'no readable text', 400))
    return
  }
  const controller = new AbortController()
  const { signal } = controller
  const context = new AudioContext({ sampleRate: TTS_SAMPLE_RATE })
  current = { controller, context }
  useReadAloud.setState({ messageId, status: 'loading' })
  // 音色在开始朗读时读取，设置中切换后下一次朗读生效
  const { apiKey, ttsVoice } = useSettings.getState()

  const setStatus = (status: ReadAloudStatus) => {
    if (!signal.aborted && useReadAloud.getState().status !== status) {
      useReadAloud.setState({ status })
    }
  }

  /** 还有声音要收 */
  let receiving = true
  const player = createPlayer(context, () => {
    if (receiving) {
      setStatus('loading')
    }
  })

  /** 等到没播完的声音不超过 seconds 秒，或朗读被停止 */
  const playedDownTo = async (seconds: number) => {
    for (;;) {
      const excess = player.remaining() - seconds
      if (signal.aborted || excess <= 0) {
        return
      }
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', wake)
          resolve()
        }
        const timer = setTimeout(wake, (excess + WAIT_SLACK) * 1000)
        signal.addEventListener('abort', wake)
      })
    }
  }

  /** 请求一段并把声音排进播放队列 */
  const readSegment = async (segment: string) => {
    const stream = await synthesize(apiKey ?? '', segment, ttsVoice, signal)
    const reader = stream.getReader()
    signal.addEventListener('abort', () => void reader.cancel().catch(() => {}), { once: true })
    let rest = new Uint8Array(0)
    for (;;) {
      const { done, value } = await reader.read()
      if (done || signal.aborted) {
        return
      }
      const bytes = new Uint8Array(rest.length + value.length)
      bytes.set(rest)
      bytes.set(value, rest.length)
      const samples = toFloat32(bytes)
      rest = bytes.slice(samples.length * 2)
      if (samples.length > 0) {
        player.enqueue(samples)
        setStatus('playing')
      }
    }
  }

  void (async () => {
    let failure: { error: unknown } | undefined
    try {
      for (const { start, end } of segments) {
        await playedDownTo(REQUEST_AHEAD)
        if (signal.aborted) {
          return
        }
        await readSegment(text.slice(start, end))
      }
    } catch (error) {
      failure = { error }
    }
    receiving = false
    // 出错时也先把收到的声音播完
    await playedDownTo(0)
    if (signal.aborted) {
      return
    }
    finish(controller)
    if (failure) {
      onError(failure.error)
    }
  })()
}
