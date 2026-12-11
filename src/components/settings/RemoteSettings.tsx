import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type {
  BackgroundInfo,
  DesktopApi,
  PairOffer,
  RemoteInfo,
  RemoteRegisterError,
  RemoteStatus,
} from '../../platform/desktopApi.js'
import { getDesktopApi, GITHUB_REPO, isMacDesktop, openExternal } from '../../platform/index.js'
import { formatPairCode } from '../../../remote/src/protocol.js'
import { pairingKey, selectPairing, unpair, useRemote } from '../../services/remote.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Switch } from '../base/Switch.js'
import { showToast } from '../base/toastState.js'
import { PairDialog } from '../remote/PairDialog.js'
import { QrCode } from '../remote/QrCode.js'
import css from '../remote/Remote.module.css'
import styles from './Settings.module.css'

const REGISTER_ERRORS: Record<RemoteRegisterError, TranslationKey> = {
  'bad-relay': 'remoteErrorBadRelay',
  'bad-key': 'remoteErrorBadKey',
  'registration-disabled': 'remoteErrorDisabled',
  network: 'remoteErrorNetwork',
}

const STATUS_LABELS: Record<RemoteStatus, TranslationKey> = {
  online: 'remoteStatusOnline',
  connecting: 'remoteStatusConnecting',
  offline: 'remoteStatusOffline',
  unauthorized: 'remoteStatusUnauthorized',
  stopped: 'remoteStatusStopped',
}

const formatTime = (time: number) =>
  new Date(time).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })

const platformName = (platform: string) =>
  platform === 'ios' ? 'iPhone' : platform === 'android' ? 'Android' : platform

/** 手机名称后面加上平台，名称里已经有了就不重复（例如「iPhone」） */
const deviceLabel = (device: { name: string; platform: string }) => {
  const platform = platformName(device.platform)
  const name = device.name.toLowerCase()
  return name.includes(platform.toLowerCase()) ||
    (device.platform === 'ios' && name.includes('ipad'))
    ? device.name
    : `${device.name} · ${platform}`
}

/** 部署指南：随网页包一起提供，也可以在 GitHub 上查看 */
const guideFile = (locale: string) =>
  locale.startsWith('zh') ? 'remote-relay-guide.zh.md' : 'remote-relay-guide.en.md'

const Guide = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const file = guideFile(locale)
  return (
    <div className={css.guide} data-testid="remote-guide">
      <strong>{t('remoteGuideLabel')}</strong>
      <span>{t('remoteGuideDesc')}</span>
      <div className={css.actions}>
        <a
          className={css.link}
          href={`guides/${file}`}
          download={
            locale.startsWith('zh')
              ? '大肥鱼远程操控-中转部署指南.md'
              : 'dafeiyu-remote-relay-guide.md'
          }
          data-testid="remote-guide-download"
        >
          {t('remoteGuideDownload')}
        </a>
        <button
          type="button"
          className={css.link}
          onClick={() =>
            openExternal(`https://github.com/${GITHUB_REPO}/blob/main/public/guides/${file}`)
          }
        >
          {t('remoteGuideOpen')}
        </button>
      </div>
    </div>
  )
}

/** 设置 → 远程操控：电脑上管理中转和手机；手机上管理和电脑的配对 */
export const RemoteSettings = () => {
  const desktop = getDesktopApi()
  return desktop?.remote ? <PcRemote desktop={desktop} /> : <PhoneRemote />
}

// ---------- 电脑端 ----------

const PcRemote = ({ desktop }: { desktop: DesktopApi }) => {
  const t = useTranslate()
  const [info, setInfo] = useState<RemoteInfo | null>(null)
  const [offer, setOffer] = useState(false)
  const [forget, setForget] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void desktop.remote.info().then(setInfo)
    return desktop.remote.onEvent((event) => {
      if (event.type === 'info') {
        setInfo(event.info)
      } else {
        showToast({ key: 'remotePaired', params: { name: event.name } })
        setOffer(false)
      }
    })
  }, [desktop])

  if (!info) {
    return null
  }

  const run = async (task: () => Promise<unknown>) => {
    setError(null)
    try {
      await task()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }

  if (!info.registered || info.status === 'unauthorized') {
    return (
      <div data-testid="remote-pc-setup">
        <div className={styles.cell}>
          <div className={styles.label}>{t('remotePcTitle')}</div>
          <div className={styles.description}>{t('remotePcDesc')}</div>
          {info.status === 'unauthorized' ? (
            <div className={styles.error}>{t('remoteStatusUnauthorized')}</div>
          ) : null}
        </div>
        <RegisterForm desktop={desktop} initialRelay={info.relay ?? ''} onDone={setInfo} />
        <div className={styles.cell}>
          <Guide />
        </div>
      </div>
    )
  }

  const online = info.status === 'online'
  const dot =
    info.status === 'online'
      ? css.dotOnline
      : info.status === 'connecting'
        ? css.dotWarn
        : info.status === 'offline'
          ? css.dotError
          : ''

  return (
    <div data-testid="remote-pc">
      <div className={clsx(styles.cell, styles.row)}>
        <div className={styles.text}>
          <div className={styles.label}>{t('remoteSwitch')}</div>
          <div className={styles.description} data-testid="remote-pc-status">
            <span className={clsx(css.statusDot, dot)} />
            {t(info.enabled ? STATUS_LABELS[info.status] : 'remoteStatusStopped')}
          </div>
          <div className={clsx(styles.description, css.mono)}>{info.relay}</div>
        </div>
        <Switch
          checked={info.enabled}
          label={t('remoteSwitch')}
          testId="remote-pc-switch"
          onChange={(enabled) =>
            void run(async () => setInfo(await desktop.remote.setEnabled(enabled)))
          }
        />
      </div>
      <PcName desktop={desktop} info={info} onInfo={setInfo} />
      <div className={clsx(styles.cell)}>
        <div className={styles.row}>
          <div className={styles.text}>
            <div className={styles.label}>{t('remoteDevices')}</div>
            <div className={styles.description}>
              {info.devices.length ? t('remoteDeviceExpire') : t('remoteDevicesEmpty')}
            </div>
          </div>
          <Button
            size="m"
            className={styles.cellButton}
            disabled={!online}
            data-testid="remote-add-phone"
            onClick={() => setOffer(true)}
          >
            {t('remoteAddPhone')}
          </Button>
        </div>
        {!online && info.enabled ? (
          <div className={styles.description}>{t('remoteNeedOnline')}</div>
        ) : null}
        {info.devices.length ? (
          <div className={css.devices} data-testid="remote-devices">
            {info.devices.map((device) => {
              const active = info.active.some((item) => item.id === device.id)
              return (
                <div key={device.id} className={css.device}>
                  <div className={css.deviceText}>
                    <span>{deviceLabel(device)}</span>
                    <span className={clsx(css.deviceMeta, active && css.active)}>
                      {active
                        ? t('remoteDeviceActive')
                        : t('remoteDeviceLastSeen', { time: formatTime(device.lastSeen) })}
                    </span>
                  </div>
                  <Button
                    size="s"
                    variant="dangerOutlined"
                    disabled={!online}
                    onClick={() => void run(() => desktop.remote.revoke(device.id))}
                  >
                    {t('remoteRevoke')}
                  </Button>
                </div>
              )
            })}
            {info.devices.length > 1 ? (
              <div className={css.actions}>
                <Button
                  size="s"
                  variant="dangerOutlined"
                  disabled={!online}
                  onClick={() => void run(() => desktop.remote.revokeAll())}
                >
                  {t('remoteRevokeAll')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className={styles.cell}>
        <div className={styles.description}>
          {t(info.canStartDsh ? 'remoteCanStartYes' : 'remoteCanStartNo')}
        </div>
      </div>
      <div className={clsx(styles.cell, styles.row)}>
        <div className={styles.text}>
          <div className={styles.label}>{t('remoteKeepAwake')}</div>
          <div className={styles.description}>
            {t('remoteKeepAwakeDesc')}
            {info.keepAwake && info.onBattery ? ` ${t('remoteKeepAwakeBattery')}` : ''}
          </div>
        </div>
        <Switch
          checked={info.keepAwake}
          label={t('remoteKeepAwake')}
          onChange={(keepAwake) =>
            void run(async () => setInfo(await desktop.remote.setOptions({ keepAwake })))
          }
        />
      </div>
      <div className={clsx(styles.cell, styles.row)}>
        <div className={styles.text}>
          <div className={styles.label}>{t('remoteNotify')}</div>
        </div>
        <Switch
          checked={info.notify}
          label={t('remoteNotify')}
          onChange={(notify) =>
            void run(async () => setInfo(await desktop.remote.setOptions({ notify })))
          }
        />
      </div>
      <div className={clsx(styles.cell, styles.row)}>
        <div className={styles.text}>
          <div className={styles.label}>{t('remoteForget')}</div>
          <div className={styles.description}>{t('remoteForgetDesc')}</div>
        </div>
        <Button
          size="m"
          variant="dangerOutlined"
          className={styles.cellButton}
          onClick={() => setForget(true)}
        >
          {t('remoteForgetConfirm')}
        </Button>
      </div>
      <div className={styles.cell}>
        <Guide />
      </div>
      {error ? <div className={styles.error}>{error}</div> : null}
      {offer ? <PairOfferModal desktop={desktop} onClose={() => setOffer(false)} /> : null}
      {forget ? (
        <Modal
          title={t('remoteForget')}
          onClose={() => setForget(false)}
          footer={
            <>
              <Button variant="outlined" size="m" onClick={() => setForget(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                size="m"
                onClick={() =>
                  void run(async () => {
                    setInfo(await desktop.remote.forget())
                    setForget(false)
                  })
                }
              >
                {t('remoteForgetConfirm')}
              </Button>
            </>
          }
        >
          {t('remoteForgetDesc')}
        </Modal>
      ) : null}
    </div>
  )
}

const RegisterForm = ({
  desktop,
  initialRelay,
  onDone,
}: {
  desktop: DesktopApi
  initialRelay: string
  onDone: (info: RemoteInfo) => void
}) => {
  const t = useTranslate()
  const [relay, setRelay] = useState(initialRelay)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <form
      className={clsx(styles.cell, css.form)}
      data-testid="remote-register"
      // 地址可以不写 https://（会自动补上），不用浏览器自带的网址检查
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        setBusy(true)
        setError(null)
        void desktop.remote
          .register(relay, key)
          .then((info) => {
            setKey('')
            onDone(info)
          })
          .catch((failure: unknown) => {
            const reason = failure instanceof Error ? failure.message : ''
            const known = Object.keys(REGISTER_ERRORS).find((code) => reason.includes(code)) as
              | RemoteRegisterError
              | undefined
            setError(t(REGISTER_ERRORS[known ?? 'network']))
          })
          .finally(() => setBusy(false))
      }}
    >
      <label className={css.field}>
        {t('remoteRelayLabel')}
        <input
          type="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={relay}
          placeholder={t('remoteRelayPlaceholder')}
          data-testid="remote-relay"
          onChange={(event) => setRelay(event.target.value)}
        />
      </label>
      <label className={css.field}>
        {t('remoteKeyLabel')}
        <input
          type="password"
          autoComplete="off"
          value={key}
          placeholder={t('remoteKeyPlaceholder')}
          data-testid="remote-key"
          onChange={(event) => setKey(event.target.value)}
        />
      </label>
      {error ? (
        <div className={styles.error} role="alert" data-testid="remote-register-error">
          {error}
        </div>
      ) : null}
      <div className={css.actions}>
        <Button size="m" type="submit" disabled={busy || !relay.trim() || !key.trim()}>
          {t(busy ? 'remoteRegistering' : 'remoteRegister')}
        </Button>
      </div>
    </form>
  )
}

const PcName = ({
  desktop,
  info,
  onInfo,
}: {
  desktop: DesktopApi
  info: RemoteInfo
  onInfo: (info: RemoteInfo) => void
}) => {
  const t = useTranslate()
  const [editing, setEditing] = useState<string | null>(null)
  return (
    <div className={clsx(styles.cell, styles.row)}>
      <div className={styles.text}>
        <div className={styles.label}>{t('remotePcName')}</div>
        {editing === null ? (
          <div className={styles.description}>{info.pcName}</div>
        ) : (
          <label className={css.field}>
            <input
              value={editing}
              maxLength={60}
              autoFocus
              aria-label={t('remotePcName')}
              onChange={(event) => setEditing(event.target.value)}
            />
          </label>
        )}
      </div>
      {editing === null ? (
        <Button
          size="m"
          variant="outlined"
          className={styles.cellButton}
          onClick={() => setEditing(info.pcName)}
        >
          {t('remoteRename')}
        </Button>
      ) : (
        <Button
          size="m"
          className={styles.cellButton}
          disabled={!editing.trim()}
          onClick={() =>
            void desktop.remote
              .rename(editing)
              .then(onInfo)
              .finally(() => setEditing(null))
          }
        >
          {t('remoteSave')}
        </Button>
      )}
    </div>
  )
}

/** 添加手机：二维码 + 配对码，5 分钟内有效；手机配对成功后自动关闭 */
const PairOfferModal = ({ desktop, onClose }: { desktop: DesktopApi; onClose: () => void }) => {
  const t = useTranslate()
  const [offer, setOffer] = useState<PairOffer | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())

  const create = () => {
    setError(null)
    setOffer(null)
    void desktop.remote
      .pairOffer()
      .then(setOffer)
      .catch((failure: unknown) =>
        setError(failure instanceof Error ? failure.message : String(failure))
      )
  }

  useEffect(create, [desktop])
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const seconds = offer ? Math.max(0, Math.ceil((offer.expiresAt - now) / 1000)) : 0
  const relay = offer ? new URL(offer.url).origin : ''

  return (
    <Modal title={t('remotePairTitle')} closable className={css.pairModal} onClose={onClose}>
      <div className={css.pairBody} data-testid="remote-offer">
        <p>{t('remotePairScanHint')}</p>
        {offer && seconds > 0 ? (
          <QrCode text={offer.url} label={t('remotePairTitle')} />
        ) : (
          <div className={css.expired}>
            {offer ? <span>{t('remotePairExpired')}</span> : null}
            {offer || error ? (
              <Button size="s" variant="outlined" onClick={create}>
                {t('remotePairRefresh')}
              </Button>
            ) : null}
          </div>
        )}
        {offer && seconds > 0 ? (
          <>
            <span className={css.hint}>{t('remotePairExpires', { seconds })}</span>
            <p>{t('remotePairCodeHint')}</p>
            <div className={css.mono}>{relay}</div>
            <div className={css.pairCode} data-testid="remote-offer-code">
              {formatPairCode(offer.code)}
            </div>
            <span className={css.hint}>{t('remotePairApprove')}</span>
          </>
        ) : null}
        {error ? <div className={styles.error}>{error}</div> : null}
      </div>
    </Modal>
  )
}

// ---------- 手机端 ----------

const PhoneRemote = () => {
  const t = useTranslate()
  const pairings = useRemote((state) => state.pairings)
  const pairing = useRemote((state) => state.pairing)
  const [pairOpen, setPairOpen] = useState(false)
  /** 要取消配对的电脑 */
  const [confirm, setConfirm] = useState<string | null>(null)
  const current = pairing ? pairingKey(pairing) : null
  const confirmPc = pairings.find((item) => pairingKey(item) === confirm)
  return (
    <div data-testid="remote-phone">
      <div className={styles.cell}>
        <div className={styles.label}>{t('remotePhoneTitle')}</div>
        <div className={styles.description}>{t('remotePhoneDesc')}</div>
      </div>
      {pairings.length ? (
        <div className={styles.cell}>
          <div className={clsx(styles.row)}>
            <div className={styles.text}>
              <div className={styles.label}>{t('remotePcs')}</div>
              <div className={styles.description}>{t('remotePcsDesc')}</div>
            </div>
            <Button
              size="m"
              className={styles.cellButton}
              data-testid="remote-phone-add-pc"
              onClick={() => setPairOpen(true)}
            >
              {t('remoteAddPc')}
            </Button>
          </div>
          <div className={css.devices} data-testid="remote-pcs">
            {pairings.map((item) => {
              const key = pairingKey(item)
              const inUse = key === current
              return (
                <div key={key} className={css.device}>
                  <div className={css.deviceText}>
                    <span>{item.pcName || '?'}</span>
                    <span className={clsx(css.deviceMeta, inUse && css.active)}>
                      {inUse ? (
                        t('remoteCurrentPc')
                      ) : (
                        <span className={css.mono}>{item.relay}</span>
                      )}
                    </span>
                  </div>
                  {inUse ? null : (
                    <Button size="s" variant="outlined" onClick={() => selectPairing(key)}>
                      {t('remoteUseThisPc')}
                    </Button>
                  )}
                  <Button size="s" variant="dangerOutlined" onClick={() => setConfirm(key)}>
                    {t('remoteUnpair')}
                  </Button>
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        <div className={clsx(styles.cell, styles.row)}>
          <div className={styles.text}>
            <div className={styles.label}>{t('remotePhoneNotPaired')}</div>
          </div>
          <Button size="m" className={styles.cellButton} onClick={() => setPairOpen(true)}>
            {t('remotePairWithQr')}
          </Button>
        </div>
      )}
      {pairOpen ? <PairDialog onClose={() => setPairOpen(false)} /> : null}
      {confirm && confirmPc ? (
        <Modal
          title={t('remoteUnpair')}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button variant="outlined" size="m" onClick={() => setConfirm(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                size="m"
                onClick={() => void unpair(confirm).finally(() => setConfirm(null))}
              >
                {t('remoteUnpair')}
              </Button>
            </>
          }
        >
          {t('remoteUnpairConfirm', { pc: confirmPc.pcName })}
        </Modal>
      ) : null}
    </div>
  )
}

// ---------- 后台常驻（Windows，放在「通用设置」里） ----------

export const BackgroundSettings = () => {
  const desktop = getDesktopApi()
  return desktop?.background ? <Background desktop={desktop} /> : null
}

const Background = ({ desktop }: { desktop: DesktopApi }) => {
  const t = useTranslate()
  const [info, setInfo] = useState<BackgroundInfo | null>(null)
  useEffect(() => {
    void desktop.background.info().then(setInfo)
  }, [desktop])
  if (!info) {
    return null
  }
  const set = (change: Partial<BackgroundInfo>) => void desktop.background.set(change).then(setInfo)
  return (
    <>
      <div className={clsx(styles.cell, styles.row)}>
        <div className={styles.text}>
          <div className={styles.label}>{t('backgroundCloseToTray')}</div>
          <div className={styles.description}>
            {t(isMacDesktop() ? 'backgroundCloseToTrayDescMac' : 'backgroundCloseToTrayDesc')}
          </div>
        </div>
        <Switch
          checked={info.closeToTray}
          label={t('backgroundCloseToTray')}
          testId="background-close-to-tray"
          onChange={(closeToTray) => set({ closeToTray })}
        />
      </div>
      <div className={clsx(styles.cell, styles.row)}>
        <div className={styles.text}>
          <div className={styles.label}>{t('backgroundOpenAtLogin')}</div>
          <div className={styles.description}>
            {t(isMacDesktop() ? 'backgroundOpenAtLoginDescMac' : 'backgroundOpenAtLoginDesc')}
          </div>
        </div>
        <Switch
          checked={info.openAtLogin}
          label={t('backgroundOpenAtLogin')}
          testId="background-open-at-login"
          onChange={(openAtLogin) => set({ openAtLogin })}
        />
      </div>
    </>
  )
}
