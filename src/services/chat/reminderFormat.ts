/**
 * latest_reminder 的格式规则（https://api-docs.deepseek.com/guides/latest_reminder/）：
 * `<日期>,<星期>,<位置>,<平台>,<语言>`，平台只能是 App 或 Web，位置可以为空、也可以含逗号。
 * 这个文件不依赖其他模块，方便单元测试直接导入。
 */

export type ReminderPlatform = 'App' | 'Web'

/** 运行平台到平台名：Windows、Mac、安卓和添加到主屏幕的 Web App 算 App，在浏览器里打开的算 Web */
export const toReminderPlatform = (kind: string, standalone: boolean): ReminderPlatform =>
  kind === 'windows' || kind === 'mac' || kind === 'android' || standalone ? 'App' : 'Web'

/** 只接受这些模型；deepseek-v4-pro 收到 latest_reminder 会直接报 400 */
export const REMINDER_MODELS: readonly string[] = ['deepseek-flash']

export const modelAcceptsReminder = (model: string) => REMINDER_MODELS.includes(model)

/** 与服务端相同的格式检查：位置可以含逗号，所以平台和语言按末尾两项取 */
export const isValidReminder = (reminder: string): boolean =>
  /^\d{4}-\d{2}-\d{2},[^,]+,.*,(App|Web),[^,]+$/.test(reminder)

/**
 * 旧版本存下的快照把平台写成了 Windows / Android / iOS，服务端会拒绝整个请求。
 * 发送前把平台一项改成 App，老对话可以继续聊；其他内容原样保留。
 */
export const normalizeReminder = (reminder: string): string => {
  const parts = reminder.split(',')
  if (parts.length < 5) {
    return reminder
  }
  const index = parts.length - 2
  if (parts[index] === 'App' || parts[index] === 'Web') {
    return reminder
  }
  parts[index] = 'App'
  return parts.join(',')
}
