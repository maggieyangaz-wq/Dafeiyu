/**
 * 回复字数，规则与 Word 的「字数」一致：
 * - 每个汉字、假名、中文（全角）标点各算 1 个字；
 * - 英文单词、数字等连续的字母数字算 1 个（don't、3.14、e-mail 各算 1 个），网址算 1 个；
 * - 空格、英文标点、Markdown 符号、表情不算。
 * 引号、破折号、省略号中英文共用，挨着中文时按中文标点算，夹在英文里时不算（撇号算单词的一部分）。
 * 统计前去掉 Markdown 里不会显示出来的部分：代码块围栏、链接和图片的地址、HTML 标签、引用角标。
 * 这个模块不依赖其他文件，单元测试可以直接用 Node 运行。
 */

/** 每个字符算 1 个字：汉字、假名、注音、中文标点与全角字符 */
const ASIAN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}、-〿・ー︐-︟︰-﹏！-￯]/u

/** 中英文共用的标点：挨着中文时算 1 个字 */
const SHARED = new Set(['“', '”', '‘', '’', '—', '…', '·', '–'])

/** 单词里的字符：各种文字的字母、数字及组合符号（汉字和假名在这之前已经算过） */
const WORD = /[\p{L}\p{N}\p{M}]/u

/** 两边都是字母数字时连成一个单词：don't、3.14、e-mail、snake_case */
const JOINERS = new Set(["'", '’', '.', '-', '_'])

const stripMarkdown = (markdown: string) =>
  markdown
    // 代码块的围栏行（含语言名），代码本身照算
    .replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*$/gm, ' ')
    // 引用角标 [citation:N]
    .replace(/\[citation:\d+\]/g, ' ')
    // 图片和链接只留显示出来的文字
    .replace(/!\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, '$1')
    .replace(/\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, '$1')
    // 链接定义 [id]: https://…
    .replace(/^[ \t]*\[[^\]\n]+\]:[ \t]+\S+.*$/gm, ' ')
    // HTML 标签与实体
    .replace(/<\/?[a-zA-Z][^<>]*>/g, ' ')
    .replace(/&(?:[a-zA-Z]+|#\d+|#x[\da-fA-F]+);/g, ' ')
    // 网址算一个单词
    .replace(/\b(?:https?|ftp):\/\/[^\s<>()[\]"'“”‘’，。；！？、]+/g, ' url ')

/** 从 index 往一个方向找第一个不是空白、也不是共用标点的字符，看它是不是中文 */
const nearAsian = (chars: string[], index: number, step: 1 | -1) => {
  for (let i = index + step; i >= 0 && i < chars.length; i += step) {
    const char = chars[i]
    if (SHARED.has(char)) {
      continue
    }
    if (/\s/u.test(char)) {
      // 隔了空白就不算挨着
      return false
    }
    return ASIAN.test(char)
  }
  return false
}

/** 统计一段 Markdown 回复的字数 */
export const countWords = (markdown: string): number => {
  const chars = Array.from(stripMarkdown(markdown))
  let count = 0
  let inWord = false
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]
    if (ASIAN.test(char)) {
      count++
      inWord = false
      continue
    }
    const next = chars[i + 1] ?? ''
    if (SHARED.has(char) && (nearAsian(chars, i, -1) || nearAsian(chars, i, 1))) {
      count++
      inWord = false
      continue
    }
    if (WORD.test(char)) {
      if (!inWord) {
        count++
        inWord = true
      }
      continue
    }
    if (inWord && JOINERS.has(char) && WORD.test(next) && !ASIAN.test(next)) {
      continue
    }
    inWord = false
  }
  return count
}
