import assert from 'node:assert/strict'
import { test } from 'node:test'
import './lib/ts-imports.mjs'

const { toMdAst } = await import('../../src/services/markdown/parse.ts')

/** 把解析结果写成一行：加粗写成 <b>…</b>，行内公式写成 ⟦…⟧，独立公式写成 ⟦⟦…⟧⟧ */
const flat = (node) => {
  switch (node.type) {
    case 'strong':
      return `<b>${node.children.map(flat).join('')}</b>`
    case 'emphasis':
      return `<i>${node.children.map(flat).join('')}</i>`
    case 'inlineMath':
      return `⟦${node.value}⟧`
    case 'math':
      return `⟦⟦${node.value}⟧⟧`
    case 'inlineCode':
      return `\`${node.value}\``
    default:
      return node.value ?? (node.children ?? []).map(flat).join('')
  }
}
const render = (markdown) => flat(toMdAst(markdown, { sources: undefined, disableLink: false }))
/** 解析后和原文一样：没有公式、没有加粗 */
const same = (markdown) => assert.equal(render(markdown), markdown)

test('美元价格不当成公式，$ 号照常显示', () => {
  same('新款卖 $999，旧款卖 $599，便宜了 $400。')
  same('API 价格从 $0.15 涨到 $0.3 每百万 token。')
  same('价格是$5，另一款是$10')
  same('It costs $5 and $10 today.')
  same('Between $5-$10 each, or US$5 and CA$7.')
  same('套餐 A 每月 $20，\n套餐 B 每月 $35。')
  same('只有一个 $ 符号。')
  assert.equal(render('| 新款 | 旧款 |\n| --- | --- |\n| $999 | $599 |'), '新款旧款$999$599')
  assert.equal(render('- 新款 $999\n- 旧款 $599'), '新款 $999旧款 $599')
  assert.equal(render('价格 \\$5 和 \\$10'), '价格 $5 和 $10')
  assert.equal(render('运行 `echo $HOME` 和 `echo $PATH`'), '运行 `echo $HOME` 和 `echo $PATH`')
})

test('公式照常渲染，和价格写在一起也能分清', () => {
  assert.equal(render('勾股定理 $a^2+b^2=c^2$ 成立'), '勾股定理 ⟦a^2+b^2=c^2⟧ 成立')
  assert.equal(render('设$x$和$y$为正数，$x>y$。'), '设⟦x⟧和⟦y⟧为正数，⟦x>y⟧。')
  assert.equal(render('$速度=\\frac{路程}{时间}$'), '⟦速度=\\frac{路程}{时间}⟧')
  assert.equal(render('卖 $5，公式是 $x+1$。'), '卖 $5，公式是 ⟦x+1⟧。')
  assert.equal(render('公式是 $x+1$，卖 $5。'), '公式是 ⟦x+1⟧，卖 $5。')
  assert.equal(render('> 引用里的 $x$\n> 和 $y$'), '引用里的 ⟦x⟧\n和 ⟦y⟧')
  assert.equal(render('用 \\(x\\) 表示'), '用 ⟦x⟧ 表示')
  assert.equal(render('行内 $$x$$ 公式'), '行内 ⟦x⟧ 公式')
  assert.equal(render('$$\nE = mc^2\n$$'), '⟦⟦E = mc^2⟧⟧')
  assert.equal(render('\\[\nE = mc^2\n\\]'), '⟦⟦E = mc^2⟧⟧')
  // 生成到一半的独立公式照旧边写边渲染
  assert.equal(render('$$\nE = m'), '⟦⟦E = m⟧⟧')
})

test('加粗挨着中文标点时不露出星号', () => {
  assert.equal(render('**注意：**下面是价格'), '<b>注意：</b>下面是价格')
  assert.equal(render('这是**“重点”**内容'), '这是<b>“重点”</b>内容')
  assert.equal(render('这本书叫**《红楼梦》**，作者是曹雪芹'), '这本书叫<b>《红楼梦》</b>，作者是曹雪芹')
  assert.equal(render('用**加粗（bold）**吧'), '用<b>加粗（bold）</b>吧')
  assert.equal(render('新款**$999**起，旧款**$599**起'), '新款<b>$999</b>起，旧款<b>$599</b>起')
  assert.equal(render('**一、**甲，**二、**乙'), '<b>一、</b>甲，<b>二、</b>乙')
  assert.equal(render('***重点：***内容'), '<i><b>重点：</b></i>内容')
})

test('其他加粗、斜体和星号照旧', () => {
  assert.equal(render('这很**重要**，*强调*一下'), '这很<b>重要</b>，<i>强调</i>一下')
  assert.equal(render('**Note:** see below'), '<b>Note:</b> see below')
  assert.equal(render('2 * 3 * 4 和 2 ** 3'), '2 * 3 * 4 和 2 ** 3')
  assert.equal(render('未闭合的 **标记'), '未闭合的 **标记')
  assert.equal(render('`**注意：**下面`'), '`**注意：**下面`')
  assert.equal(render('__注意：__ 下面'), '<b>注意：</b> 下面')
})
