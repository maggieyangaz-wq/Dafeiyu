import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconModeAgent16,
  IconModeChat16,
  IconModeDsh16,
  IconPanelLeftOutline16,
  IconSettingsOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { setSiderCollapsed } from '../../services/settings.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { removeSession, useChatStore } from '../../services/chat/store.js'
import { availableModes, setAppMode, startNew, useAppMode } from '../../services/appMode.js'
import { isDesktop } from '../../platform/index.js'
import type { AppMode } from '../../services/appMode.js'
import { AgentSessionList } from '../agent/AgentSessionList.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import { SiderBalance } from './SiderBalance.js'
import { SiderQuotas } from './SiderQuotas.js'
import styles from './Sider.module.css'

const MODE_ITEMS = {
  chat: { label: 'modeChat', icon: <IconModeChat16 /> },
  agent: { label: 'modeAgent', icon: <IconModeAgent16 /> },
  dsh: { label: 'modeDsh', icon: <IconModeDsh16 /> },
} as const satisfies Record<AppMode, { label: string; icon: JSX.Element }>

/** 展开的侧边栏：名称与收起按钮、开启新对话、按时间分组的会话列表、底部设置；移动端放在抽屉里，收起按钮关闭抽屉 */
export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const [now, setNow] = useState(Date.now)
  const groups = useMemo(() => groupSessions(sessions, now, t), [sessions, now, t])
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const mode = useAppMode((state) => state.mode)
  const modes = availableModes()

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  return (
    <div className={clsx(styles.sider, mobile && styles.mobile)}>
      <div className={styles.top}>
        <div className={styles.appName}>
          <img className={styles.appAvatar} src="artwork/avatar.webp" alt="" draggable={false} />
          <span>{t('appName')}</span>
        </div>
        <IconButton
          size="m"
          icon={<IconPanelLeftOutline16 />}
          tooltip={t('collapseSiderbarButton')}
          tooltipPlacement="bottom"
          onClick={() => (mobile ? closeMobileSider() : setSiderCollapsed(true))}
        />
      </div>
      <div role="tablist" className={clsx(styles.modes, modes.length > 2 && styles.modesStacked)}>
        {modes.map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={mode === item}
            className={clsx(styles.mode, mode === item && styles.modeActive)}
            onClick={() => {
              setAppMode(item)
              // 安卓和 iPhone 上边栏铺满屏幕：点 DSH 引擎直接收起边栏进入页面（对话、智能体还要在边栏里选会话，照旧）
              if (mobile && item === 'dsh' && !isDesktop()) {
                closeMobileSider()
              }
            }}
          >
            <span className={styles.modeIcon}>{MODE_ITEMS[item].icon}</span>
            <span className={styles.modeLabel}>{t(MODE_ITEMS[item].label)}</span>
          </button>
        ))}
      </div>
      {mode === 'dsh' ? null : (
        <button
          type="button"
          className={styles.newChat}
          onClick={() => {
            startNew()
            closeMobileSider()
          }}
        >
          <span className={styles.newChatIcon}>
            <NewChatIcon />
          </span>
          {t(mode === 'agent' ? 'agentNewTask' : 'newChat')}
        </button>
      )}
      <div className={styles.listWrap}>
        {mode === 'agent' ? (
          <AgentSessionList now={now} />
        ) : mode === 'dsh' ? null : (
        <div className={styles.list}>
          {groups.map((group) => (
            <div key={group.key} className={styles.section}>
              <div className={styles.sectionHeader}>{group.label}</div>
              {group.sessions.map((session) => (
                <SessionItem
                  key={session.id}
                  session={session}
                  active={session.id === activeId}
                  onDelete={() => setDeleting(session)}
                />
              ))}
            </div>
          ))}
        </div>
        )}
      </div>
      <SiderQuotas />
      <div className={styles.bottom}>
        <button type="button" className={styles.settings} onClick={() => openSettings('general')}>
          <span className={styles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.settingsLabel}>{t('settings')}</span>
        </button>
        <SiderBalance />
      </div>
      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteSessionWithFilesDescription')}
        </Modal>
      ) : null}
    </div>
  )
}

/**
 * 移动端抽屉：浮在页面上方。安卓 App 和 iPhone 网页应用上铺满整个屏幕，用顶部的收起按钮关闭；
 * Windows 窗口拉窄时保持原来的宽度，点空白区域关闭。
 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  if (!open) {
    return null
  }
  const fullScreen = !isDesktop()
  return (
    <>
      <div className={styles.drawerMask} onClick={closeMobileSider} />
      <div className={clsx(styles.drawer, fullScreen && styles.drawerFullScreen)}>
        <Sider mobile />
      </div>
    </>
  )
}
