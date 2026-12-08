import { create } from 'zustand'
import type { TranslationMessage } from '../i18n/index.js'
import {
  cancelUpload,
  isImage,
  resolveMimeType,
  uploadAttachment,
  validateFiles,
  type UploadTask,
} from '../services/attachments.js'
import { prepareDraftMessage, type DraftAttachment } from '../services/chat/drafts.js'
import { createId } from '../utils/id.js'

/**
 * 智能体输入框的草稿：文字与附件。附件选中即开始上传（与对话共用上传队列与校验规则），
 * 全部上传成功后才能发送。草稿只在本次页面内存中。
 */
type AgentDraft = { text: string; attachments: DraftAttachment[] }

export const useAgentDraft = create<AgentDraft>(() => ({ text: '', attachments: [] }))

export const setAgentDraftText = (text: string) => useAgentDraft.setState({ text })

const upload = (attachment: DraftAttachment, apiKey: string) => {
  // 上传任务负责记录错误，附件卡片展示失败与重试入口
  void uploadAttachment(
    apiKey,
    attachment.id,
    attachment.file,
    attachment.file.name,
    attachment.isImage
  ).catch(() => {})
}

/** 整批校验（格式、大小、数量）通过后才加入草稿并开始上传 */
export const addAgentDraftFiles = (files: File[], apiKey: string): TranslationMessage | null => {
  if (files.length === 0) {
    return null
  }
  const error = validateFiles(files, useAgentDraft.getState().attachments.length)
  if (error) {
    return error
  }
  const added = files.map(
    (file): DraftAttachment => ({ id: createId(), file, isImage: isImage(resolveMimeType(file)) })
  )
  useAgentDraft.setState((state) => ({ attachments: [...state.attachments, ...added] }))
  added.forEach((attachment) => upload(attachment, apiKey))
  return null
}

export const retryAgentDraftFile = (id: string, apiKey: string) => {
  const attachment = useAgentDraft.getState().attachments.find((item) => item.id === id)
  if (attachment) {
    upload(attachment, apiKey)
  }
}

export const removeAgentDraftFile = (id: string) => {
  cancelUpload(id)
  useAgentDraft.setState((state) => ({
    attachments: state.attachments.filter((item) => item.id !== id),
  }))
}

/** 有文字或附件，且附件全部上传成功时返回要发送的内容 */
export const prepareAgentDraft = (tasks: Record<string, UploadTask>) =>
  prepareDraftMessage(useAgentDraft.getState(), tasks)

/** 发送后清空；原件与 serverId 已交给任务，上传完成态保留 */
export const clearAgentDraft = () => useAgentDraft.setState({ text: '', attachments: [] })
