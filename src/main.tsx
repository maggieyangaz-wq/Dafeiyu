import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { preventZoom } from './app/viewport.js'
import { ensureKatex } from './services/markdown/katex.js'
import './app/theme.css'
import './app/global.css'
import { registerServiceWorker } from './pwa/register.js'

declare global {
  interface Window {
    __DAFEIYU_UNSUPPORTED__?: boolean
  }
}

// index.html 已检测到内核过旧时保留提示页，不再渲染应用
if (!window.__DAFEIYU_UNSUPPORTED__) {
  ensureKatex()
  setupTheme()
  preventZoom()
  registerServiceWorker()
  createRoot(document.getElementById('root') as HTMLElement).render(<App />)
  document.documentElement.dataset.dafeiyuVersion = __APP_VERSION__
}
