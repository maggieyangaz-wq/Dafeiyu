import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  isPairQr,
  lastRelay,
  pairWithCode,
  pairWithQr,
  waitForApproval,
  type PairStart,
} from '../../services/remote.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { REMOTE_ERRORS, remoteErrorCode } from './errors.js'
import { readQrFromFile } from './qrScan.js'
import { canScanLive, QrScanner } from './QrScanner.js'
import styles from './Remote.module.css'

type Step =
  | { kind: 'live' }
  | { kind: 'choose' }
  | { kind: 'code' }
  | { kind: 'scanning' }
  | { kind: 'starting' }
  | { kind: 'waiting'; pcName: string }

/**
 * 手机和电脑配对：在大肥鱼里直接打开相机实时扫电脑上的二维码（或从相册选截图）、
 * 或者输入中转地址和配对码，然后等电脑上点「允许」
 */
export const PairDialog = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  const live = canScanLive()
  // 能直接打开相机时，一打开就是取景扫码
  const [step, setStep] = useState<Step>({ kind: live ? 'live' : 'choose' })
  const [error, setError] = useState<string | null>(null)
  const [relay, setRelay] = useState(lastRelay)
  const [code, setCode] = useState('')
  const photoInput = useRef<HTMLInputElement>(null)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => () => abort.current?.abort(), [])

  const fail = (failure: unknown, back: Step) => {
    if (failure instanceof DOMException && failure.name === 'AbortError') {
      return
    }
    const reason = remoteErrorCode(failure)
    setError(t(REMOTE_ERRORS[reason], { origin: location.origin }))
    setStep(back)
  }

  const wait = async (start: () => Promise<PairStart>, back: Step) => {
    setError(null)
    setStep({ kind: 'starting' })
    try {
      const started = await start()
      setStep({ kind: 'waiting', pcName: started.pcName })
      const controller = new AbortController()
      abort.current = controller
      const pairing = await waitForApproval(started, controller.signal)
      showToast({ key: 'remotePairDone', params: { pc: pairing.pcName } })
      onClose()
    } catch (failure) {
      fail(failure, back)
    }
  }

  const onPhoto = async (file: File | undefined) => {
    if (!file) {
      return
    }
    setError(null)
    setStep({ kind: 'scanning' })
    let text: string | null = null
    try {
      text = await readQrFromFile(file)
    } catch {
      text = null
    }
    if (!text) {
      setError(t('remoteErrorNoQr'))
      setStep({ kind: 'choose' })
      return
    }
    await wait(() => pairWithQr(text), { kind: 'choose' })
  }

  /** 取景里扫到了二维码：是大肥鱼的就关相机去配对，不是就提示一下继续扫 */
  const onLiveCode = (text: string) => {
    if (!isPairQr(text)) {
      setError(t('remoteErrorBadQr'))
      return false
    }
    navigator.vibrate?.(40)
    // 配对失败（例如二维码过期）时回到按钮页，不马上重开相机，免得对着同一个二维码反复报错
    void wait(() => pairWithQr(text), { kind: 'choose' })
    return true
  }

  const busy = step.kind === 'scanning' || step.kind === 'starting' || step.kind === 'waiting'

  return (
    <Modal
      title={t('remotePhoneTitle')}
      closable
      className={styles.pairModal}
      onClose={() => {
        abort.current?.abort()
        onClose()
      }}
    >
      <div className={styles.form}>
        {step.kind === 'waiting' ? (
          <div className={styles.waiting} role="status" data-testid="remote-pair-waiting">
            <img src="artwork/waiting.webp" alt="" draggable={false} />
            <span>{t('remotePairWaiting', { pc: step.pcName })}</span>
          </div>
        ) : step.kind === 'scanning' || step.kind === 'starting' ? (
          <div className={styles.waiting} role="status">
            <img src="artwork/waiting.webp" alt="" draggable={false} />
            <span>{t(step.kind === 'scanning' ? 'remotePairScanning' : 'remoteChecking')}</span>
          </div>
        ) : (
          <>
            {step.kind === 'live' ? (
              <>
                <QrScanner
                  onCode={onLiveCode}
                  onFailure={(reason) => {
                    setError(t(reason === 'denied' ? 'remoteScanDenied' : 'remoteScanUnavailable'))
                    setStep({ kind: 'choose' })
                  }}
                />
                <p className={styles.scanHint}>{t('remoteScanHint')}</p>
              </>
            ) : (
              <p className={styles.steps}>{t('remotePairSteps')}</p>
            )}
            <div className={styles.actions}>
              {live && step.kind !== 'live' ? (
                <Button
                  size="m"
                  disabled={busy}
                  data-testid="remote-pair-scan"
                  onClick={() => {
                    setError(null)
                    setStep({ kind: 'live' })
                  }}
                >
                  {t('remotePairWithQr')}
                </Button>
              ) : null}
              <Button
                size="m"
                variant="outlined"
                disabled={busy}
                onClick={() => photoInput.current?.click()}
              >
                {t('remotePairFromPhoto')}
              </Button>
              <Button
                size="m"
                variant="outlined"
                disabled={busy}
                data-testid="remote-pair-code-toggle"
                onClick={() => {
                  setError(null)
                  setStep({ kind: step.kind === 'code' ? 'choose' : 'code' })
                }}
              >
                {t('remotePairWithCode')}
              </Button>
            </div>
            {step.kind === 'code' ? (
              <form
                className={styles.form}
                noValidate
                onSubmit={(event) => {
                  event.preventDefault()
                  void wait(() => pairWithCode(relay, code), { kind: 'code' })
                }}
              >
                <label className={styles.field}>
                  {t('remoteRelayLabel')}
                  <input
                    type="url"
                    inputMode="url"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    value={relay}
                    placeholder={t('remoteRelayPlaceholder')}
                    data-testid="remote-pair-relay"
                    onChange={(event) => setRelay(event.target.value)}
                  />
                </label>
                <label className={styles.field}>
                  {t('remotePairCodeLabel')}
                  <input
                    className={styles.code}
                    autoCapitalize="characters"
                    autoCorrect="off"
                    autoComplete="one-time-code"
                    spellCheck={false}
                    maxLength={9}
                    value={code}
                    placeholder={t('remotePairCodePlaceholder')}
                    data-testid="remote-pair-code"
                    onChange={(event) => setCode(event.target.value)}
                  />
                </label>
                <div className={styles.actions}>
                  <Button size="m" type="submit" disabled={!relay.trim() || !code.trim()}>
                    {t('remotePairStart')}
                  </Button>
                </div>
              </form>
            ) : null}
          </>
        )}
        {error ? (
          <div className={styles.error} role="alert" data-testid="remote-pair-error">
            {error}
          </div>
        ) : null}
        <input
          ref={photoInput}
          className={styles.hiddenInput}
          type="file"
          accept="image/*"
          data-testid="remote-pair-photo"
          onChange={(event) => {
            void onPhoto(event.target.files?.[0])
            event.target.value = ''
          }}
        />
      </div>
    </Modal>
  )
}
