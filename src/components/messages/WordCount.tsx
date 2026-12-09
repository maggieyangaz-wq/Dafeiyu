import { memo, useMemo } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { countWords } from '../../services/wordCount.js'
import styles from './WordCount.module.css'

/** 回复末尾的字数，对话和智能体共用；生成时随文字实时更新，没有字时不显示 */
export const WordCount = memo(function WordCount({ text }: { text: string }) {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const count = useMemo(() => countWords(text), [text])
  if (count === 0) {
    return null
  }
  return (
    <div className={styles.wordCount} data-testid="reply-word-count">
      {t(count === 1 ? 'replyWordCountOne' : 'replyWordCount', {
        count: count.toLocaleString(locale),
      })}
    </div>
  )
})
