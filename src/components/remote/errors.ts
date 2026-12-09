import type { TranslationKey } from '../../i18n/index.js'
import { RemoteFailure, type RemoteError } from '../../services/remote.js'

export const REMOTE_ERRORS: Record<RemoteError, TranslationKey> = {
  'bad-qr': 'remoteErrorBadQr',
  'bad-relay': 'remoteErrorBadRelay',
  'app-not-allowed': 'remoteErrorAppNotAllowed',
  invalid: 'remoteErrorInvalid',
  expired: 'remoteErrorExpired',
  offline: 'remoteErrorOffline',
  denied: 'remoteErrorDenied',
  unpaired: 'remoteErrorUnpaired',
  'never-started': 'remoteErrorNeverStarted',
  'not-installed': 'remoteErrorNotInstalled',
  busy: 'remoteErrorBusy',
  timeout: 'remoteErrorTimeout',
  network: 'remoteErrorNetwork',
}

export const remoteErrorCode = (error: unknown): RemoteError =>
  error instanceof RemoteFailure ? error.code : 'network'
