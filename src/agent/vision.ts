import { streamAgentMessage } from './api.js'
import type { AgentModel } from './types.js'

/** 看图结果的长度上限，避免一张图占满主模型的上下文 */
const MAX_TOKENS = 4_000

const SYSTEM = '你是「大肥鱼」的看图助手，负责把图片内容完整、准确地转述给另一个不能看图的模型。'

const prompt = (name: string, question: string) =>
  [
    `请仔细查看这张图片（文件名：${name}），完整描述其中的内容，供另一个不能看图的模型使用：`,
    '- 逐字转写图片里的所有文字，保留原文语言、换行和层级；',
    '- 表格还原为 Markdown 表格；图表写出类型、坐标轴、数据和趋势；',
    '- 界面截图说明界面结构、控件和状态；代码截图原样转写代码；',
    '- 照片或插画描述主体、场景、颜色、位置关系等细节。',
    '只描述看到的内容，不要回答用户的问题，也不要推测图片以外的信息。默认用中文描述。',
    '',
    `用户这次的要求（帮助你判断重点）：${question.trim() || '（没有文字说明）'}`,
  ].join('\n')

/** 用支持图片的模型识别一张图片（按 Files API 的 file_id 引用），返回文字描述 */
export const describeImage = async (
  apiKey: string,
  model: AgentModel,
  fileId: string,
  name: string,
  question: string,
  signal: AbortSignal
): Promise<string> => {
  let text = ''
  for await (const event of streamAgentMessage(
    apiKey,
    {
      model,
      effort: 'off',
      maxTokens: MAX_TOKENS,
      system: SYSTEM,
      tools: [],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'file', file_id: fileId } },
            { type: 'text', text: prompt(name, question) },
          ],
        },
      ],
    },
    signal
  )) {
    if (event.type === 'text_delta') {
      text += event.text
    }
  }
  return text.trim()
}
