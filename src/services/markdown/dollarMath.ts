/**
 * 公式语法：在 micromark-extension-llm-math 上加一条规则，不把美元价格当成公式。
 * 原来只要一段里有两个 `$` 就当成一对公式符号，「新款卖 $999，旧款卖 $599」会丢掉 `$`，中间的字变成公式。
 *
 * 规则和 DeepSeek Harness（0.3.0-rc.4）一样：单个 `$` 前面不能是字母、数字、反引号或反斜杠，
 * 后面第一个没有转义的 `$` 就是结尾，它后面也不能是这些字符；不符合时这个 `$` 当成普通文字。
 * `$$…$$`、`\(…\)`、`\[…\]` 不受影响。
 */
import { math } from 'micromark-extension-llm-math'
import type { Construct, Extension, Tokenizer } from 'micromark-util-types'

/** `$` 的字符码 */
const DOLLAR = 36

/** `$` 外侧是这些字符时不是公式：价格的数字、`US$5` 的字母、代码的反引号、反斜杠 */
const barred = (char: string | undefined) => char !== undefined && /[A-Za-z0-9`\\]/.test(char)

/** source 里 index 处的单个 `$` 能不能开始一个行内公式 */
export const opensInlineMath = (source: string, index: number): boolean => {
  if (barred(source[index - 1])) {
    return false
  }
  for (let i = index + 1; i < source.length; i++) {
    const char = source[i]
    if (char === '\\') {
      // 转义的字符不会是结尾
      i++
    } else if (char === '\n' && /^[ \t]*(?:\r?\n|$)/.test(source.slice(i + 1, i + 200))) {
      // 空行：这一段结束了
      return false
    } else if (char === '$') {
      if (source[i + 1] === '$' || !source.slice(index + 1, i).trim()) {
        return false
      }
      // 行尾的反斜杠是换行，不是 TeX 命令
      return /^\\(?:\r?\n|$)/.test(source.slice(i + 1, i + 4)) || !barred(source[i + 1])
    }
  }
  return false
}

/** micromark 语法扩展；source 是这次要解析的原文，用来往后找结尾的 `$` */
export const dollarMath = (source: string): Extension => {
  // micromark 会去掉开头的 BOM，位置从它后面算起
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
  const extension = math({ singleDollarTextMath: true })
  const inline = extension.text?.[DOLLAR] as Construct
  const tokenize: Tokenizer = function (effects, ok, nok) {
    const { offset } = this.now()
    const start = inline.tokenize.call(this, effects, ok, nok)
    return (code) =>
      text[offset + 1] === '$' || opensInlineMath(text, offset) ? start(code) : nok(code)
  }
  return { ...extension, text: { ...extension.text, [DOLLAR]: { ...inline, tokenize } } }
}
