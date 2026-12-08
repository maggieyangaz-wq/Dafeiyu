import { create } from 'zustand'
import { newAgentSession } from '../agent/store.js'
import { getDesktopApi } from '../platform/index.js'
import { newChat } from './chat/store.js'

/** 顶层模式：对话（chat-demo 的完整对话体验）、智能体（工具式 agent）、DSH 引擎（仅 Windows） */
export type AppMode = 'chat' | 'agent' | 'dsh'

const KEY = 'dafeiyu:app-mode'

const initial = (): AppMode => {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved === 'agent' || (saved === 'dsh' && getDesktopApi())) {
      return saved
    }
  } catch {
    // 忽略
  }
  return 'chat'
}

export const useAppMode = create(() => ({ mode: initial() }))

export const setAppMode = (mode: AppMode) => {
  try {
    localStorage.setItem(KEY, mode)
  } catch {
    // 忽略
  }
  useAppMode.setState({ mode })
}

export const availableModes = (): AppMode[] =>
  getDesktopApi() ? ['chat', 'agent', 'dsh'] : ['chat', 'agent']

/** 「新建」按钮：对话模式开启新对话，智能体模式新建任务 */
export const startNew = () => {
  const { mode } = useAppMode.getState()
  if (mode === 'agent') {
    newAgentSession()
  } else {
    if (mode === 'dsh') {
      setAppMode('chat')
    }
    newChat()
  }
}
