import type { Address } from 'viem'
import type { BridgeChainKey } from './bridge'
import type { BridgeMetadataRow } from './lib/bridgeMetadata'

export const DOS_BSC_OFT = '0xB0f09ea9ae0515C3551080D4a745C8115aA30e37' as Address
export const DOS_ETHEREUM_TOKEN = '0x951f086A127e280724fD93CcC543f65065afEb5E' as Address
export const DOS_ETHEREUM_ADAPTER = DOS_BSC_OFT
export const DOS_BRIDGE_GROUP = 'verified:DOS:layerzero-v2'

// LayerZero official metadata + bilateral on-chain verification (2026-09-17).
export const TREAD_HYPEREVM_OFT = '0xd5ee1c81fe161e985dce6b90713c965f9979cf80' as Address
export const TREAD_ETHEREUM_TOKEN = '0x31eea0edeb85b0cb65c1400bd2f4e487fd61b537' as Address
export const TREAD_ETHEREUM_ADAPTER = '0xe68ad53cf0d5e49cf83fbc003672f6d0ebcae311' as Address
export const TREAD_BRIDGE_GROUP = 'verified:TREAD:layerzero-v2'

// DOS was verified on 2026-08-11; TREAD on 2026-09-17. Each pair uses Endpoint V2,
// sharedDecimals=6 and reciprocal peers. Runtime checks pin the destination token too.
export const VERIFIED_BRIDGE_DEPLOYMENTS: readonly BridgeMetadataRow[] = [
  {
    source: 'metadata', group: TREAD_BRIDGE_GROUP, symbol: 'TREAD', name: 'tread.fi',
    chainKey: 'hyperliquid', type: 'OFT', address: TREAD_HYPEREVM_OFT,
    innerTokenAddress: TREAD_HYPEREVM_OFT, localDecimals: 18, sharedDecimals: 6,
    approvalRequired: false, confidence: 'onchain-verified',
  },
  {
    source: 'metadata', group: TREAD_BRIDGE_GROUP, symbol: 'TREAD', name: 'tread.fi',
    chainKey: 'ethereum', type: 'OFT_ADAPTER', address: TREAD_ETHEREUM_ADAPTER,
    innerTokenAddress: TREAD_ETHEREUM_TOKEN, localDecimals: 18, sharedDecimals: 6,
    approvalRequired: true, confidence: 'onchain-verified',
  },
  {
    source: 'metadata',
    group: DOS_BRIDGE_GROUP,
    symbol: 'DOS',
    name: 'DAPPOS',
    chainKey: 'bsc',
    type: 'OFT',
    address: DOS_BSC_OFT,
    innerTokenAddress: DOS_BSC_OFT,
    localDecimals: 18,
    sharedDecimals: 6,
    approvalRequired: false,
    confidence: 'onchain-verified',
  },
  {
    source: 'metadata',
    group: DOS_BRIDGE_GROUP,
    symbol: 'DOS',
    name: 'DAPPOS',
    chainKey: 'ethereum',
    type: 'OFT_ADAPTER',
    address: DOS_ETHEREUM_ADAPTER,
    innerTokenAddress: DOS_ETHEREUM_TOKEN,
    localDecimals: 18,
    sharedDecimals: 6,
    approvalRequired: true,
    confidence: 'onchain-verified',
  },
]

export function verifiedBridgeDeployment(group: string, chainKey: BridgeChainKey): BridgeMetadataRow | undefined {
  return VERIFIED_BRIDGE_DEPLOYMENTS.find(row => row.group === group && row.chainKey === chainKey)
}

export function isVerifiedBridgeWriteRoute(input: {
  fromChainKey: BridgeChainKey
  toChainKey: BridgeChainKey
  tokenAddress: string
  oftAddress: string
}): boolean {
  const source = VERIFIED_BRIDGE_DEPLOYMENTS.find(row => row.chainKey === input.fromChainKey
    && (row.innerTokenAddress || row.address).toLowerCase() === input.tokenAddress.toLowerCase()
    && row.address.toLowerCase() === input.oftAddress.toLowerCase())
  const destination = source && verifiedBridgeDeployment(source.group, input.toChainKey)
  if (!source || !destination || input.fromChainKey === input.toChainKey) return false
  const expectedToken = (source.innerTokenAddress || source.address).toLowerCase()
  return input.tokenAddress.toLowerCase() === expectedToken && input.oftAddress.toLowerCase() === source.address.toLowerCase()
}
