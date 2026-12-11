import assert from 'node:assert/strict'
import { test } from 'node:test'
// 这个模块不依赖其他文件，Node 可以直接去掉类型后运行
import {
  isValidReminder,
  modelAcceptsReminder,
  normalizeReminder,
  toReminderPlatform,
} from '../../src/services/chat/reminderFormat.ts'

test('平台名只会是 App 或 Web', () => {
  assert.equal(toReminderPlatform('windows', false), 'App')
  assert.equal(toReminderPlatform('mac', false), 'App')
  assert.equal(toReminderPlatform('android', false), 'App')
  assert.equal(toReminderPlatform('ios', true), 'App')
  assert.equal(toReminderPlatform('ios', false), 'Web')
  assert.equal(toReminderPlatform('web', false), 'Web')
  assert.equal(toReminderPlatform('web', true), 'App')
})

test('格式检查与官方文档一致', () => {
  assert.ok(isValidReminder('2026-11-09,Monday,Singapore,Web,English'))
  assert.ok(isValidReminder('2026-12-08,星期二,,App,中文'))
  assert.ok(isValidReminder('2026-12-08,Tuesday,Seoul, Korea,App,English'))
  for (const platform of ['iOS', 'Windows', 'Android', 'Mobile']) {
    assert.equal(isValidReminder(`2026-12-08,星期二,,${platform},中文`), false, platform)
  }
})

test('旧版本存下的快照发送前改正平台名', () => {
  assert.equal(normalizeReminder('2026-12-08,Tuesday,,iOS,English'), '2026-12-08,Tuesday,,App,English')
  assert.equal(normalizeReminder('2026-12-01,星期一,北京,Windows,中文'), '2026-12-01,星期一,北京,App,中文')
  assert.equal(normalizeReminder('2026-12-01,星期一,,Android,中文'), '2026-12-01,星期一,,App,中文')
  assert.equal(normalizeReminder('2026-12-01,Monday,Seoul, Korea,iOS,English'), '2026-12-01,Monday,Seoul, Korea,App,English')
  assert.equal(normalizeReminder('2026-12-01,星期一,,Web,中文'), '2026-12-01,星期一,,Web,中文')
  for (const platform of ['iOS', 'Windows', 'Android']) {
    assert.ok(isValidReminder(normalizeReminder(`2026-12-08,星期二,,${platform},中文`)))
  }
})

test('只有 deepseek-flash 带 latest_reminder', () => {
  assert.equal(modelAcceptsReminder('deepseek-flash'), true)
  assert.equal(modelAcceptsReminder('deepseek-v4-pro'), false)
})
