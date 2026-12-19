import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  DesktopApi,
  DshEvent,
  DshQuotaSnapshot,
  NavigateTarget,
  RemoteEvent,
  UpdateDownloadProgress,
} from '../../src/platform/desktopApi.js'

const invoke = <T>(channel: string, ...args: unknown[]) =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

/** 暴露给页面的桌面能力，类型见 src/platform/desktopApi.ts */
const api: DesktopApi = {
  platform: process.platform,
  getInfo: () => invoke('dfy:info'),
  openExternal: (url) => invoke('dfy:open-external', url),
  onNavigate: (listener) => {
    const handler = (_event: unknown, target: NavigateTarget) => listener(target)
    ipcRenderer.on('dfy:navigate', handler)
    return () => {
      ipcRenderer.removeListener('dfy:navigate', handler)
    }
  },
  update: {
    pick: () => invoke('dfy:update:pick'),
    inspect: (path) => invoke('dfy:update:inspect', path),
    apply: (path) => invoke('dfy:update:apply', path),
    pathForFile: (file) => webUtils.getPathForFile(file),
    check: () => invoke('dfy:update:check'),
    download: () => invoke('dfy:update:download'),
    cancelDownload: () => invoke('dfy:update:cancel-download'),
    onProgress: (listener) => {
      const handler = (_event: unknown, payload: UpdateDownloadProgress) => listener(payload)
      ipcRenderer.on('dfy:update:progress', handler)
      return () => {
        ipcRenderer.removeListener('dfy:update:progress', handler)
      }
    },
  },
  dsh: {
    status: () => invoke('dfy:dsh:status'),
    install: (options) => invoke('dfy:dsh:install', options),
    uninstall: () => invoke('dfy:dsh:uninstall'),
    checkUpdate: (registry) => invoke('dfy:dsh:check-update', registry),
    update: (options) => invoke('dfy:dsh:update', options),
    start: (options) => invoke('dfy:dsh:start', options),
    stop: () => invoke('dfy:dsh:stop'),
    openInBrowser: () => invoke('dfy:dsh:open-browser'),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: DshEvent) => listener(payload)
      ipcRenderer.on('dfy:dsh:event', handler)
      return () => {
        ipcRenderer.removeListener('dfy:dsh:event', handler)
      }
    },
    engine: () => invoke('dfy:dsh:engine'),
    detect: () => invoke('dfy:dsh:detect'),
    pickExisting: () => invoke('dfy:dsh:pick-existing'),
    useExisting: (root, removeDownloaded) => invoke('dfy:dsh:use-existing', root, removeDownloaded),
    useDownloaded: () => invoke('dfy:dsh:use-downloaded'),
    pickFolder: () => invoke('dfy:dsh:pick-folder'),
    planDefaultFolder: () => invoke('dfy:dsh:plan-default-folder'),
    setFolder: (target, removeOld) => invoke('dfy:dsh:set-folder', target, removeOld),
  },
  dataDir: {
    info: () => invoke('dfy:data:info'),
    pick: () => invoke('dfy:data:pick'),
    planDefault: () => invoke('dfy:data:plan-default'),
    apply: (target, locale) => invoke('dfy:data:apply', target, locale),
    open: () => invoke('dfy:data:open'),
  },
  remote: {
    info: () => invoke('dfy:remote:info'),
    register: (relay, key) => invoke('dfy:remote:register', relay, key),
    setEnabled: (enabled) => invoke('dfy:remote:set-enabled', enabled),
    pairOffer: () => invoke('dfy:remote:pair-offer'),
    revoke: (deviceId) => invoke('dfy:remote:revoke', deviceId),
    revokeAll: () => invoke('dfy:remote:revoke-all'),
    rename: (name) => invoke('dfy:remote:rename', name),
    forget: () => invoke('dfy:remote:forget'),
    setOptions: (options) => invoke('dfy:remote:set-options', options),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: RemoteEvent) => listener(payload)
      ipcRenderer.on('dfy:remote:event', handler)
      return () => {
        ipcRenderer.removeListener('dfy:remote:event', handler)
      }
    },
  },
  quota: {
    snapshot: () => invoke('dfy:quota:snapshot'),
    refresh: () => invoke('dfy:quota:refresh'),
    onChange: (listener) => {
      const handler = (_event: unknown, snapshot: DshQuotaSnapshot) => listener(snapshot)
      ipcRenderer.on('dfy:quota:changed', handler)
      return () => {
        ipcRenderer.removeListener('dfy:quota:changed', handler)
      }
    },
  },
  background: {
    info: () => invoke('dfy:background:info'),
    set: (options) => invoke('dfy:background:set', options),
  },
  workspace: {
    pick: () => invoke('dfy:ws:pick'),
    list: (root, dir) => invoke('dfy:ws:list', root, dir),
    read: (root, path) => invoke('dfy:ws:read', root, path),
    write: (root, path, content) => invoke('dfy:ws:write', root, path, content),
    remove: (root, path) => invoke('dfy:ws:remove', root, path),
    run: (root, command, timeoutMs) => invoke('dfy:ws:run', root, command, timeoutMs),
  },
}

contextBridge.exposeInMainWorld('dafeiyuDesktop', api)
