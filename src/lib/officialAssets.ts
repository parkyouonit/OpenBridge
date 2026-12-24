import { getAddress, zeroAddress, type Address, type Hex } from 'viem'
import { network, same, type Token } from './liCatalog'
import catalog from './officialAssets.json'
import { opIds } from './superchain'
export const officialIds=[59144,42161,8453,10,324,534352,5000,42170,...opIds.filter(id=>id!==10&&id!==8453)]

// Abstract's migration bridge currently permits ETH withdrawal only.
export const officialTokenIds=[...officialIds,137,252,2741]
export function officialDirection(from:number,to:number){
  return to!==2741&&((from===1&&officialTokenIds.includes(to))||(to===1&&officialTokenIds.includes(from)))
}
export type Mode='fraxGas'|'pos'|'eth'|'opNative'|'snx'|'lineaNative'|'linea'|'arb'|'op'|'customOp'|'scroll'|'mnt'|'zk'|'zkNative'
export type Pair={id:number;one:Token;two:Token;mode:Mode;parent?:Address;child?:Address;asset?:Hex;blocked?:string}
const table=new Map<number,Pair[]>()
const priority=['ETH','MNT','USDC','USDT','DAI','WBTC','WETH','WSTETH','LINEA','ARB','ZK','LINK','PEPE','UNI','AAVE']
const rank=(t:Pair)=>{const r=priority.indexOf(t.one.symbol.toUpperCase());return t.mode==='eth'?-1:t.blocked?1000:r<0?100:r}
function asset(id:number,address:string,symbol:string,name:string,decimals:number):Token{
  return {chainId:id,address:getAddress(address),symbol,name,decimals}
}
export function assetList(id:number):Pair[]{
  if(!table.has(id)){
    const rows:Pair[]=id===252?[{id,mode:'fraxGas',
      one:asset(1,'0x3432B6A60D23Ca0dFCa7761B7ab56459D9C964D0','FXS','Frax Share',18),
      two:asset(252,zeroAddress,'FRAX','Fraxtal native FRAX',18)}]:id===137?[]:[{id,mode:'eth',one:asset(1,zeroAddress,'ETH','Ether',18),
      two:asset(id,id===5000?'0xdeaddeaddeaddeaddeaddeaddeaddeaddead1111':zeroAddress,'ETH','Ether',18)}]
    for(const row of catalog.verified){
      if(row[0]!==id)continue
      const [,a,b,s,t,d,n,kind,x,y]=row as [number,string,string,string,string,number,string,Mode,string?,string?]
      const pair:Pair={id,mode:kind,one:asset(1,a,s,n,d),two:asset(id,b,t,n,d)}
      if(x&&y){pair.parent=getAddress(x);pair.child=getAddress(y)}
      else if(x)pair.asset=x as Hex
      rows.push(pair)
    }
    rows.sort((a,b)=>rank(a)-rank(b)||a.one.symbol.localeCompare(b.one.symbol))
    table.set(id,rows)
  }
  return table.get(id)!
}
export function assetWarning(p:Pair){
  if(p.id===2741)return '제한 운영 중인 Abstract에서 ETH를 출금합니다. 증명 생성 후 Ethereum에서 직접 수령하세요.'
  if(p.mode==='fraxGas')return 'Ethereum FXS와 Fraxtal 가스 토큰 FRAX를 1:1로 전송합니다. Ethereum의 기존 FRAX와 다른 자산입니다. 가스비를 남겨 두세요.'
  if(p.id===252&&p.two.symbol==='LFRAX')return '기존 Ethereum FRAX는 Fraxtal에서 LFRAX로 받습니다. 가스 토큰 FRAX와 다른 자산입니다.'
  if(p.mode==='pos')return 'Polygon PoS 등록 토큰입니다. Ethereum 출금은 체크포인트가 확정된 뒤 같은 지갑으로 직접 수령합니다.'
  if(p.mode==='snx')return 'Synthetix는 Ethereum 이용을 권장합니다. OP에서 출금할 때는 출금 가능 잔액과 확정 대기 기간을 확인하세요.'
  if(p.mode==='opNative'||p.mode==='lineaNative')return '원본은 L2에 있으며 Ethereum에서는 래핑 토큰으로 수령합니다.'
  if(p.one.symbol==='USDC (Solana WTT)')return 'Solana 원본을 Wormhole로 옮긴 USDC입니다. L2에서는 한 번 더 래핑됩니다. 거래소 입금용으로 사용하지 마세요.'
  if(p.one.symbol==='PEPE Community')return 'PEPE Community 자산입니다. 같은 티커를 쓰는 다른 PEPE와 계약 주소가 다릅니다.'
  if(p.one.symbol==='ZKJ (Polyhedra)')return '토큰 계약의 티커는 ZK입니다. Polyhedra Network의 ZKJ이며 ZKsync ZK와 구분하세요.'
  return ''
}
export function exclusions(id:number){
  return catalog.excluded.filter(t=>t[0]===id).map(([,symbol,l1,l2,reason])=>({symbol:String(symbol),l1:String(l1),l2:String(l2),reason:String(reason)}))
}
export function pairByAddress(a:number,b:number,token:string,receive?:string){
  const id=a===1?b:b===1?a:0
  if(!id||b===2741)return
  return assetList(id).find(p=>same(a===1?p.one.address:p.two.address,token)&&
    (!receive||same(a===1?p.two.address:p.one.address,receive)))
}
export function tokenSide(pair:Pair,id:number){return id===1?pair.one:pair.two}
export function requirePair(a:Token,b:Token){
  const pair=pairByAddress(a.chainId,b.chainId,a.address,b.address)
  if(!pair||!pair.id||!network(pair.id)||[a,b].some(t=>{
    const v=tokenSide(pair,t.chainId)
    return v.symbol!==t.symbol||v.decimals!==t.decimals
  }))throw Error('공식 토큰 주소 또는 단위가 일치하지 않습니다. 두 체인을 다시 확인하세요.')
  return pair
}

export function installPairs(id:number,rows:Pair[]){
  const before=assetList(id),all=[...before]
  for(const p of rows){
    if(p.id!==id||p.one.chainId!==1||p.two.chainId!==id||p.one.decimals!==p.two.decimals)continue
    if(all.some(r=>same(r.one.address,p.one.address)||same(r.two.address,p.two.address)||same(r.one.symbol,p.one.symbol)))continue
    if(exclusions(id).some(r=>same(r.l1,p.one.address)||same(r.l2,p.two.address)))continue
    all.push(p)
  }
  if(all.length!==before.length)table.set(id,all)
  return all.length-before.length
}
