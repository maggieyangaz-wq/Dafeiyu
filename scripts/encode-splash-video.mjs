// 压缩动态开屏视频（需要电脑上装有 ffmpeg）：
//   node scripts/encode-splash-video.mjs <竖版.mp4> <横版.mp4>
// 原片是 1080×1920 与 1920×1080、5 秒、30 帧、首尾相接可以循环播放、没有声音
// （小鲸鱼女仆_App配图套装 里的 mobile/splash.mp4 与 windows/splash.mp4）。
//
// 产物（提交到仓库，三端共用）：
//   public/artwork/splash.mp4            竖屏：手机、iPad 竖屏
//   public/artwork/splash-landscape.mp4  横屏：iPad 横屏、Windows、电脑浏览器
// H.264（iPhone、安卓 WebView、Windows 版、各浏览器都能硬件解码），去掉音轨，moov 放在文件开头。
// 第一帧要与静态开屏图 public/artwork/splash.webp、splash-landscape.webp 一致（见 scripts/render-artwork.mjs），
// 视频开始播放时画面才不会跳。
import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ROOT } from './lib/version.mjs'

const [portrait, landscape] = process.argv.slice(2)
if (!portrait || !landscape) {
  console.error('用法：node scripts/encode-splash-video.mjs <竖版.mp4> <横版.mp4>')
  process.exit(1)
}

for (const [source, target] of [
  [portrait, 'public/artwork/splash.mp4'],
  [landscape, 'public/artwork/splash-landscape.mp4'],
]) {
  const output = join(ROOT, target)
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-i',
      resolve(source),
      '-an',
      '-c:v',
      'libx264',
      '-preset',
      'veryslow',
      '-crf',
      '24',
      '-profile:v',
      'high',
      '-level',
      '4.1',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      output,
    ],
    { stdio: 'inherit' }
  )
  console.log(`${target} (${Math.round(statSync(output).size / 1024)} KB)`)
}
