import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { AgentSession } from './types.js'

export type VirtualFile = { path: string; content: string; size: number; mtime: number }

interface AgentDB extends DBSchema {
  sessions: { key: string; value: AgentSession }
  files: { key: string; value: VirtualFile }
}

let dbPromise: Promise<IDBPDatabase<AgentDB>> | null = null

const db = () =>
  (dbPromise ??= openDB<AgentDB>('dafeiyu-agent', 1, {
    upgrade(database) {
      database.createObjectStore('sessions', { keyPath: 'id' })
      database.createObjectStore('files', { keyPath: 'path' })
    },
  }))

export const loadSessions = async () => (await db()).getAll('sessions')
export const saveSession = async (session: AgentSession) => {
  await (await db()).put('sessions', session)
}
export const deleteSession = async (id: string) => {
  await (await db()).delete('sessions', id)
}

export const listVirtualFiles = async () => (await db()).getAll('files')
export const getVirtualFile = async (path: string) => (await db()).get('files', path)
export const putVirtualFile = async (file: VirtualFile) => {
  await (await db()).put('files', file)
}
export const deleteVirtualFile = async (path: string) => {
  await (await db()).delete('files', path)
}
