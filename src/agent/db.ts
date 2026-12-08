import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { AgentSession } from './types.js'

export type VirtualFile = { path: string; content: string; size: number; mtime: number }

/** 任务附件原件，按附件 id 存储 */
export type AgentStoredFile = { id: string; blob: Blob }

interface AgentDB extends DBSchema {
  sessions: { key: string; value: AgentSession }
  files: { key: string; value: VirtualFile }
  attachments: { key: string; value: AgentStoredFile }
}

let dbPromise: Promise<IDBPDatabase<AgentDB>> | null = null

const db = () =>
  (dbPromise ??= openDB<AgentDB>('dafeiyu-agent', 2, {
    upgrade(database) {
      // 版本 1 已有 sessions / files；版本 2 新增附件原件
      if (!database.objectStoreNames.contains('sessions')) {
        database.createObjectStore('sessions', { keyPath: 'id' })
      }
      if (!database.objectStoreNames.contains('files')) {
        database.createObjectStore('files', { keyPath: 'path' })
      }
      if (!database.objectStoreNames.contains('attachments')) {
        database.createObjectStore('attachments', { keyPath: 'id' })
      }
    },
  }).catch((error: unknown) => {
    dbPromise = null
    throw error
  }))

const attachmentIds = (session: AgentSession | undefined) =>
  (session?.turns ?? []).flatMap((turn) => (turn.files ?? []).map((file) => file.id))

export const loadSessions = async () => (await db()).getAll('sessions')
export const saveSession = async (session: AgentSession) => {
  await (await db()).put('sessions', session)
}
/** 删除任务记录及其附件原件；工作区文件保留 */
export const deleteSession = async (id: string) => {
  const tx = (await db()).transaction(['sessions', 'attachments'], 'readwrite')
  const session = await tx.objectStore('sessions').get(id)
  await Promise.all([
    tx.objectStore('sessions').delete(id),
    ...attachmentIds(session).map((fileId) => tx.objectStore('attachments').delete(fileId)),
    tx.done,
  ])
}

export const saveAttachments = async (files: AgentStoredFile[]) => {
  if (files.length === 0) {
    return
  }
  const tx = (await db()).transaction('attachments', 'readwrite')
  await Promise.all([...files.map((file) => tx.store.put(file)), tx.done])
}
export const loadAttachment = async (id: string): Promise<Blob | undefined> =>
  (await (await db()).get('attachments', id))?.blob

export const listVirtualFiles = async () => (await db()).getAll('files')
export const getVirtualFile = async (path: string) => (await db()).get('files', path)
export const putVirtualFile = async (file: VirtualFile) => {
  await (await db()).put('files', file)
}
export const deleteVirtualFile = async (path: string) => {
  await (await db()).delete('files', path)
}
