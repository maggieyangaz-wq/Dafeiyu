/**
 * 把回复的 Markdown 变成要朗读的纯文字：段落、标题、引用、列表项各成一行，加粗、链接、行内代码只留文字；
 * 代码块、表格、图片、HTML、分隔线、独立公式、脚注和引用角标不读，行内公式只读 20 个字符以内的。
 * 分段请求时每段都要是完整的纯文字，不能再靠服务端去掉 Markdown。
 *
 * 移植自 DeepSeek Harness（MIT，见 THIRD_PARTY_NOTICES.md）0.3.0-rc.4 的 read-aloud/speech-text.ts，多去掉了引用角标。
 */
import type { Nodes, Parents, Root } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'

/** 行内公式超过这么多字符就不读 */
const INLINE_MATH_LIMIT = 20
/**
 * 公式：`\[…\]` 和一对 `$$` 之间的独立公式，`\(…\)` 和同一行两个 `$` 之间的行内公式。单个 `$` 时，开头的后面、
 * 结尾的前面不能是空白，结尾的后面不能是数字，所以 `$20` 这样的价格还是普通文字。中间那项吃掉其他转义的字符，
 * `\$` 就不算公式符号（不用 `(?<!…)`：iOS 16.3 及以前不认，整个页面会打不开）。
 */
const FORMULA =
  /\\\[[\s\S]+?\\\]|\\\(([\s\S]+?)\\\)|\\[\s\S]|\$\$[\s\S]+?\$\$|\$(?!\s)([^$\n]*?[^$\s])\$(?!\d)/g
/** 英文标点，Markdown 里前面加反斜杠就按原样显示 */
const PUNCTUATION = /[!-/:-@[-`{-~]/g

const parse = (markdown: string): Root =>
  fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })

/** 原文里的代码和 HTML 部分，按先后顺序；里面的 `$` 不是公式 */
const literalRanges = (node: Nodes): [number, number][] => {
  if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    return start === undefined || end === undefined ? [] : [[start, end]]
  }
  return 'children' in node ? node.children.flatMap((child) => literalRanges(child)) : []
}

/** 留下来的短公式里的标点都转义，免得被当成 Markdown */
const spokenFormula = (match: string, parenthesized?: string, dollars?: string) => {
  const inline = (parenthesized ?? dollars)?.trim()
  if (inline !== undefined) {
    return inline.length <= INLINE_MATH_LIMIT ? inline.replace(PUNCTUATION, '\\$&') : ''
  }
  // 两个字符的是转义，照原样留给 Markdown
  return match.length === 2 ? match : ''
}

const withoutFormulas = (markdown: string) => {
  let result = ''
  let at = 0
  for (const [start, end] of literalRanges(parse(markdown))) {
    result += markdown.slice(at, start).replace(FORMULA, spokenFormula) + markdown.slice(start, end)
    at = end
  }
  return result + markdown.slice(at).replace(FORMULA, spokenFormula)
}

const children = (node: Parents): string => node.children.map(spoken).join('')

const spoken = (node: Nodes): string => {
  switch (node.type) {
    // 段落里的换行只是空格，不停顿；没配上对的加粗、删除线符号不读
    case 'text':
      return node.value.replace(/\s*\n\s*/g, ' ').replace(/\*\*|__|~~/g, '')
    case 'inlineCode':
      return node.value
    case 'break':
      return '\n'
    case 'paragraph':
    case 'heading':
      return `${children(node)}\n`
    case 'root':
    case 'blockquote':
    case 'list':
    case 'listItem':
    case 'emphasis':
    case 'strong':
    case 'delete':
    case 'link':
    case 'linkReference':
      return children(node)
    default:
      return ''
  }
}

/** 要朗读的文字，每段一行；没有能读的内容时是空字符串 */
export const speechText = (markdown: string): string =>
  spoken(parse(withoutFormulas(markdown.replace(/\[citation:\d+\]/g, ''))))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
