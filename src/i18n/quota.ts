/**
 * 其他平台（第三方模型）额度的界面文案。
 * 不依赖其他文件：额度显示格式（services/quota/format.ts）的单元测试直接用它
 */
export const zhQuota = {
  quotaProviderMoonshot: 'Kimi',
  quotaProviderSiliconflow: '硅基流动',
  quotaProviderStepfun: '阶跃星辰',
  quotaProviderOpenrouter: 'OpenRouter',
  quotaProviderZhipu: '智谱 GLM',
  quotaProviderZhipuIntl: 'Z.ai GLM',
  quotaProviderKimiCode: 'Kimi Code',
  quotaProviderMinimax: 'MiniMax',

  quotaChoiceMoonshotCn: 'Kimi 开放平台（国内站）',
  quotaChoiceMoonshotIntl: 'Kimi 开放平台（国际站）',
  quotaChoiceSiliconflowCn: '硅基流动',
  quotaChoiceStepfunCn: '阶跃星辰（国内站）',
  quotaChoiceStepfunIntl: '阶跃星辰（国际站）',
  quotaChoiceOpenrouter: 'OpenRouter',
  quotaChoiceZhipuCn: '智谱 GLM Coding Plan（国内站）',
  quotaChoiceZhipuIntl: 'Z.ai GLM Coding Plan（国际站）',
  quotaChoiceKimiCodeCn: 'Kimi Code 会员',
  quotaChoiceKimiCodeIntl: 'Kimi Code 会员（国际站）',
  quotaChoiceMinimaxCn: 'MiniMax Token Plan（国内站）',
  quotaChoiceMinimaxIntl: 'MiniMax Token Plan（国际站）',

  quotaWindowHours: '{count} 小时',
  quotaWindowDays: '{count} 天',
  quotaWindowWeek: '本周',
  quotaWindowWeeks: '{count} 周',
  quotaWindowMonth: '本月',
  quotaWindowMonths: '{count} 个月',
  quotaWindowCycle: '总额度',
  quotaWindowShort: '{window} {percent}%',
  quotaWindowDetail: '{window}剩 {percent}%',
  quotaWindowReset: '{window}剩 {percent}%（{time} 重置）',
  quotaPlanLevel: '套餐 {plan}',

  quotaPartCash: '现金 {amount}',
  quotaPartVoucher: '代金券 {amount}',
  quotaPartTopUp: '充值 {amount}',
  quotaPartGranted: '赠送 {amount}',
  quotaSpendUsed: '已用 {amount}',
  quotaSpendRemaining: '剩 {amount}',
  quotaSpendDetailLimit: '这把 Key 已用 {used}，限额 {limit}，还剩 {remaining}',
  quotaSpendDetailNoLimit: '这把 Key 已用 {used}，没有设限额',

  quotaLoading: '正在查询…',
  quotaFailedShort: '查询失败',
  quotaInvalidKeyShort: 'Key 无效',
  quotaInvalidKey: 'Key 无效或已过期',
  quotaNoPlan: '这把 Key 查不了额度。编程套餐要用套餐专用的 Key，按量付费的 Key 查不了套餐额度',
  quotaUnsupported: '这个平台已经不提供额度查询',
  quotaNetwork: '连不上这个平台，请检查网络',
  quotaFailed: '查询失败：{message}',
  quotaFromDsh: '来自 DSH 里的「{name}」',
  quotaRefresh: '点一下刷新',
  quotaSiderLabel: '其他平台额度',
  quotaUpdated: '{time} 更新',
  quotaUpdatedPc: '电脑「{pc}」{time} 更新',

  quotaSettingTitle: '其他平台额度',
  quotaSettingDescDesktop:
    '自动显示 DSH 里已添加的第三方模型的余额或编程套餐额度，大肥鱼开着时每 5 分钟更新一次（只在托盘里时也会）。在 DSH 的「设置 → 模型」里添加或删除模型。',
  quotaSettingDescRemote:
    '显示电脑「{pc}」上 DSH 里第三方模型的额度，由电脑上的大肥鱼查好同步过来，电脑开着时每 5 分钟更新。',
  quotaSettingDescUnpaired:
    '在「远程操控」里和电脑配对后，这里和侧边栏会显示电脑上 DSH 里第三方模型的额度。',
  quotaSettingSupported:
    '支持 Kimi 开放平台、硅基流动、阶跃星辰、OpenRouter，以及智谱 GLM、Kimi Code、MiniMax 的编程套餐。',
  quotaSettingEmpty: 'DSH 里还没有添加能查额度的第三方模型。',
  quotaSettingEmptyRemote:
    '电脑上还没有同步过额度：电脑上的大肥鱼要更新到 1.12.0 以上，并且 DSH 里添加了能查额度的第三方模型。',
}

export const enQuota = {
  quotaProviderMoonshot: 'Kimi',
  quotaProviderSiliconflow: 'SiliconFlow',
  quotaProviderStepfun: 'StepFun',
  quotaProviderOpenrouter: 'OpenRouter',
  quotaProviderZhipu: 'Zhipu GLM',
  quotaProviderZhipuIntl: 'Z.ai GLM',
  quotaProviderKimiCode: 'Kimi Code',
  quotaProviderMinimax: 'MiniMax',

  quotaChoiceMoonshotCn: 'Kimi Platform (China)',
  quotaChoiceMoonshotIntl: 'Kimi Platform (international)',
  quotaChoiceSiliconflowCn: 'SiliconFlow (China)',
  quotaChoiceStepfunCn: 'StepFun (China)',
  quotaChoiceStepfunIntl: 'StepFun (international)',
  quotaChoiceOpenrouter: 'OpenRouter',
  quotaChoiceZhipuCn: 'Zhipu GLM Coding Plan (China)',
  quotaChoiceZhipuIntl: 'Z.ai GLM Coding Plan (international)',
  quotaChoiceKimiCodeCn: 'Kimi Code membership',
  quotaChoiceKimiCodeIntl: 'Kimi Code membership (international)',
  quotaChoiceMinimaxCn: 'MiniMax Token Plan (China)',
  quotaChoiceMinimaxIntl: 'MiniMax Token Plan (international)',

  quotaWindowHours: '{count}h',
  quotaWindowDays: '{count}d',
  quotaWindowWeek: 'Week',
  quotaWindowWeeks: '{count} weeks',
  quotaWindowMonth: 'Month',
  quotaWindowMonths: '{count} months',
  quotaWindowCycle: 'Total',
  quotaWindowShort: '{window} {percent}%',
  quotaWindowDetail: '{window}: {percent}% left',
  quotaWindowReset: '{window}: {percent}% left (resets {time})',
  quotaPlanLevel: 'Plan {plan}',

  quotaPartCash: 'cash {amount}',
  quotaPartVoucher: 'vouchers {amount}',
  quotaPartTopUp: 'topped up {amount}',
  quotaPartGranted: 'granted {amount}',
  quotaSpendUsed: '{amount} used',
  quotaSpendRemaining: '{amount} left',
  quotaSpendDetailLimit: 'This key used {used} of its {limit} limit, {remaining} left',
  quotaSpendDetailNoLimit: 'This key used {used}, no limit set',

  quotaLoading: 'Checking…',
  quotaFailedShort: 'Failed',
  quotaInvalidKeyShort: 'Invalid key',
  quotaInvalidKey: 'The key is invalid or expired',
  quotaNoPlan:
    'This key has no quota to show. Coding plans need the plan key; pay-as-you-go keys cannot read plan quotas',
  quotaUnsupported: 'This platform no longer offers a quota API',
  quotaNetwork: 'Could not reach this platform. Check your network',
  quotaFailed: 'Could not check: {message}',
  quotaFromDsh: 'From “{name}” in DSH',
  quotaRefresh: 'Click to refresh',
  quotaSiderLabel: 'Other platforms',
  quotaUpdated: 'Updated {time}',
  quotaUpdatedPc: 'Updated by “{pc}” at {time}',

  quotaSettingTitle: 'Other platform quotas',
  quotaSettingDescDesktop:
    'Shows the balance or coding plan quota of third-party models added in DSH, updated every 5 minutes while Dafeiyu runs (also from the tray). Add or remove models in DSH: Settings → Models.',
  quotaSettingDescRemote:
    'Shows the quotas of third-party models in DSH on “{pc}”. Dafeiyu on that computer checks them and syncs them here every 5 minutes while it is on.',
  quotaSettingDescUnpaired:
    'Pair with your computer in Remote control to see the quotas of third-party models in its DSH here and in the sidebar.',
  quotaSettingSupported:
    'Supports Kimi Platform, SiliconFlow, StepFun, OpenRouter, and the coding plans of Zhipu GLM, Kimi Code and MiniMax.',
  quotaSettingEmpty: 'No third-party model with a quota API has been added in DSH yet.',
  quotaSettingEmptyRemote:
    'Nothing synced yet: Dafeiyu on the computer needs version 1.12.0 or later, and DSH needs a third-party model with a quota API.',
} satisfies Record<keyof typeof zhQuota, string>

export type QuotaTranslationKey = keyof typeof zhQuota
