import { useEffect } from 'react'
import { useTranslate } from '../i18n/index.js'
import { useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import {
  closeSettings,
  ensureApiKey,
  openSettings,
} from '../components/settings/settingsDialogState.js'
import { getDesktopApi } from '../platform/index.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { bindBalanceRefresh, refreshBalance } from '../services/balance.js'
import { bindQuotaRefresh, refreshQuotas } from '../services/quota/store.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import { AgentView } from '../components/agent/AgentView.js'
import { DshPanel } from '../components/dsh/DshPanel.js'
import { setAppMode, useAppMode } from '../services/appMode.js'
import { initAgent } from '../agent/store.js'
import { usePwaUpdate, applyPwaUpdate } from '../pwa/register.js'
import { hideSplash } from './splash.js'
import styles from './App.module.css'

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  // 移动端侧边栏以独立抽屉管理开合状态
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const mode = useAppMode((state) => state.mode)
  const pwaUpdateReady = usePwaUpdate((state) => state.updateReady)
  // Windows：DSH 页面一直挂着，内嵌的工作台切到别的模式再回来不会重新加载
  const desktop = Boolean(getDesktopApi())

  usePreventPageScroll(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])
  // 账户余额：启动、更换 API Key、回到前台时刷新；每次对话回复结束后也刷新
  useEffect(bindBalanceRefresh, [])
  // 其他平台额度：启动、回到前台时、开着时每 5 分钟刷新；从 DSH 回来时也刷新（可能在 DSH 里加了模型、用掉了额度）
  useEffect(bindQuotaRefresh, [])
  useEffect(
    () =>
      useAppMode.subscribe((state, previous) => {
        if (previous.mode === 'dsh' && state.mode !== 'dsh') {
          void refreshQuotas({ auto: true })
        }
      }),
    []
  )
  useEffect(
    () =>
      useChatStore.subscribe((state, previous) => {
        if (Object.keys(previous.streaming).some((id) => !Object.hasOwn(state.streaming, id))) {
          void refreshBalance({ auto: true })
        }
      }),
    []
  )

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  // 会话列表读好（或读取失败、在其他模式下）后收起开屏插画
  useEffect(() => {
    if (ready || initError || mode !== 'chat') {
      hideSplash()
    }
  }, [ready, initError, mode])

  // 托盘菜单「远程操控设置…」「打开 DSH 工作台」；Mac 菜单栏「设置…」（⌘,）
  useEffect(
    () =>
      getDesktopApi()?.onNavigate?.((target) => {
        if (target === 'dsh') {
          closeSettings()
          setAppMode('dsh')
        } else if (target === 'settings') {
          openSettings('general')
        } else {
          openSettings('remote')
        }
      }),
    []
  )

  useEffect(() => {
    void initAgent()
    void initChat()
    // 首次打开先在设置里输入 API Key
    ensureApiKey()
  }, [])

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        {isMobile ? <MobileSider /> : siderCollapsed ? null : <Sider />}
        <main className={styles.main}>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          {pwaUpdateReady ? (
            <div className={styles.saveError} role="status">
              <span>{t('pwaUpdateToast')}</span>
              <Button variant="outlined" size="s" onClick={applyPwaUpdate}>
                {t('aboutPwaReload')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {siderCollapsed ? <CollapsedSider /> : null}
            {mode === 'agent' ? (
              <AgentView />
            ) : mode === 'dsh' ? (
              desktop ? null : (
                <DshPanel />
              )
            ) : !ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                <div className={styles.loadingState} role="status" aria-live="polite">
                  {(!ready ? initError : sessionLoadError) ? null : (
                    <img
                      className={styles.loadingArt}
                      src="artwork/waiting.webp"
                      alt=""
                      draggable={false}
                    />
                  )}
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : session ? (
              <SessionView
                session={session}
                streaming={streaming}
                siderCollapsed={siderCollapsed}
              />
            ) : (
              <Welcome />
            )}
            {desktop ? <DshPanel hidden={mode !== 'dsh'} /> : null}
          </div>
        </main>
        <SearchPanel />
      </div>
      <SettingsDialog />
      <Toast />
    </>
  )
}
