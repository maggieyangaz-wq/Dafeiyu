type JsQr = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst' }
) => { data: string } | null

/** jsQR 是 CommonJS 包：打包工具和 TypeScript 对它的默认导出理解不同，两种都接受 */
export const loadJsQr = async (): Promise<JsQr> => {
  const loaded = (await import('jsqr')) as unknown as { default: JsQr | { default: JsQr } }
  return typeof loaded.default === 'function' ? loaded.default : loaded.default.default
}

/** 从照片里识别二维码（拍照或从相册选）；jsQR 只在用到时才加载 */
export const readQrFromFile = async (file: File): Promise<string | null> => {
  const jsQR = await loadJsQr()
  const bitmap = await loadImage(file)
  // 照片通常很大：缩到最长边 1600 像素以内，识别更快，二维码仍然足够清楚
  for (const limit of [1600, 900, 2600]) {
    const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) {
      return null
    }
    context.drawImage(bitmap, 0, 0, width, height)
    const image = context.getImageData(0, 0, width, height)
    const found = jsQR(image.data, width, height, { inversionAttempts: 'attemptBoth' })
    if (found?.data) {
      return found.data
    }
  }
  return null
}

const loadImage = async (file: File): Promise<ImageBitmap | HTMLImageElement> => {
  if (typeof createImageBitmap === 'function') {
    try {
      // 按照片的 EXIF 方向摆正
      return await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch {
      // 部分浏览器不支持这个选项：改用 <img>
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return image
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
