import { useRef, type InputHTMLAttributes, type RefObject } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { getPlatform } from '../../platform/index.js'
import { ACCEPT, withImageExt } from '../../services/attachments.js'
import { IconButton } from '../base/IconButton.js'
import {
  IconCameraOutline16,
  IconFolderOutline16,
  IconPaperclipOutline16,
  IconPhotoOutline16,
} from '../base/icons.js'
import { Menu } from '../base/Menu.js'

/**
 * 输入框的回形针按钮，对话和智能体共用。
 * 安卓系统对一个文件选择框只会直接打开文件管理器，所以先弹出「拍照 / 照片 / 文件」三选一，
 * 各自对应一个文件选择框：拍照带 capture 交给相机，照片只收图片（应用壳里换成系统照片选择器），
 * 文件和其他平台一样。iPhone 的 Safari 自己会弹出这三个选项，Windows 和电脑浏览器直接选文件。
 */
export const AttachButton = ({
  disabled,
  canOpen,
  onFiles,
}: {
  disabled?: boolean
  /** 打开前的检查（例如还没填 API Key 时先打开设置），返回 false 不打开 */
  canOpen: () => boolean
  onFiles: (files: File[]) => void
}) => {
  const t = useTranslate()
  const filesRef = useRef<HTMLInputElement>(null)
  const photosRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  const chooser = getPlatform() === 'android'

  const input = (
    ref: RefObject<HTMLInputElement>,
    kind: string,
    props: InputHTMLAttributes<HTMLInputElement>
  ) => (
    <input
      ref={ref}
      type="file"
      hidden
      data-attach={kind}
      {...props}
      onChange={(event) => {
        const files = Array.from(event.target.files ?? []).map(withImageExt)
        event.target.value = ''
        if (files.length > 0) {
          onFiles(files)
        }
      }}
    />
  )

  const button = (onClick: () => void, expanded?: boolean) => (
    <IconButton
      size="m"
      tone="primary"
      icon={<IconPaperclipOutline16 />}
      tooltip={t('uploadFile')}
      disabled={disabled}
      aria-haspopup={chooser ? 'menu' : undefined}
      aria-expanded={expanded}
      onClick={onClick}
    />
  )

  return (
    <>
      {chooser ? (
        <Menu
          side="top"
          align="end"
          options={[
            {
              key: 'camera',
              label: t('attachCamera'),
              icon: <IconCameraOutline16 />,
              onSelect: () => cameraRef.current?.click(),
            },
            {
              key: 'photos',
              label: t('attachPhotos'),
              icon: <IconPhotoOutline16 />,
              onSelect: () => photosRef.current?.click(),
            },
            {
              key: 'files',
              label: t('attachFiles'),
              icon: <IconFolderOutline16 />,
              onSelect: () => filesRef.current?.click(),
            },
          ]}
        >
          {({ open, toggle }) => button(() => (open || canOpen()) && toggle(), open)}
        </Menu>
      ) : (
        button(() => canOpen() && filesRef.current?.click())
      )}
      {input(filesRef, 'files', { multiple: true, accept: ACCEPT })}
      {chooser ? input(photosRef, 'photos', { multiple: true, accept: 'image/*' }) : null}
      {chooser ? input(cameraRef, 'camera', { accept: 'image/*', capture: 'environment' }) : null}
    </>
  )
}
