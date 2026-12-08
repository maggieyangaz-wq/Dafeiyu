import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { bumpFilesVersion, useAgentStore } from '../../agent/store.js'
import { MAX_FILE_BYTES, openWorkspace, type WorkspaceEntry } from '../../agent/workspace.js'
import { Button } from '../base/Button.js'
import { IconDownloadOutline16, IconRefreshOutline16, IconTrashOutline16, IconUploadOutline14 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import styles from './Agent.module.css'

const formatSize = (size: number) =>
  size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`

const download = (name: string, content: string) => {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name.split('/').pop() || 'file.txt'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 工作区文件：浏览、查看、上传、下载与删除 */
export const FilesPanel = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  const workspaceRef = useAgentStore((state) => state.workspace)
  const filesVersion = useAgentStore((state) => state.filesVersion)
  const [entries, setEntries] = useState<WorkspaceEntry[] | null>(null)
  const [error, setError] = useState('')
  const [viewing, setViewing] = useState<{ path: string; content: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const workspace = openWorkspace(workspaceRef)

  useEffect(() => {
    let cancelled = false
    setError('')
    openWorkspace(workspaceRef)
      .list('', true)
      .then((list) => {
        if (!cancelled) {
          setEntries(list.filter((entry) => entry.type === 'file'))
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setEntries([])
          setError(reason instanceof Error ? reason.message : String(reason))
        }
      })
    return () => {
      cancelled = true
    }
  }, [workspaceRef, filesVersion])

  const upload = async (files: FileList | null) => {
    for (const file of Array.from(files ?? [])) {
      if (file.size > MAX_FILE_BYTES) {
        showToast(t('agentFilesTooLarge', { name: file.name }))
        continue
      }
      const buffer = await file.arrayBuffer()
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      } catch {
        showToast(t('agentFilesBinary', { name: file.name }))
        continue
      }
      await workspace.write(file.name, text)
    }
    bumpFilesVersion()
  }

  return (
    <Modal title={t('agentFiles')} closable onClose={onClose} className={styles.filesDialog}>
      {workspaceRef.kind === 'local' ? (
        <div className={styles.filesHint}>{t('agentFilesLocalHint', { path: workspaceRef.path })}</div>
      ) : null}
      <div className={styles.filesActions}>
        <Button size="s" variant="outlined" onClick={() => inputRef.current?.click()}>
          <IconUploadOutline14 /> {t('agentFilesUpload')}
        </Button>
        <IconButton icon={<IconRefreshOutline16 />} tooltip={t('agentFilesRefresh')} onClick={bumpFilesVersion} />
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            void upload(event.target.files)
            event.target.value = ''
          }}
        />
      </div>
      {error ? <div className={clsx(styles.note, styles.noteError)}>{error}</div> : null}
      {viewing ? (
        <div className={styles.fileView}>
          <div className={styles.fileViewHeader}>
            <Button size="s" variant="outlined" onClick={() => setViewing(null)}>
              ←
            </Button>
            <code className={styles.toolSummary}>{viewing.path}</code>
            <IconButton
              icon={<IconDownloadOutline16 />}
              tooltip={t('agentFilesDownload')}
              onClick={() => download(viewing.path, viewing.content)}
            />
          </div>
          <pre className={clsx(styles.pre, styles.fileContent)}>{viewing.content}</pre>
        </div>
      ) : entries && entries.length === 0 && !error ? (
        <div className={styles.filesEmpty}>{t('agentFilesEmpty')}</div>
      ) : (
        <ul className={styles.fileList}>
          {(entries ?? []).map((entry) => (
            <li key={entry.path} className={styles.fileItem}>
              <button
                type="button"
                className={styles.fileName}
                onClick={() => {
                  void workspace
                    .read(entry.path)
                    .then((content) => setViewing({ path: entry.path, content }))
                    .catch((reason: unknown) => showToast(String(reason)))
                }}
              >
                {entry.path}
              </button>
              <span className={styles.fileSize}>{formatSize(entry.size)}</span>
              <IconButton
                icon={<IconDownloadOutline16 />}
                tooltip={t('agentFilesDownload')}
                onClick={() => {
                  void workspace.read(entry.path).then((content) => download(entry.path, content))
                }}
              />
              {workspaceRef.kind === 'virtual' ? (
                <IconButton
                  icon={<IconTrashOutline16 />}
                  tooltip={t('delete')}
                  onClick={() => {
                    void workspace.remove(entry.path).then(bumpFilesVersion)
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
