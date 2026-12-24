import { knownNetwork } from './liCatalog'
import type { HistoryRow } from './bridgeHistorySync'
import type { BridgeMetadataRow } from './bridgeMetadata'
import { choices, ethSelector, solSelector, type Catalog } from './ccipNetworks'
import { zetaAsset } from './ccipDirectory'
import { VERIFIED_BRIDGE_DEPLOYMENTS, TREAD_HYPEREVM_OFT } from '../bridgeAssets'

export type Shortcut = {
  protocol: 'ccip' | 'layerzero' | 'lifi' | 'wormhole'
  from: string
  to: string
  fromName: string
  toName: string
  symbol: string
  token?: string
  adapter?: string
  receiveAdapter?: string
  sourceChainKey?: string
  layerIds?: [number, number]
  endpointIds?: [number, number]
  mode?: 'direct' | 'route'
  official?: boolean
  dln?: boolean
  receiveToken?: string
}
export type ShortcutProps = { guided?: boolean; request?: Shortcut; openRoute: (route?: Shortcut) => void }
export const tread: Shortcut = {
  protocol:'layerzero', from:'hyperliquid', to:'ethereum', fromName:'HyperEVM', toName:'Ethereum',
  symbol:'TREAD', token:TREAD_HYPEREVM_OFT, adapter:TREAD_HYPEREVM_OFT, mode:'direct',
}
const text = (s: unknown): s is string => typeof s === 'string' && !!s.trim() && s.length <= 128
const norm = (s = '') => /^0x[\da-f]+$/i.test(s) ? s.toLowerCase() : s
const validAddress = (s?: string) => !!s && /^0x[\da-f]{40}$/i.test(s) && !/^0x0{40}$/i.test(s)
export function routeId(r: Shortcut) {
  return JSON.stringify([r.protocol, !!r.official, !!r.dln, r.from, r.to, r.symbol, norm(r.token), r.mode, norm(r.adapter), r.protocol==='lifi'||r.protocol==='wormhole' ? norm(r.receiveToken) : ''])
}
function fromRow(row: HistoryRow): Shortcut | undefined {
  if (row.protocol==='lifi') {
    const r=row.record, a=knownNetwork(r.fromChain), b=knownNetwork(r.toChain)
    if(!a||!b||/^(?:native|wh)_(claim|prove)_/.test(r.tool)||r.kind!=='eth-send'||r.source!=='success'||r.arrival!=='success'||!r.tx||!r.destinationHash)return
    return {protocol:r.tool==='wh_wtt'?'wormhole':'lifi',official:r.tool==='native_bridge',...(r.tool==='debridge_dln'?{dln:true}:{}),from:String(a.id),to:String(b.id),fromName:a.name,toName:b.name,
      symbol:r.symbol,token:r.token,receiveToken:r.receiveToken}
  }
  if (row.protocol === 'ccip') {
    const r = row.record
    if (!['eth-send','sol-send','aptos-send'].includes(r.kind) || r.source !== 'success' || r.arrival !== 'success' || !r.tx) return
    const forward = r.direction === 'eth-sol'
    const legacy = !r.route && (forward || r.direction === 'sol-eth')
    if (!legacy && (!r.route?.source || !r.route.dest || !text(r.symbol) || !text(r.token))) return
    const network=r.route?.source
    const sourceChainKey=network?(network.family==='evm'?'evm:'+network.chainId:network.family):forward?'evm:1':'solana'
    return { protocol:'ccip', sourceChainKey, from:r.route?.source.selector ?? (forward ? ethSelector : solSelector),
      to:r.route?.dest.selector ?? (forward ? solSelector : ethSelector),
      fromName:r.route?.source.name ?? (forward ? 'Ethereum' : 'Solana'),
      toName:r.route?.dest.name ?? (forward ? 'Solana' : 'Ethereum'),
      symbol:r.symbol || 'ZETA', token:r.token || (forward ? zetaAsset.token : zetaAsset.mint),
      receiveToken:r.receiveToken }
  }
  if (row.protocol !== 'layerzero') return
  const r = row.record
  if (r.status !== 'DELIVERED' || r.mode === 'tracked' || !r.hash || !text(r.tokenSymbol) || r.tokenSymbol === 'TOKEN') return
  if (r.mode && !['direct','route'].includes(r.mode)) return
  const route: Shortcut = {protocol:'layerzero',from:r.fromChainKey,to:r.toChainKey,fromName:r.fromChainName,
    toName:r.toChainName,symbol:r.tokenSymbol,mode:r.mode || 'direct',token:r.tokenAddress,adapter:r.oftAddress}
  if (r.mode && (!validAddress(route.token) || (r.mode==='direct' && !validAddress(route.adapter)))) return
  if (!route.token) {
    const pinned = resolveLayer(route, VERIFIED_BRIDGE_DEPLOYMENTS)
    if (pinned) return pinned
  }
  return route
}
export function recentRoutes(rows: HistoryRow[]) {
  const unique = new Map<string, Shortcut>()
  const time = (row: HistoryRow) => row.protocol === 'layerzero' ? row.record.submittedAt : row.record.time || 0
  for (const row of [...rows].sort((a,b)=>time(b)-time(a))) {
    const r = fromRow(row)
    if (!r || ![r.from,r.to,r.fromName,r.toName,r.symbol].every(text) || r.from===r.to) continue
    if ([r.token,r.adapter,r.receiveToken].some(s => s !== undefined && !text(s))) continue
    const key = routeId(r)
    if (!unique.has(key)) unique.set(key,r)
  }
  return Array.from(unique.values())
}
export function resolveCcip(r: Shortcut, catalog: Catalog) {
  if (r.protocol !== 'ccip' || !r.token) return
  return choices(catalog,r.from,r.to).find(p => p.symbol === r.symbol &&
    norm(p.sendToken.tokenAddress) === norm(r.token) &&
    (!r.receiveToken || norm(p.receiveToken.tokenAddress) === norm(r.receiveToken)))
}
export function resolveLayer(r: Shortcut, rows: readonly BridgeMetadataRow[]) {
  if (r.protocol !== 'layerzero' || r.from === r.to) return
  if (r.token) {
    if (validAddress(r.token) && (r.mode === 'route' || validAddress(r.adapter))) return r
    return
  }
  // Older receipts had no token address. Only a unique two-sided deployment can fill it.
  const matches = new Map<string,Shortcut>()
  for (const a of rows) {
    if (a.source !== 'metadata' || a.chainKey !== r.from || a.symbol !== r.symbol ||
        !rows.some(b => b.group === a.group && b.chainKey === r.to)) continue
    const token = a.innerTokenAddress || a.address
    if (!validAddress(token) || !validAddress(a.address)) continue
    matches.set(norm(token)+norm(a.address),{...r,token,adapter:a.address,mode:'direct'})
  }
  return matches.size === 1 ? Array.from(matches.values())[0] : undefined
}
