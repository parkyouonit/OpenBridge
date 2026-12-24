import { isAddress, type Address, type Hex } from 'viem'
import { fetchBridgeChains as loadDirectory, fetchLayerZeroTransaction } from '../../registry/read-only.mjs'

export type BridgeBackendKind = 'stargate-v1' | 'layerzero-value-transfer'

export interface BridgeBackendToken {
  chainKey: string
  address: string
  decimals: number
  symbol: string
  name: string
  isBridgeable?: boolean
  priceUsd?: number
}

export interface BridgeTransaction {
  to: Address
  data: Hex
  value: string
  from?: Address
  chainId?: number
  gasLimit?: string
}

export interface BridgeBackendStep {
  type: 'TRANSACTION' | 'SIGNATURE'
  description: string
  chainKey: string
  chainId?: number
  signerAddress?: Address
  transaction?: BridgeTransaction
}

export interface BridgeBackendQuote {
  backend: BridgeBackendKind
  id?: string
  route: string
  srcChainKey: string
  dstChainKey: string
  srcToken: string
  dstToken: string
  srcAmount: string
  dstAmount: string
  dstAmountMin: string
  feeUsd?: string
  feePercent?: string
  durationSeconds?: number
  allowance?: string
  dstNativeAmount?: string
  fees: Array<Record<string, unknown>>
  steps: BridgeBackendStep[]
  rejected?: string[]
}

export interface BridgeBackendInfo {
  quoteBackend: BridgeBackendKind
  discoveryBackend: BridgeBackendKind
  valueTransferApiConfigured: boolean
  legacyApiAvailable: boolean
}

export interface BridgeBackendChain {
  family?: string
  key: string
  name: string
  shortName?: string
  eid: number
  chainId: number
  nativeSymbol?: string
  nativeDecimals?: number
  rpcUrl?: string
  rpcUrls?: string[]
  explorerUrl?: string
}

export interface BridgeTransactionStatus {
  txHash: string
  status: string
  indexed: boolean
  srcEid?: number
  dstEid?: number
  srcTxHash?: string
  dstTxHash?: string
  createdAt?: string
  updatedAt?: string
}

export interface BridgeBackendQuoteInput {
  srcChainKey: string
  dstChainKey: string
  srcToken: string
  dstToken: string
  srcAddress: Address
  dstAddress: Address
  srcAmount: string
  dstAmountMin: string
  slippagePercent: number
}

export async function getBridgeBackendInfo(): Promise<BridgeBackendInfo> {
  return {quoteBackend: 'stargate-v1', discoveryBackend: 'layerzero-value-transfer', valueTransferApiConfigured:false, legacyApiAvailable:false}
}

export async function fetchBridgeChains(): Promise<{ source: string; chains: BridgeBackendChain[]; saved?: boolean; assets?: import('./layerDirectory').LayerAsset[] }> {
  try {
    const directory = await loadDirectory()
    if (directory.chains.length && directory.assets.length) return directory
  } catch { /* A static copy keeps the picker usable when metadata is unavailable. */ }
  const response = await fetch('/chains.json', { credentials: 'omit' })
  if (!response.ok) throw Error('체인 목록을 불러오지 못했습니다.')
  return {...await response.json(),saved:true}
}

export async function fetchBridgeTokens({
  srcChainKey,
  srcToken,
}: {
  srcChainKey: string
  srcToken: string
}): Promise<{ backend: BridgeBackendKind; tokens: BridgeBackendToken[] }> {
  return { backend: 'layerzero-value-transfer', tokens: [] }
}

export async function requestBridgeQuote(_input: BridgeBackendQuoteInput): Promise<BridgeBackendQuote> {
  throw Error('일반 경로 견적은 제공하지 않습니다. Direct OFT 또는 Stargate를 이용하세요.')
}

export async function getBridgeStatus(_quoteId: string, _txHash?: string): Promise<Record<string, unknown>> {
  return { status: 'UNAVAILABLE' }
}

export async function fetchBridgeTransactionStatus(txHash: string): Promise<BridgeTransactionStatus> {
  return fetchLayerZeroTransaction(txHash)
}

export function isNativeBridgeToken(address: string): boolean {
  return address.toLowerCase() === '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
}

export function isBridgeTransaction(value: unknown): value is BridgeTransaction {
  if (!value || typeof value !== 'object') return false
  const transaction = value as Partial<BridgeTransaction>
  return Boolean(
    typeof transaction.to === 'string' && isAddress(transaction.to) &&
    typeof transaction.data === 'string' && transaction.data.startsWith('0x') &&
    typeof transaction.value === 'string',
  )
}
