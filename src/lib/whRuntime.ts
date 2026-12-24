import { nearContext, nearAddr } from './whNear'
import { Buffer } from 'buffer'
import { Wormhole, TokenTransfer, deserialize, chainToPlatform, toChainId } from '@wormhole-foundation/sdk-connect'
import { type PlusChain } from './whCatalogPlus'
Object.assign(globalThis,{Buffer})
const platforms:Record<string,()=>Promise<any>>={
  Evm:async()=>{
    const {EvmPlatform}=await import('@wormhole-foundation/sdk-evm')
    await import('@wormhole-foundation/sdk-evm-core')
    await import('@wormhole-foundation/sdk-evm-tokenbridge')
    ;(await import('@wormhole-foundation/sdk-evm-ntt')).register()
    return EvmPlatform
  },
  Solana:async()=>{
    const {SolanaPlatform}=await import('@wormhole-foundation/sdk-solana')
    await import('@wormhole-foundation/sdk-solana-core')
    await import('@wormhole-foundation/sdk-solana-tokenbridge')
    ;(await import('@wormhole-foundation/sdk-solana-ntt')).register()
    return SolanaPlatform
  },
  Aptos:async()=>{
    const {AptosPlatform}=await import('@wormhole-foundation/sdk-aptos')
    await import('@wormhole-foundation/sdk-aptos-core')
    await import('@wormhole-foundation/sdk-aptos-tokenbridge')
    return AptosPlatform
  },
  Sui:async()=>{
    const {SuiPlatform}=await import('@wormhole-foundation/sdk-sui')
    await import('@wormhole-foundation/sdk-sui-core')
    await import('@wormhole-foundation/sdk-sui-tokenbridge')
    ;(await import('@wormhole-foundation/sdk-sui-ntt')).register()
    return SuiPlatform
  },
  Algorand:async()=>{
    const {AlgorandPlatform}=await import('@wormhole-foundation/sdk-algorand')
    await import('@wormhole-foundation/sdk-algorand-core')
    await import('@wormhole-foundation/sdk-algorand-tokenbridge')
    return AlgorandPlatform
  },
  Cosmwasm:async()=>{
    const {CosmwasmPlatform}=await import('@wormhole-foundation/sdk-cosmwasm')
    await import('@wormhole-foundation/sdk-cosmwasm-core')
    await import('@wormhole-foundation/sdk-cosmwasm-tokenbridge')
    return CosmwasmPlatform
  },
}
export { Wormhole, TokenTransfer, deserialize }
export function addr(c:PlusChain,s:string) {return c.key==='Near'?{chain:c.key,address:nearAddr(s)} as any:Wormhole.chainAddress(c.key as any,s)}
export function asset(c:PlusChain,s:string) {return c.key==='Near'?{chain:c.key,address:s==='native'?'native':nearAddr(s)} as any:Wormhole.tokenId(c.key as any,s)}
export async function runtime(a:PlusChain,b:PlusChain){
  const keys=[a,b]
  if(a.key===b.key||keys.some(n=>chainToPlatform(n.key as any)!==n.platform||toChainId(n.key as any)!==n.wid))
    throw Error('메인넷 정보가 일치하지 않습니다.')
  const constructors=await Promise.all(Array.from(new Set(keys.filter(n=>n.key!=='Near').map(n=>n.platform)),k=>platforms[k]()))
  const chains=Object.fromEntries(keys.filter(c=>c.key!=='Near').map(c=>[c.key,{rpc:c.rpc[0]}]))
  const wh=new Wormhole('Mainnet',constructors,{chains})
  const context=(c:PlusChain)=>c.key==='Near'?nearContext() as any:wh.getChain(c.key as any)
  const src=context(a),dst=context(b)
  for(const [ctx,n] of [[src,a],[dst,b]] as const){
    if(ctx.network!=='Mainnet'||ctx.config.contracts.coreBridge!==n.core)
      throw Error('Wormhole Core 메인넷 배포 주소를 확인하세요.')
  }
  return {wh,src,dst}
}