/**
 * 朗读分段：估算文字读出来有多长，切成一段一段，每段单独请求一次合成。
 * 朗读按提交的字数计费，所以边听边请求下一段，中途停下时后面的段不会提交。
 *
 * 移植自 DeepSeek Harness（MIT，见 THIRD_PARTY_NOTICES.md）0.3.0-rc.4 的 read-aloud/segments.ts，规则和数值相同。
 * 这个模块不依赖其他文件，单元测试可以直接用 Node 运行。
 */

/** 句末的标点，换行也算 */
const STRONG_MARKS = '。！？；.!?;\n'
/** 句中的停顿 */
const WEAK_MARKS = '，,'
/** 没有停顿标点的一长串文字，每满这么多字符切开 */
const UNIT_CAP = 100
/** 能读出来的字符：文字和数字 */
const READABLE = /[\p{L}\p{N}]/u
/** 汉字、假名、谚文：一个字一个音节 */
const IDEOGRAPHIC = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\u{20000}-\u{3FFFF}]/u

/** 朗读文字里的一段：[start, end)，按 UTF-16 下标 */
export type TextRange = { start: number; end: number }

export type SegmentRule = {
  /** 估算读到这么久（毫秒）后，在下一个句末切开 */
  targetMs: number
  /** 一段最多多少个字符（UTF-16） */
  maxCharacters: number
}

type Unit = TextRange & {
  ms: number
  /** 结尾：strong 句末，weak 逗号或空格，hard 在一长串文字中间切开 */
  tail: 'strong' | 'weak' | 'hard'
  readable: boolean
}

/** 标点读出来有没有停顿：3.14、a,b 里后面直接跟字母数字的半角标点没有 */
const pauses = (mark: string, next: string | undefined) => {
  if (!STRONG_MARKS.includes(mark) && !WEAK_MARKS.includes(mark)) {
    return false
  }
  return mark === '\n' || mark.charCodeAt(0) > 0x7f || next === undefined || !/[A-Za-z0-9]/.test(next)
}

const weight = (char: string, next: string | undefined) => {
  if (READABLE.test(char)) {
    return IDEOGRAPHIC.test(char) || /\p{N}/u.test(char) ? 200 : 70
  }
  if (char === '、' || char === '：') {
    return 150
  }
  if (!pauses(char, next)) {
    return 0
  }
  return STRONG_MARKS.includes(char) ? 300 : 150
}

/** 估算读完要多少毫秒：汉字、数字 200，其他字母 70，句末 300，句中停顿 150 */
export const speechEstimateMs = (text: string): number => {
  const chars = Array.from(text)
  return chars.reduce((total, char, index) => total + weight(char, chars[index + 1]), 0)
}

/** 在每个停顿标点后面切开 */
const clauses = (text: string): TextRange[] => {
  const ranges: TextRange[] = []
  const chars = Array.from(text)
  let start = 0
  let offset = 0
  for (const [index, char] of chars.entries()) {
    offset += char.length
    if (pauses(char, chars[index + 1])) {
      ranges.push({ start, end: offset })
      start = offset
    }
  }
  if (start < text.length) {
    ranges.push({ start, end: text.length })
  }
  return ranges
}

/** 太长的一句再切：优先在空格后面，没有空格就在满 cap 个字符处（不拆开代理对） */
const capped = (text: string, clause: TextRange, cap: number): TextRange[] => {
  const ranges: TextRange[] = []
  let start = clause.start
  while (clause.end - start > cap) {
    let end = start + cap
    const space = text.lastIndexOf(' ', end - 1)
    if (space > start) {
      end = space + 1
    } else if (end - 1 > start && (text.charCodeAt(end) & 0xfc00) === 0xdc00) {
      end -= 1
    }
    ranges.push({ start, end })
    start = end
  }
  ranges.push({ start, end: clause.end })
  return ranges
}

const toUnit = (text: string, range: TextRange): Unit => {
  const slice = text.slice(range.start, range.end)
  const last = slice.slice(-1)
  return {
    ...range,
    ms: speechEstimateMs(slice),
    tail: STRONG_MARKS.includes(last)
      ? 'strong'
      : WEAK_MARKS.includes(last) || last === ' '
        ? 'weak'
        : 'hard',
    readable: READABLE.test(slice),
  }
}

/**
 * 切成一段一段：估算到 targetMs 后在句末切开，到 1.5 倍时在逗号或空格处也切，到 2 倍时哪里都切；
 * 剩下的不超过目标的一半时并进前一段。段的前后和段之间没有文字、数字的部分不属于任何一段；没有能读的文字时返回空。
 */
export const segmentSpeech = (text: string, rule: SegmentRule): TextRange[] => {
  const cap = Math.min(UNIT_CAP, rule.maxCharacters)
  const units = clauses(text)
    .flatMap((clause) => capped(text, clause, cap))
    .map((range) => toUnit(text, range))
  const total = units.reduce((sum, unit) => sum + unit.ms, 0)
  const lastReadable = units.findLastIndex((unit) => unit.readable)
  const segments: TextRange[] = []
  let start = 0
  let end = 0
  let ms = 0
  let spent = 0
  let readable = false
  for (const [index, unit] of units.entries()) {
    spent += unit.ms
    if (!readable && !unit.readable) {
      start = unit.end
      continue
    }
    readable = true
    ms += unit.ms
    if (unit.readable) {
      end = unit.end
    }
    // 最后一段停在最后一个能读的地方，所以后面还有能读的文字时才切
    if (index >= lastReadable) {
      continue
    }
    const full = units[index + 1].end - start > rule.maxCharacters
    const due =
      ms >= rule.targetMs &&
      total - spent > rule.targetMs / 2 &&
      (unit.tail === 'strong' || ms >= rule.targetMs * (unit.tail === 'weak' ? 1.5 : 2))
    if (full || due) {
      segments.push({ start, end: unit.end })
      start = unit.end
      ms = 0
      readable = false
    }
  }
  if (readable) {
    segments.push({ start, end })
  }
  return segments
}
