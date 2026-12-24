import { isAddress, type Address } from 'viem'
import type { BridgeChainConfig } from '../bridge'
import type { BridgeMetadataRow } from './bridgeMetadata'
import { inspectBridgeRoute, readBridgeTokenInfo, type BridgeTokenInfo } from './bridgeAdapter'

export const OFFICIAL_OFT_METADATA_URL = 'https://metadata.layerzero-api.com/v1/metadata'
const TTL = 5 * 60_000
let snapshot: { value: unknown; expires: number } | undefined
let pending: Promise<unknown> | undefined

export async function loadOfficialOftMetadata(): Promise<unknown> {
  if (snapshot && snapshot.expires > Date.now()) return snapshot.value
  if (!pending) pending = (async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    try {
      const response = await fetch(OFFICIAL_OFT_METADATA_URL, { signal: controller.signal, credentials: 'omit' })
      if (!response.ok) throw new Error(`공식 어댑터 목록 조회 실패 (HTTP ${response.status})`)
      const value = await response.json()
      snapshot = { value, expires: Date.now() + TTL }
      return value
    } finally { clearTimeout(timer); pending = undefined }
  })()
  return pending
}

function record(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {}
}

// Match chain identity and addresses only: symbols are never an identity signal.
export function officialAdapterCandidates(data: unknown, chain: BridgeChainConfig, token: Address): Address[] {
  const network = record(record(data)[chain.key])
  if (Number(record(network.chainDetails).nativeChainId) !== chain.chainId) return []
  if (!Array.isArray(network.deployments) || !network.deployments.some((d: any) =>
    d?.version === 2 && d?.stage === 'mainnet' && Number(d.eid) === chain.eid)) return []
  const tokens = record(network.tokens)
  const address = token.toLowerCase()
  const rows = Object.entries(tokens)
  const tokenRow = record(rows.find(([key]) => key.toLowerCase() === address)?.[1])
  const proxies = Array.isArray(tokenRow.proxyAddresses) ? tokenRow.proxyAddresses : []
  return [...new Set(rows.filter(([key, raw]) => {
    const row = record(raw)
    const v2 = Number(row.oftVersion) === 3 || Number(row.endpointVersion) === 2
    return isAddress(key) && v2 && (row.eid == null || Number(row.eid) === chain.eid)
      && (key.toLowerCase() === address
        || String(row.erc20TokenAddress || '').toLowerCase() === address
        || proxies.some((proxy: unknown) => typeof proxy === 'string' && proxy.toLowerCase() === key.toLowerCase()))
  }).map(([key]) => key.toLowerCase() as Address))]
}

export interface DiscoveredBridgeAsset {
  info: BridgeTokenInfo
  rows: BridgeMetadataRow[]
}

export interface BridgeDiscoveryInput {
  fromChain: BridgeChainConfig
  toChain: BridgeChainConfig
  tokenAddress: Address
  owner?: Address
  oftAddress?: Address
  customRpc?: string
  destinationCustomRpc?: string
}

async function verifyCandidate(input: BridgeDiscoveryInput, oftAddress: Address): Promise<DiscoveredBridgeAsset> {
  const info = await readBridgeTokenInfo({ chainKey: input.fromChain.key, tokenAddress: input.tokenAddress,
    owner: input.owner, oftAddress, customRpc: input.customRpc })
  if (!info.oftAddress) throw new Error('LayerZero V2 어댑터가 아닙니다.')
  const route = await inspectBridgeRoute({ ...input, tokenAddress: info.address, oftAddress: info.oftAddress })
  const group = `discovered:${[`${input.fromChain.chainId}:${info.oftAddress.toLowerCase()}`,
    `${input.toChain.chainId}:${route.destinationOft.toLowerCase()}`].sort().join(':')}`
  const row = (chain: BridgeChainConfig, token: BridgeTokenInfo): BridgeMetadataRow => ({
    source: 'metadata', group, symbol: token.symbol, name: token.name, chainKey: chain.key,
    type: token.oftType || 'OFT', address: token.oftAddress!, innerTokenAddress: token.address,
    localDecimals: token.decimals, sharedDecimals: route.sharedDecimals,
    approvalRequired: token.approvalRequired, confidence: 'onchain-route-verified',
  })
  return { info, rows: [row(input.fromChain, info), row(input.toChain, route.destinationInfo)] }
}

export async function discoverBridgeAsset(input: BridgeDiscoveryInput): Promise<DiscoveredBridgeAsset[]> {
  if (input.oftAddress) return [await verifyCandidate(input, input.oftAddress)]
  // Native OFTs (and a directly entered adapter) need no registry lookup.
  const direct = await readBridgeTokenInfo({ chainKey: input.fromChain.key, tokenAddress: input.tokenAddress,
    owner: input.owner, customRpc: input.customRpc })
  if (direct.oftAddress) return [await verifyCandidate(input, direct.oftAddress)]
  const addresses = officialAdapterCandidates(await loadOfficialOftMetadata(), input.fromChain, input.tokenAddress)
  if (!addresses.length) throw new Error('공식 목록에서 이 토큰의 어댑터를 찾지 못했습니다. 확인된 OFT / Adapter 주소를 직접 입력할 수 있습니다.')
  if (addresses.length > 8) throw new Error('어댑터 후보가 너무 많습니다. 사용할 공식 어댑터 주소를 직접 입력하세요.')
  const results = await Promise.allSettled(addresses.map(address => verifyCandidate(input, address)))
  const matches = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
  // An unavailable candidate could also be valid: never silently pick another one.
  if (results.some(result => result.status === 'rejected')) {
    throw new Error('어댑터 후보 중 검증하지 못한 경로가 있습니다. 체인/RPC를 확인하거나 공식 어댑터 주소를 직접 지정하세요.')
  }
  return matches
}
