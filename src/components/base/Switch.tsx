import clsx from 'clsx'
import styles from './Switch.module.css'

/** 开关：role="switch"，点按切换 */
export const Switch = ({
  checked,
  disabled,
  label,
  onChange,
  testId,
}: {
  checked: boolean
  disabled?: boolean
  /** 无障碍名称（界面上的文字由调用方显示） */
  label: string
  onChange: (checked: boolean) => void
  testId?: string
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    data-testid={testId}
    className={clsx(styles.switch, checked && styles.on)}
    onClick={() => onChange(!checked)}
  >
    <span className={styles.thumb} />
  </button>
)
