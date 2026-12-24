/**
 * 让 `**` 加粗挨着中文标点和汉字时也能认出来，例如「**注意：**下面」「这是**“重点”**内容」。
 * CommonMark 规定：里侧是标点的 `**`，外侧必须是空格或标点；中文之间不写空格，所以这种加粗会原样露出星号。
 * 这里放宽成外侧是汉字也行，只放宽两个及以上的星号，其余规则不变。
 *
 * 移植自 DeepSeek Harness（MIT，见 THIRD_PARTY_NOTICES.md）0.3.0-rc.4 的 cjkFriendlyStrong.ts。
 */
import { attention } from 'micromark-core-commonmark'
import { unicodePunctuation } from 'micromark-util-character'
import { classifyCharacter } from 'micromark-util-classify-character'
import type { Code, Construct, Extension, State, Tokenizer } from 'micromark-util-types'

/** `*` 的字符码 */
const ASTERISK = 42
/** classifyCharacter 的返回值：标点 */
const PUNCTUATION = 2

/** 中文、日文、韩文的文字 */
const CJK =
  /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u

const isCjk = (code: Code) => code !== null && code >= 0 && CJK.test(String.fromCodePoint(code))

/** 和 micromark 的 attention 一样读完一串 `*`，只是判断能否开始、结束加粗时多认一种情况 */
const tokenize: Tokenizer = function (effects, ok) {
  const attentionMarkers = this.parser.constructs.attentionMarkers.null ?? []
  const previous = this.previous
  const before = classifyCharacter(previous)
  return start

  function start(code: Code): State | undefined {
    effects.enter('attentionSequence')
    return inside(code)
  }

  function inside(code: Code): State | undefined {
    if (code === ASTERISK) {
      effects.consume(code)
      return inside
    }
    const token = effects.exit('attentionSequence')
    const after = classifyCharacter(code)
    const strong = token.end.offset - token.start.offset >= 2
    token._open =
      !after ||
      (after === PUNCTUATION && Boolean(before)) ||
      attentionMarkers.includes(code) ||
      (strong && isCjk(previous) && unicodePunctuation(code))
    token._close =
      !before ||
      (before === PUNCTUATION && Boolean(after)) ||
      attentionMarkers.includes(previous) ||
      (strong && unicodePunctuation(previous) && isCjk(code))
    return ok(code)
  }
}

const cjkAttention: Construct = {
  name: 'cjkAttention',
  resolveAll: attention.resolveAll,
  tokenize,
}

/** micromark 语法扩展，和 gfm、math 一起传给 fromMarkdown */
export const cjkStrong = (): Extension => ({ text: { [ASTERISK]: cjkAttention } })
