import assert from 'node:assert/strict'
import { test } from 'node:test'
// 这个模块不依赖其他文件，Node 可以直接去掉类型后运行
import { formatBalances, formatMoney, sortBalances } from '../../src/services/balanceFormat.ts'

const info = (currency, total, toppedUp = total, granted = '0.00') => ({
  currency,
  total_balance: total,
  topped_up_balance: toppedUp,
  granted_balance: granted,
})

test('两种货币都有余额：一行显示，美元在前（与 DSH 桌面版相同）', () => {
  assert.equal(formatBalances([info('CNY', '9.16'), info('USD', '0.33')]), '$0.33 + ¥9.16')
  assert.equal(formatBalances([info('USD', '0.33'), info('CNY', '9.16')]), '$0.33 + ¥9.16')
})

test('只有一种货币有余额：只显示那一个数字', () => {
  assert.equal(formatBalances([info('CNY', '110.00'), info('USD', '0.00')]), '¥110.00')
  assert.equal(formatBalances([info('CNY', '0.00'), info('USD', '5.20')]), '$5.20')
  assert.equal(formatBalances([info('CNY', '110')]), '¥110.00')
  // 不到一分钱的零头按 0 处理
  assert.equal(formatBalances([info('CNY', '3.50'), info('USD', '0.004')]), '¥3.50')
})

test('都没有余额：显示人民币的 0，没有人民币时显示第一个币种', () => {
  assert.equal(formatBalances([info('USD', '0.00'), info('CNY', '0.00')]), '¥0.00')
  assert.equal(formatBalances([info('USD', '0')]), '$0.00')
  assert.equal(formatBalances([]), '')
})

test('充值、赠送明细用同样的规则', () => {
  const infos = [info('CNY', '19.16', '9.16', '10.00'), info('USD', '0.33', '0.33', '0.00')]
  assert.equal(formatBalances(infos, 'topped_up_balance'), '$0.33 + ¥9.16')
  assert.equal(formatBalances(infos, 'granted_balance'), '¥10.00')
  assert.equal(formatBalances(infos), '$0.33 + ¥19.16')
})

test('其他币种排在后面并写币种代码', () => {
  assert.equal(formatMoney('1.5', 'EUR'), '1.50 EUR')
  assert.deepEqual(
    sortBalances([info('EUR', '1'), info('CNY', '2'), info('USD', '3')]).map((item) => item.currency),
    ['USD', 'CNY', 'EUR']
  )
  assert.equal(formatBalances([info('EUR', '1'), info('CNY', '2')]), '¥2.00 + 1.00 EUR')
})
