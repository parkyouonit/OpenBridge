// Deployment snapshot matched to lifinance/contracts @ 37580be6cca9201060733d5f6388ef4c9a5892bb.
// A live quote cannot supply an RPC URL, destination wallet, spender or router.
import catalog from './liNetworks.json'
import wormhole from './wormholeChains.json'
import { zeroAddress, type Address } from 'viem'
import type { RecordItem } from './zetaHistory'

export type Net = typeof catalog[number]
export type Token = { chainId: number; symbol: string; name: string; decimals: number; address: Address; coinKey?: string }
export type LiRecord = Pick<RecordItem, 'id'|'time'|'amount'|'sender'|'recipient'|'source'|'arrival'|'tx'> & {
  direction: 'lifi'; fromChain: number; toChain: number; tool: string; symbol: string; targetSymbol: string
  token: string; receiveToken: string; kind: 'approve'|'eth-send'; destinationHash?: string
  outcome?: 'partial'|'refunded'; digest: string
  route?: never; batchId?: never; messageId?: never; callDigest?: never
}
export const liPrefix = 'bridge:lifi:v1:'
export const nets = new Map(catalog.map(n => [n.id,n]))
// Canonical only. The offline history reader imports this module too.
export const opOnly:Net[]=[
  {id:7777777,key:'zora',name:'Zora',symbol:'ETH',decimals:18,diamond:'',
    rpc:['https://rpc.zora.energy'],explorer:'https://explorer.zora.energy'},
  {id:81224,key:'codex',name:'Codex',symbol:'ETH',decimals:18,diamond:'',
    rpc:['https://rpc.codex.xyz'],explorer:'https://explorer.codex.xyz'},
]
// Keep Wormhole-only chains out of LI.FI's route list.
const whOnly = new Map(wormhole.filter(n=>!nets.has(n.id)).map(n=>[n.id,{...n,diamond:''}]))
export function knownNetwork(id:number): Net | undefined {return nets.get(id) || whOnly.get(id) || opOnly.find(n=>n.id===id)}
export function network(id: number) {
  const n = knownNetwork(id)
  if (!n) throw Error('검증된 메인넷 정보가 없습니다.')
  return n
}
const layers = [42161,59144,8453,10,324,534352,5000,42170,130,57073,480,1868,34443,252,2741,1088,4326,2818,196,747474]
export const l2 = layers.filter(id => nets.has(id))
export const groups = { eth:'이더리움 ↔ L2', rollups:'L2 ↔ L2', all:'전체' }
export type Group = keyof typeof groups
export function available(group:Group, from?:number) {
  const ids = group === 'all' ? [...new Set([1,...l2,...nets.keys()])] :
    group === 'rollups' ? l2 : !from ? [1,...l2] : from === 1 ? l2 : [1]
  return ids.filter(id=>id!==from).map(network)
}
export function routeGroup(a:number,b:number):Group {
  if (l2.includes(a) && l2.includes(b)) return 'rollups'
  return (a===1 && l2.includes(b)) || (b===1 && l2.includes(a)) ? 'eth' : 'all'
}
export function native(n:Net):Token {
  return {chainId:n.id,address:zeroAddress,symbol:n.symbol,name:n.symbol,decimals:n.decimals}
}
export function same(a: unknown,b:unknown) {
  return typeof a==='string' && typeof b==='string' && !!a && a.toLowerCase()===b.toLowerCase()
}
export function pending(r:LiRecord) {
  return r.source==='signing'||r.source==='unknown'||r.source==='submitted'
}
