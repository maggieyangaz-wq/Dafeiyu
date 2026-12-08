import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './Welcome.module.css'

/**
 * 新对话：问候语 + 输入框。
 * 桌面端居中，问候语写在小鲸鱼女仆横幅左侧的留白里；移动端输入框吸底，上方是插画卡片和问候语
 */
export const Welcome = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const greeting = <div className={styles.greeting}>{t('welcomeMessageChat250808')}</div>
  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      <div className={styles.welcome}>
        {isMobile ? (
          <div className={styles.intro}>
            <img className={styles.card} src="artwork/home-card.webp" alt="" draggable={false} />
            {greeting}
          </div>
        ) : (
          <div
            className={styles.banner}
            style={{ backgroundImage: 'url(artwork/welcome.webp)' }}
            data-testid="welcome-banner"
          >
            {greeting}
          </div>
        )}
        <ChatInput sessionId={null} />
        {isMobile ? <div className={styles.caveat}>{t('contentCaveat')}</div> : null}
      </div>
    </div>
  )
}
