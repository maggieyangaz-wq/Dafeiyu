// 朗读：正文变成纯文字、按估算时长切段。规则和用例来自 DeepSeek Harness 0.3.0-rc.4。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import './lib/ts-imports.mjs'

const { segmentSpeech, speechEstimateMs } = await import('../../src/services/speech/segments.ts')
const { speechText } = await import('../../src/services/speech/speechText.ts')

const spoken = (markdown, expected) => assert.equal(speechText(markdown), expected)
const slices = (text, targetMs, maxCharacters) =>
  segmentSpeech(text, { targetMs, maxCharacters }).map(({ start, end }) => text.slice(start, end))
const lengths = (text, targetMs, maxCharacters) =>
  slices(text, targetMs, maxCharacters).map((part) => part.length)

test('标题、段落、引用、列表项各成一行，行内格式只留文字', () => {
  spoken('# 标题\n\n第一段。\n\n> 引用的话\n\n- 甲\n- 乙\n\n1. 丙\n', '标题\n第一段。\n引用的话\n甲\n乙\n丙')
  spoken(
    '运行 `pnpm test`，见 [文档](https://example.com)，这很 **重要**、*强调*、~~删除~~。',
    '运行 pnpm test，见 文档，这很 重要、强调、删除。'
  )
  spoken('**注意：**下面是价格', '注意：下面是价格')
  spoken('未闭合的 **标记 和 __init__ 以及 ~~波浪', '未闭合的 标记 和 init 以及 波浪')
  spoken('第一行\n第二行', '第一行 第二行')
  spoken('第一行  \n第二行', '第一行\n第二行')
})

test('代码块、表格、图片、HTML、独立公式、脚注和引用角标不读', () => {
  const markdown = [
    '开头。',
    '```sh\nrm -rf build\n```',
    '| 列 | 值 |\n| --- | --- |\n| a | 1 |',
    '![图](a.png)',
    '<details>隐藏</details>',
    '---',
    '$$\nE = mc^2\n$$',
    '\\[\nE = mc^2\n\\]',
    '结尾[^1]。',
    '[^1]: 脚注内容',
  ].join('\n\n')
  spoken(markdown, '开头。\n结尾。')
  spoken('今天多云[citation:1][citation:2]，适合出门[citation:3]。', '今天多云，适合出门。')
  spoken('```ts\nconst a = 1\n```', '')
  spoken('\n\n', '')
})

test('短的行内公式照读，长的跳过', () => {
  spoken('质能方程 $E = mc^2$ 很短。', '质能方程 E = mc^2 很短。')
  spoken('用 \\(x_1\\) 和 \\( x_2 \\) 表示', '用 x_1 和 x_2 表示')
  spoken('这个$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$很长。', '这个很长。')
  spoken('这个\\(\\int_0^1 x^2 \\, dx = \\frac{1}{3}\\)很长。', '这个很长。')
  spoken('下标 $a_1 * b_2 * c_3$ 照读。', '下标 a_1 * b_2 * c_3 照读。')
})

test('价格和代码里的 $ 照读，不当成公式', () => {
  spoken('套餐 A 每月 $20，套餐 B 每月 $35。', '套餐 A 每月 $20，套餐 B 每月 $35。')
  spoken('Between $5-$10 each, or US$5 and CA$7.', 'Between $5-$10 each, or US$5 and CA$7.')
  spoken('It costs $5 and the formula $x$ shows it.', 'It costs $5 and the formula x shows it.')
  spoken('```sh\necho $A $B\n```\n\n价格是 \\$5 和 \\$10。', '价格是 $5 和 $10。')
  spoken('运行 `echo $HOME $PATH` 即可。', '运行 echo $HOME $PATH 即可。')
  spoken('写成 $ x + y $ 时照原样读。', '写成 $ x + y $ 时照原样读。')
})

test('估算时长：汉字、数字、字母和停顿各算各的', () => {
  assert.equal(speechEstimateMs('你好。'), 700)
  assert.equal(speechEstimateMs('abc'), 210)
  assert.equal(speechEstimateMs('3.14'), 600)
  assert.equal(speechEstimateMs('a,b'), 140)
  assert.equal(speechEstimateMs('a, b.'), 590)
  assert.equal(speechEstimateMs('甲、乙：丙，丁\n'), 1550)
  assert.equal(speechEstimateMs('😀 — *'), 0)
})

test('短文字是一段，没有能读的文字时没有段', () => {
  assert.deepEqual(slices('', 1000, 100), [])
  assert.deepEqual(slices('……\n——', 1000, 100), [])
  assert.deepEqual(slices('你好。再见。', 1000, 100), ['你好。再见。'])
})

test('满目标时长后在句末切开，剩下很短时并进前一段', () => {
  assert.deepEqual(lengths('甲乙。'.repeat(6), 1000, 100), [6, 6, 6])
  assert.deepEqual(lengths('甲乙。'.repeat(3), 1300, 100), [6, 3])
  assert.deepEqual(lengths('甲乙。'.repeat(3), 1400, 100), [9])
})

test('一直没有句末时，在逗号、空格或文字中间切开', () => {
  assert.deepEqual(lengths('甲乙，'.repeat(8), 1000, 100), [9, 9, 6])
  assert.deepEqual(lengths('word '.repeat(50), 3000, 1000), [100, 100, 50])
  assert.deepEqual(lengths('甲'.repeat(300), 5000, 1000), [100, 100, 100])
})

test('每段都不超过字数上限，不拆开一个字', () => {
  assert.deepEqual(lengths('甲乙。'.repeat(100), 1e9, 150), [150, 150])
  assert.deepEqual(lengths('甲'.repeat(25), 1e9, 10), [10, 10, 5])
  const parts = slices(`a${'𠀀'.repeat(60)}`, 1000, 1000)
  assert.deepEqual(parts.map((part) => part.length), [99, 22])
  assert.ok(parts.every((part) => part.isWellFormed()))
})

test('按朗读的设置切段：正文一个字不少，每段不超过一次请求的上限', () => {
  const text = speechText(
    Array.from({ length: 400 }, (_, i) => `第${i}段：大肥鱼会把这句话读给你听，然后接着读下一句。`).join('\n\n')
  )
  const parts = slices(text, 30_000, 5_000)
  assert.ok(text.length > 10_000 && parts.length > 10)
  // 段和段之间的换行不属于任何一段
  assert.equal(parts.join('').replaceAll('\n', ''), text.replaceAll('\n', ''))
  assert.ok(parts.every((part) => part.length <= 5_000 && speechEstimateMs(part) < 45_000))
})
