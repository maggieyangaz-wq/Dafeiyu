import qrcode from 'qrcode-generator'
import { useMemo } from 'react'

/** 二维码（SVG，按容器宽度缩放）：深色模块画成一条路径，四周留 4 格空白方便识别 */
export const QrCode = ({
  text,
  size = 220,
  label,
}: {
  text: string
  size?: number
  label: string
}) => {
  const { path, count } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    const modules = qr.getModuleCount()
    let d = ''
    for (let row = 0; row < modules; row++) {
      for (let col = 0; col < modules; col++) {
        if (qr.isDark(row, col)) {
          d += `M${col + 4} ${row + 4}h1v1h-1z`
        }
      }
    }
    return { path: d, count: modules + 8 }
  }, [text])
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${count} ${count}`}
      shapeRendering="crispEdges"
      style={{ background: '#fff', borderRadius: 8, maxWidth: '100%', height: 'auto' }}
    >
      <path d={path} fill="#000" />
    </svg>
  )
}
