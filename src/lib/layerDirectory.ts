import { isAddress } from 'viem'
import type { BridgeMetadataRow } from './bridgeMetadata'
import type { BridgeBackendChain } from './stargateBackend'
export type LayerAsset = {
  chain:string; mesh:string; symbol:string; name:string; address:string; decimals:number; native:boolean; adapters:string[]
}
export type DirectoryChoice = {from:string; to:string; token?:string; receive?:string}
export const assetId = (a:LayerAsset)=>JSON.stringify([a.mesh,a.address])
export const layerTerms = (c:Pick<BridgeBackendChain,'key'|'name'|'shortName'|'eid'|'chainId'|'nativeSymbol'>) => [
  c.key,c.name,c.shortName,c.eid,c.chainId,c.nativeSymbol,
  ({solana:'SOL 솔라나',ethereum:'ETH 이더리움',bsc:'BNB 바이낸스',hyperliquid:'HYPE 하이퍼리퀴드',base:'베이스',
    aptos:'앱토스',sui:'수이',arbitrum:'아비트럼',polygon:'폴리곤',ton:'톤',klaytn:'kaia 카이아',og:'0g'} as Record<string,string>)[c.key]
].join(' ').toLowerCase()
export function directAssets(assets:LayerAsset[]):BridgeMetadataRow[] {
  return assets.flatMap(a=>a.native || !isAddress(a.address) ? [] :
    a.adapters.filter(adr=>isAddress(adr)).map(adr=>({
      chainKey:a.chain, symbol:a.symbol, name:a.name, group:'mesh:'+a.mesh, source:'metadata' as const,
      address:adr as `0x${string}`,innerTokenAddress:a.address as `0x${string}`,
      type:a.address.toLowerCase()===adr.toLowerCase()?'OFT':'OFT_ADAPTER', localDecimals:a.decimals
    })))
}
export function stargateLink(from:LayerAsset,to:LayerAsset) {
  if (!from.mesh || from.mesh!==to.mesh || from.chain===to.chain) return
  for(const t of [from,to]) if (!/^[a-z\d_-]+$/i.test(t.chain) || !t.address || /[\s<>]/.test(t.address)) return
  const params=new URLSearchParams({srcChain:from.chain,srcToken:from.address,dstChain:to.chain,dstToken:to.address})
  return 'https://stargate.finance/?'+params
}
export function matchedToken(assets:LayerAsset[],from:string,to:string,token:string) {
  const options=assets.filter(a=>a.chain===from && a.address.toLowerCase()===token.toLowerCase() &&
    assets.some(b=>b.chain===to && b.mesh===a.mesh))
  return options.length===1 ? assetId(options[0]) : undefined
}
