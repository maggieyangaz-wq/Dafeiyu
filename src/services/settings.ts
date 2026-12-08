import { create } from 'zustand'
import type { TtsVoice } from './api/speech.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

/**
 * 备用看图模型：主模型不能看图（DeepSeek V4 Pro）时，先由它识别图片内容再交给主模型；
 * off 表示不使用。目前 DeepSeek 只有 deepseek-flash 支持图片输入。
 */
export type VisionModel = 'deepseek-flash' | 'off'

/** 本机设置，存 localStorage：API Key、语言、主题、朗读音色、深度思考与智能搜索开关、侧边栏收起状态、备用看图模型 */
type Settings = {
  apiKey: string | null
  locale: Locale
  themePreference: ThemePreference
  ttsVoice: TtsVoice
  thinking: boolean
  search: boolean
  siderCollapsed: boolean
  visionModel: VisionModel
}

const KEYS = {
  apiKey: 'dafeiyu:api-key',
  locale: 'dafeiyu:locale',
  /** 已取消的位置设置，启动时清除旧值 */
  location: 'dafeiyu:location',
  themePreference: 'dafeiyu:theme-preference',
  ttsVoice: 'dafeiyu:tts-voice',
  thinking: 'dafeiyu:thinking',
  search: 'dafeiyu:search',
  siderCollapsed: 'dafeiyu:sider-collapsed',
  visionModel: 'dafeiyu:vision-model',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  // 大肥鱼默认中文界面；只有系统语言是英文时才默认英文
  const language = typeof navigator === 'undefined' ? 'zh' : navigator.language.toLowerCase()
  return language.startsWith('en') ? 'en-US' : 'zh-CN'
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

// 位置设置已取消，清掉以前保存的位置
write(KEYS.location, null)

export const useSettings = create<Settings>(() => ({
  apiKey: read(KEYS.apiKey),
  locale: initialLocale(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  thinking: read(KEYS.thinking) === 'true',
  search: read(KEYS.search) === 'true',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  // 默认使用 DeepSeek Flash 看图
  visionModel: read(KEYS.visionModel) === 'off' ? 'off' : 'deepseek-flash',
}))

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

export const setApiKey = (apiKey: string | null) => {
  write(KEYS.apiKey, apiKey)
  useSettings.setState({ apiKey })
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}

export const setVisionModel = (visionModel: VisionModel) => {
  write(KEYS.visionModel, visionModel)
  useSettings.setState({ visionModel })
}
