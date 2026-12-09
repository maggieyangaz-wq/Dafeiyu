/** 中转自己的提示页（中英文），手机直接用浏览器打开中转地址、电脑不在线等情况下显示 */

const page = (title: string, zh: string, en: string, status: number) =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="robots" content="noindex">
<style>
  body { font: 16px/1.6 -apple-system, "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif; margin: 0;
         padding: 48px 24px; color: #1f2329; background: #fff; text-align: center; }
  @media (prefers-color-scheme: dark) { body { color: #e6e6e6; background: #1b1b1f; } p { color: #a0a0a8; } }
  h1 { font-size: 20px; margin: 0 0 12px; }
  p { color: #646a73; max-width: 420px; margin: 8px auto; }
</style></head><body><h1>${title}</h1><p>${zh}</p><p lang="en">${en}</p></body></html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
      },
    }
  )

export const notSignedInPage = () =>
  page(
    '大肥鱼 · 远程操控',
    '请在手机上的大肥鱼 App 里打开「DSH」模式，不能直接用浏览器访问这个地址。',
    'Open the DSH mode in the Dafeiyu app on your phone. This address cannot be used directly in a browser.',
    401
  )

export const pairInBrowserPage = () =>
  page(
    '请在大肥鱼里扫码',
    '这是电脑上大肥鱼的配对二维码。请打开手机上的大肥鱼 → 设置 → 远程操控 → 扫码配对，再扫一次。用系统相机扫码会在浏览器里打开，配对不到大肥鱼 App 里。',
    'This is a Dafeiyu pairing code. Open Dafeiyu on your phone → Settings → Remote control → Scan to pair, and scan it again there.',
    200
  )

export const pcOfflinePage = () =>
  page(
    '电脑不在线',
    '电脑可能关机、睡眠了，或者大肥鱼没有打开、远程操控没有开启。回到大肥鱼看看电脑的状态。',
    'The computer is off, asleep, or Dafeiyu is not running with remote control turned on.',
    503
  )

export const notFoundPage = () => page('Not found', '找不到这个地址。', 'Not found.', 404)
