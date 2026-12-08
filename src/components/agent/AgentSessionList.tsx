import clsx from 'clsx'
import { memo, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  deleteAgentSession,
  renameAgentSession,
  selectAgentSession,
  useAgentStore,
} from '../../agent/store.js'
import type { AgentSessionSummary } from '../../agent/types.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { Button } from '../base/Button.js'
import { IconEditOutline16, IconEllipsisOutline16, IconTrashOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { Modal } from '../base/Modal.js'
import { closeMobileSider } from '../sider/mobileSiderState.js'
import siderStyles from '../sider/Sider.module.css'
import styles from '../sider/SessionItem.module.css'

const AgentSessionItem = memo(function AgentSessionItem({
  session,
  active,
  onDelete,
}: {
  session: AgentSessionSummary
  active: boolean
  onDelete: () => void
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const title = session.title || t('agentUntitled')
  if (editing) {
    const finish = (value: string) => {
      setEditing(false)
      if (value.trim() && value.trim() !== title) {
        renameAgentSession(session.id, value)
      }
    }
    return (
      <input
        className={styles.renameInput}
        defaultValue={title}
        autoFocus
        onFocus={(event) => event.target.select()}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            finish(event.currentTarget.value)
          } else if (event.key === 'Escape') {
            setEditing(false)
          }
        }}
      />
    )
  }
  return (
    <div
      className={clsx(styles.item, active && styles.active)}
      onClick={() => {
        selectAgentSession(session.id)
        closeMobileSider()
      }}
    >
      <div className={styles.title}>{title}</div>
      <div className={styles.action} onClick={(event) => event.stopPropagation()}>
        <Menu
          options={[
            {
              key: 'rename',
              label: t('agentRename'),
              icon: <IconEditOutline16 />,
              onSelect: () => setEditing(true),
            },
            {
              key: 'delete',
              label: t('delete'),
              icon: <IconTrashOutline16 />,
              danger: true,
              onSelect: onDelete,
            },
          ]}
        >
          {({ toggle }) => (
            <IconButton icon={<IconEllipsisOutline16 />} aria-label={t('more')} onClick={toggle} />
          )}
        </Menu>
      </div>
    </div>
  )
})

/** 侧边栏中的智能体任务列表，按时间分组 */
export const AgentSessionList = ({ now }: { now: number }) => {
  const t = useTranslate()
  const sessions = useAgentStore((state) => state.sessions)
  const activeId = useAgentStore((state) => state.activeId)
  const groups = useMemo(() => groupSessions(sessions, now, t), [sessions, now, t])
  const [deleting, setDeleting] = useState<AgentSessionSummary | null>(null)
  return (
    <div className={siderStyles.list}>
      {groups.map((group) => (
        <div key={group.key} className={siderStyles.section}>
          <div className={siderStyles.sectionHeader}>{group.label}</div>
          {group.sessions.map((session) => (
            <AgentSessionItem
              key={session.id}
              session={session}
              active={session.id === activeId}
              onDelete={() => setDeleting(session)}
            />
          ))}
        </div>
      ))}
      {deleting ? (
        <Modal
          title={t('agentDeleteTask')}
          onClose={() => setDeleting(null)}
          footer={
            <>
              <Button variant="outlined" onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  void deleteAgentSession(deleting.id)
                  setDeleting(null)
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('agentDeleteTaskConfirm')}
        </Modal>
      ) : null}
    </div>
  )
}
