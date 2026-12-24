// Only these published registries are contacted. User input is never used as an upstream origin.
import { directoryAssets, mainnetEndpoint } from './layer-directory.mjs'
const layerZeroMetadataUrl = 'https://metadata.layerzero-api.com/v1/metadata'
const layerZeroScanApiUrl = 'https://scan.layerzero-api.com/v1'
const snapshotBase = 'https://stargate-bridge-params.vercel.app/oft-checker/data/'
async function upstreamJson(url) {
  const res = await fetch(url, { redirect:'error', signal:AbortSignal.timeout(17000) })
  if (!res.ok) throw Object.assign(new Error('조회에 실패했습니다.'), {status:res.status})
  return res.json()
}
export async function registry() {
  const [metadata,activity] = await Promise.all([
    upstreamJson(snapshotBase + 'oft-snapshot.json'),
    upstreamJson(snapshotBase + 'adapter-activity-index.json').catch(()=>({adapters:[]})),
  ])
  return {metadata,activity,fetchedAt:Date.now(),sources:{metadata:snapshotBase+'oft-snapshot.json'}}
}
const bridgeChainCache = {}
const referenceChainNames = {
  hyperliquid:'HyperEVM', solana:'Solana', aptos:'Aptos', canton:'Canton', initia:'Initia', movement:'Movement', iotal1:'IOTA L1',
  starknet:'Starknet', stellar:'Stellar', sui:'Sui', ton:'TON', tron:'Tron', worldchain:'World Chain', xlayer:'X Layer',
  megaeth:'MegaETH', neox:'Neo X', zksync:'ZKsync', zerointerop:'Zero', zkverify:'zkVerify', memecore:'MemeCore',
  abstract: 'Abstract', ape: 'ApeChain', apexfusionnexus: 'Apex Fusion', arbitrum: 'Arbitrum', ault: 'AULT',
  aurora: 'Aurora', avalanche: 'Avalanche', base: 'Base', bera: 'Berachain', botanix: 'Botanix', bsc: 'BSC',
  camp: 'Camp', coredao: 'CoreDAO', cronosevm: 'Cronos EVM', degen: 'Degen', doma: 'Doma', edu: 'EDU',
  ethereum: 'Ethereum', flare: 'Flare', flow: 'Flow', fuse: 'Fuse', gatelayer: 'GateLayer', gensyn: 'Gensyn',
  glue: 'Glue', gnosis: 'Gnosis', goat: 'Goat', gravity: 'Gravity', hedera: 'Hedera', hemi: 'Hemi',
  horizen: 'Horizen', injectiveevm: 'Injective EVM', ink: 'Ink', iota: 'IOTA EVM', islander: 'Islander',
  kava: 'Kava', klaytn: 'Klaytn', lightlink: 'Lightlink', manta: 'Manta', mantle: 'Mantle', metis: 'Metis',
  moca: 'Moca', nibiru: 'Nibiru', og: '0G', optimism: 'Optimism', orderly: 'Orderly', peaq: 'Peaq',
  plasma: 'Plasma', plumephoenix: 'Plume', polygon: 'Polygon', rarible: 'Rarible', redbelly: 'Redbelly',
  rootstock: 'Rootstock', scroll: 'Scroll', sei: 'Sei', somnia: 'Somnia', soneium: 'Soneium', sonic: 'Sonic',
  sophon: 'Sophon', stable: 'Stable', story: 'Story', subtensorevm: 'Bittensor EVM',
  superposition: 'Superposition', swell: 'Swell', taiko: 'Taiko', telos: 'Telos', tempo: 'Tempo',
  unichain: 'Unichain', xdc: 'XDC',
}
const referenceChainShortNames = { bsc: 'BSC', ethereum: 'ETH', arbitrum: 'ARB', avalanche: 'AVAX', base: 'BASE', polygon: 'POL', optimism: 'OP' }
export async function fetchBridgeChains() {
  if (bridgeChainCache.value && bridgeChainCache.expires > Date.now()) return bridgeChainCache.value
  const metadata = await upstreamJson(layerZeroMetadataUrl)
  const chains = Object.entries(metadata).flatMap(([key, raw]) => {
    const eid = mainnetEndpoint(key,raw)
    if (!eid) return []
    const details = raw.chainDetails
    const family = details.chainType
    const chainId = family === 'evm' ? Number(details.nativeChainId) : undefined
    if (family === 'evm' && (!Number.isSafeInteger(chainId) || chainId<=0)) return []
    const rpcUrls = (Array.isArray(raw.rpcs) ? raw.rpcs : [])
      .filter(item => typeof item?.url === 'string' && /^https:\/\//i.test(item.url) && !/\$\{|YOUR_|API_KEY/i.test(item.url))
      .sort((a, b) => Number(a.rank ?? 99) - Number(b.rank ?? 99))
      .map(item => item.url)
      .filter((url, index, values) => values.indexOf(url) === index)
      .slice(0, 8)
    const explorerUrl = (Array.isArray(raw.blockExplorers) ? raw.blockExplorers : [])
      .map(item => item?.url)
      .find(url => typeof url === 'string' && /^https:\/\//i.test(url))
    const native = details.nativeCurrency || {}
    return [{
      key,
      family,
      name: referenceChainNames[key] || String(details.name || raw.chainName || key).replace(/^./, c=>c.toUpperCase()),
      shortName: referenceChainShortNames[key] || key.toUpperCase().slice(0, 5),
      eid,
      chainId,
      nativeSymbol: String(native.symbol || 'ETH'),
      nativeDecimals: Number(native.decimals ?? 18),
      rpcUrl: rpcUrls[0] || '',
      rpcUrls,
      explorerUrl,
    }]
  }).sort((a, b) => a.name.localeCompare(b.name))
  const value = {
    source: layerZeroMetadataUrl,
    chains,
    assets: directoryAssets(metadata,chains),
    rpcReady: chains.filter(chain => chain.rpcUrls.length > 0).length,
    fetchedAt: Date.now(),
  }
  bridgeChainCache.value = value
  bridgeChainCache.expires = Date.now() + 10 * 60_000
  return value
}


export async function fetchLayerZeroTransaction(txHash) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new Error('올바른 트랜잭션 해시가 아닙니다.')
  let response
  try {
    response = await upstreamJson(`${layerZeroScanApiUrl}/messages/tx/${txHash}`)
  } catch (error) {
    if (error?.status === 404) {
      return { txHash, status: 'INDEXING', indexed: false, updatedAt: new Date().toISOString() }
    }
    throw error
  }
  const messages = Array.isArray(response?.data) ? response.data : Array.isArray(response) ? response : [response]
  const message = messages.find(Boolean)
  if (!message) return { txHash, status: 'INDEXING', indexed: false, updatedAt: new Date().toISOString() }
  const destinationHash = message.destination?.tx?.txHash
  return {
    txHash,
    status: String(message.status?.name || message.status || 'UNKNOWN').toUpperCase(),
    indexed: true,
    srcEid: message.pathway?.srcEid ?? message.srcEid,
    dstEid: message.pathway?.dstEid ?? message.dstEid,
    srcTxHash: message.source?.tx?.txHash || txHash,
    dstTxHash: typeof destinationHash === 'string' && /^0x(?!0{64}$)[0-9a-fA-F]{64}$/.test(destinationHash) ? destinationHash : undefined,
    createdAt: message.created || message.source?.tx?.blockTimestamp,
    updatedAt: message.updated || message.destination?.tx?.blockTimestamp || new Date().toISOString(),
  }
}
