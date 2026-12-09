// iPhone 主屏幕网页应用的系统开屏图（apple-touch-startup-image）：
// iOS 只使用像素尺寸与屏幕完全一致的图片，所以按屏幕逐个生成，竖屏。
// 同一尺寸的机型共用一张图；iPad 与横屏没有系统开屏图，由网页内的开屏层显示同一张插画
// （按屏幕高度完整显示在中间，两侧是模糊背景，见 src/index.html）。

/** 屏幕的 CSS 宽高（pt）与像素比 */
export const IPHONE_SCREENS = [
  { width: 440, height: 956, ratio: 3 }, // iPhone 16 Pro Max、17 Pro Max
  { width: 420, height: 912, ratio: 3 }, // iPhone Air
  { width: 402, height: 874, ratio: 3 }, // iPhone 16 Pro、17、17 Pro
  { width: 430, height: 932, ratio: 3 }, // iPhone 14 Pro Max、15 Plus、15 Pro Max、16 Plus
  { width: 393, height: 852, ratio: 3 }, // iPhone 14 Pro、15、15 Pro、16
  { width: 428, height: 926, ratio: 3 }, // iPhone 12 Pro Max、13 Pro Max、14 Plus
  { width: 390, height: 844, ratio: 3 }, // iPhone 12、12 Pro、13、13 Pro、14、16e
  { width: 375, height: 812, ratio: 3 }, // iPhone X、XS、11 Pro、12 mini、13 mini
  { width: 414, height: 896, ratio: 3 }, // iPhone XS Max、11 Pro Max
  { width: 414, height: 896, ratio: 2 }, // iPhone XR、11
  { width: 414, height: 736, ratio: 3 }, // iPhone 6s Plus、7 Plus、8 Plus
  { width: 375, height: 667, ratio: 2 }, // iPhone SE（第 2、3 代）、8
]

export const startupImageName = ({ width, height, ratio }) =>
  `iphone-${width * ratio}x${height * ratio}.jpg`

export const startupMedia = ({ width, height, ratio }) =>
  `(device-width: ${width}px) and (device-height: ${height}px) and (-webkit-device-pixel-ratio: ${ratio}) and (orientation: portrait)`
