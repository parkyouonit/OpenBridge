import { isAddress, type Address, type Hash } from 'viem'
import type { Shortcut } from './recentRoutes'
export type LayerTarget = Pick<Shortcut,'from'|'to'|'token'|'adapter'|'receiveToken'|'receiveAdapter'|'layerIds'|'endpointIds'>
export type LayerForm = {
  expected?: LayerTarget
  from: string
  to: string
  amount: string
  token: Address
  adapter: string
  account: Address
  recipient: Address
  mode: 'direct' | 'route'
  slippage: string
  gasLimit: string
  receive: boolean
  nativeDrop: boolean
  dropAmount: string
  time: number
  hash?: Hash
  reset: boolean
}
const storage = 'bridge:layerzero:approval:v1'
export function layerForm(): LayerForm | undefined {
  try {
    const v = JSON.parse(sessionStorage.getItem(storage) || 'null')
    if (
      v &&
      typeof v.from === 'string' &&
      typeof v.to === 'string' &&
      v.from !== v.to &&
      Date.now() - v.time < 3600000 &&
      Date.now() >= v.time &&
      isAddress(v.token) &&
      isAddress(v.account) &&
      isAddress(v.recipient) &&
      (!v.adapter || isAddress(v.adapter)) &&
      ['direct', 'route'].includes(v.mode) &&
      typeof v.amount === 'string' &&
      (!v.hash || /^0x[\da-f]{64}$/i.test(v.hash))
    )
      return v
  } catch {}
}
export function saveLayerForm(v?: LayerForm) {
  if (v) sessionStorage.setItem(storage, JSON.stringify(v))
  else sessionStorage.removeItem(storage)
}
