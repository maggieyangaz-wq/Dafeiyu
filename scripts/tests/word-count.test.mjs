import assert from 'node:assert/strict'
import { test } from 'node:test'
// 这个模块不依赖其他文件，Node 可以直接去掉类型后运行
import { countWords } from '../../src/services/wordCount.ts'

test('中文：每个汉字和中文标点各算 1 个字，空白不算', () => {
  assert.equal(countWords('你好，大肥鱼！'), 7)
  assert.equal(countWords('第一段。\n\n  第二段。'), 8)
  assert.equal(countWords(''), 0)
  assert.equal(countWords('   \n\t'), 0)
})

test('英文按单词算，英文标点不算', () => {
  assert.equal(countWords('Hello, world!'), 2)
  assert.equal(countWords("Don't stop. It's 3.14 or e-mail snake_case."), 7)
  assert.equal(countWords('Don’t stop'), 2)
})

test('中英混排：汉字逐个算，英文单词和数字各算 1 个', () => {
  assert.equal(countWords('我用 DeepSeek V4 Pro 写了 2026 年的计划。'), 13)
  assert.equal(countWords('2024年'), 2)
})

test('中英共用的引号、破折号、省略号：挨着中文算字，在英文里不算', () => {
  assert.equal(countWords('他说：“好的。”'), 8)
  assert.equal(countWords('等等……'), 4)
  assert.equal(countWords('大肥鱼——跨平台'), 8)
  assert.equal(countWords('He said “yes” — and left…'), 5)
})

test('Markdown 符号、链接地址、代码围栏、HTML 标签、引用角标不算', () => {
  assert.equal(countWords('# 标题\n\n- **加粗** 和 *斜体*\n> 引用'), 9)
  assert.equal(countWords('看[官网](https://example.com/a(1) "标题")和![图](a.png)'), 5)
  assert.equal(countWords('```python\nprint(1)\n```'), 2)
  assert.equal(countWords('第一行<br>第二行&nbsp;'), 6)
  assert.equal(countWords('大肥鱼是助手。[citation:1][citation:2]'), 7)
  assert.equal(countWords('| 列 | 值 |\n| --- | --- |\n| 甲 | 1 |'), 4)
})

test('网址算 1 个单词', () => {
  assert.equal(countWords('详见 https://api-docs.deepseek.com/guides/latest_reminder?x=1 。'), 4)
})

test('日文假名逐个算，韩文按词算，表情不算', () => {
  assert.equal(countWords('こんにちは'), 5)
  assert.equal(countWords('안녕하세요 세계'), 2)
  assert.equal(countWords('好的👍'), 2)
})
