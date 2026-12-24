import { getAddress, zeroAddress, type Address, type Hex } from 'viem'
import { evmId, recordWrapper } from './assetIdentity'
import chains from './wormholeChains.json'
import assets from './wormholeTokens.json'
import { same, type Token } from './liCatalog'

export const wtt = 'wh_wtt'
export const isWtt = (r:{tool:string}) => r.tool === wtt
export const whChains = chains
export function whChain(id:number) {
  const chain = chains.find(n => n.id === id)
  if (!chain) throw Error('검증되지 않은 Wormhole 메인넷입니다.')
  return chain
}
export type WhPair = {
  from: Token; to: Token; origin:string; wid:number; asset:Hex; precision:number; threshold?:boolean
}
const common = ['ETH','BNB','POL','AVAX','WETH','USDC','USDT','WBTC','DAI','WBNB','WSOL','WAVAX','WGLMR']
const rank = (p:WhPair) => {
  const i = common.indexOf(p.from.symbol.toUpperCase())
  return (p.from.address===zeroAddress ? -100 : i<0 ? 100 : i) + (p.wid===whChain(p.from.chainId).wid ? 0 : 25)
}
const cache = new Map<string,WhPair[]>()
export function whPairs(source:number,dest:number):WhPair[] {
  const k = source + ':' + dest
  if (cache.has(k)) return cache.get(k)!
  const a = whChain(source), b = whChain(dest)
  if (!a.peers.includes(dest) || !b.peers.includes(source)) return []
  const pairs:WhPair[] = []
  for (const row of assets) {
    const left = row.tokens.find(t => t[0]===source), right = row.tokens.find(t => t[0]===dest)
    if (!left || !right) continue
    const origin=chains.find(n=>n.wid===row.wid)?.name??row.origin
    const token = (chainId:number, t:(string|number)[]):Token => ({
      chainId, address:getAddress(String(t[1])), symbol:String(t[2]), decimals:row.decimals,
      name:origin + ' 원본 · ' + row.symbol,
    })
    const item = {from:token(source,left),to:token(dest,right),origin,
      wid:row.wid,asset:row.asset as Hex,precision:Math.min(row.decimals,8)}
    pairs.push(item)
    if (row.wid===a.wid && same(item.from.address,a.weth) && row.decimals===18)
      pairs.push({...item,from:{...item.from,address:zeroAddress,symbol:a.symbol,name:a.name+' 네이티브'}})
  }
  pairs.sort((p,q)=>rank(p)-rank(q)||p.from.symbol.localeCompare(q.from.symbol)||p.origin.localeCompare(q.origin))
  cache.set(k,pairs)
  return pairs
}
const tokenA='0x236aa50979D5f3De3Bd1Eeb40E81137F22ab794b',tokenB='0x6c84a8f1c29108F47a79964b5Fe888D4f4D0dE40'
const gatewayA='0x09959798B95d00a3183d20FaC298E4594E599eab',gatewayB='0x1293a54e160D1cd7075487898d65266081A15458'
export const threshold:Record<number,{token:Address;gateway:Address;wrapper:Address}>={
  10:{token:tokenB,gateway:gatewayB,wrapper:'0xeC0a755664271b87002dDa33CA2484B24aF68912'},
  137:{token:tokenA,gateway:gatewayA,wrapper:'0x3362b2B92b331925F09F9E5bCA3E8C43921a435C'},
  8453:{token:tokenA,gateway:gatewayA,wrapper:'0x9EE95E6Bd1B3C5740F105d6fb06b8BDeF64Eec70'},
  42161:{token:tokenB,gateway:gatewayB,wrapper:'0x57723abc582DBfE11Ea01f1A1f48aEE20bD65D73'},
}
const ethTbtc='0x18084fbA666a33d37592fA2633fD49a74DD93a88'
// Keep WTT's direct wrapped-token pairs available. The issuer gateway has a different recipient and VAA payload.
export function whChoices(a:number,b:number){
  const standard=whPairs(a,b)
  if(!(a===1||threshold[a])||![1,8453,42161].includes(b))return standard
  const p=standard.find(p=>p.wid===2&&same(p.from.address,threshold[a]?.wrapper??ethTbtc)&&same(p.to.address,threshold[b]?.wrapper??ethTbtc))
  if(!p)return standard
  const token=(t:Token):Token=>({...t,address:threshold[t.chainId]?.token??getAddress(ethTbtc),name:'Threshold tBTC'})
  return [...standard,{...p,threshold:true,from:token(p.from),to:token(p.to)}]
}
export function whPair(a:number,b:number,token:string,receive:string) {
  const pair=whChoices(a,b).find(p=>same(token,p.from.address)&&same(receive,p.to.address))
  if(!pair)throw Error('선택한 두 체인에서 동일 원본의 Wormhole 토큰을 확인할 수 없습니다.')
  return pair
}
export function whDestinations(id:number) {
  return chains.filter(n=>n.id!==id&&whPairs(id,n.id).length>0)
}

export function installWh(a:number,b:number,rows:WhPair[]){
  const forward=[...whPairs(a,b)],reverse=[...whPairs(b,a)]
  const before=forward.length
  for(const p of rows){
    if(p.from.chainId!==a||p.to.chainId!==b||p.from.decimals!==p.to.decimals)continue
    if(forward.some(t=>same(t.from.address,p.from.address)||same(t.to.address,p.to.address)))continue
    for(const token of [p.from,p.to])if(!p.threshold&&whChain(token.chainId).wid!==p.wid)
      recordWrapper(evmId(token.chainId),token.address,token.symbol,p.origin)
    forward.push(p)
    reverse.push({...p,from:p.to,to:p.from})
  }
  cache.set(a+':'+b,forward)
  cache.set(b+':'+a,reverse)
  return forward.length-before
}
