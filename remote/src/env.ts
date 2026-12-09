import type { PairingIndex, PcRelay } from './pcRelay.js'

export type Env = {
  PC: DurableObjectNamespace<PcRelay>
  PAIRING: DurableObjectNamespace<PairingIndex>
  /** 登记新电脑用的注册口令（Worker 机密）；没设置时不能登记 */
  REGISTER_KEY?: string
  /** 可以调用接口、嵌入工作台的大肥鱼页面来源，逗号分隔 */
  APP_ORIGINS?: string
}
