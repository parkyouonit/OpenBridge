import {getAddress,erc20Abi} from 'viem'
import {addr,download,bounded,sdkTokens,symbolOK} from './catalogFeed'
import {conversions,type WrapPair} from './wrapCatalog'
import {whAbi} from './wormhole'
import {whChains} from './wormholeCatalog'
import {client} from './liEngine'
import {same} from './liCatalog'

export function uniList(text:string){
  const items=new Map<number,string>()
  for(const [,chain,id,address] of text.matchAll(/^\s*(\d+):\s*new Token\(\s*(\d+),\s*['"](0x[0-9a-fA-F]{40})['"],\s*18,/gm))
    if(chain===id&&addr(address))items.set(Number(id),address)
  if(!items.size)throw Error('표준 래퍼 목록 없음')
  return items
}
export async function syncWrap(signal:AbortSignal){
  const [uni,sdk]=await Promise.allSettled([
    download('https://raw.githubusercontent.com/Uniswap/sdks/main/sdks/sdk-core/src/entities/weth9.ts',signal).then(uniList),sdkTokens(signal)])
  if(uni.status==='rejected'&&sdk.status==='rejected')throw Error('래퍼 목록 없음')
  const list=whChains.filter(n=>{
    if(!addr(n.weth)||n.decimals!==18||conversions.some(p=>'chain' in p&&p.chain.id===n.id))return false
    const rows=sdk.status==='fulfilled'?sdk.value.get(n.key):undefined
    const key=rows?.find(([,v])=>v.address==='native')?.[1].wrappedKey
    const native=key&&rows?.find(([k])=>key===k)?.[1].address
    return (uni.status==='fulfilled'&&same(uni.value.get(n.id),n.weth))||same(native,n.weth)
  })
  const extra:WrapPair[]=[]
  let declined=0
  await bounded(list,2,signal,async n=>{
    try{
      const c=client(n.id),address=getAddress(n.weth),contract={address,abi:erc20Abi}
      const [chain,weth,code,decimals,symbol]=await Promise.all([c.getChainId(),c.readContract({address:getAddress(n.bridge),abi:whAbi,functionName:'WETH'}),
        c.getCode({address}),c.readContract({...contract,functionName:'decimals'}),c.readContract({...contract,functionName:'symbol'})])
      if(chain!==n.id||!same(weth,address)||!code?.includes('d0e30db0')||!code.includes('2e1a7d4d')||
        !symbolOK(symbol)||symbol.toUpperCase()!=='W'+n.symbol.toUpperCase()||decimals!==18)throw Error('표준 래퍼 불일치')
      extra.push({id:n.id+'-'+symbol,chain:{id:n.id,name:n.name,nativeCurrency:{symbol:n.symbol}},token:n.symbol,
        wrapped:symbol,address,rpc:n.rpc,explorer:n.explorer,name:n.name})
    }catch{declined++}
  })
  return ()=>{
    const before=conversions.length
    for(const p of extra.sort((a,b)=>a.name.localeCompare(b.name)))if(!conversions.some(t=>t.id===p.id))conversions.push(p)
    const added=conversions.length-before
    return {partial:uni.status==='rejected'||sdk.status==='rejected'||declined>0,
      note:added?'표준 래퍼 '+added+'개 추가':declined?'확인 보류 '+declined+'개':'표준 래퍼 확인'}
  }
}
