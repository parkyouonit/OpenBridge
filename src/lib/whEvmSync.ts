import {erc20Abi,getAddress,zeroAddress,type Hex,type Address} from 'viem'
import {client} from './liEngine'
import {addr,batch,bounded,decimalsOK,json,symbolOK} from './catalogFeed'
import {same,type Token} from './liCatalog'
import {whAbi,universal} from './wormhole'
import {whChain,whChains,whPairs,installWh,type WhPair} from './wormholeCatalog'
type Origin={wid:number;asset:Hex}
const key=(o:Origin)=>o.wid+'/'+o.asset
const multi='0xcA11bde05977b3631167028862bE2a173976CA11'
export function origins(data:any):Origin[]{
  if(!Array.isArray(data?.entries)||!data.entries.length||data.entries.length>10000)throw Error('원본 목록 없음')
  const out=new Map<string,Origin>()
  for(const item of data.entries){
    const wid=Number(item?.originChainId),asset=item?.originAddress
    if(Number.isInteger(wid)&&wid>0&&wid<65536&&typeof asset==='string'&&/^0x[0-9a-fA-F]{64}$/.test(asset)&&BigInt(asset)){
      const o={wid,asset:asset.toLowerCase() as Hex}
      out.set(key(o),o)
    }
  }
  if(!out.size)throw Error('원본 주소 확인 필요')
  return [...out.values()]
}
async function registered(id:number,peer:number,list:Origin[]){
  const n=whChain(id),other=whChain(peer),c=client(id),contract={address:getAddress(n.bridge),abi:whAbi}
  const [chain,wid,core,remote]=await Promise.all([c.getChainId(),c.readContract({...contract,functionName:'chainId'}),
    c.readContract({...contract,functionName:'wormhole'}),c.readContract({...contract,functionName:'bridgeContracts',args:[other.wid]})])
  if(chain!==id||wid!==n.wid||!same(core,n.core)||!same(remote,universal(other.bridge)))throw Error('WTT 체인 확인 실패')
  const result=new Map<string,Address>()
  const wrapped=list.filter(t=>t.wid!==n.wid)
  for(const o of list)if(o.wid===n.wid&&/^0x0{24}/.test(o.asset)){
    const a=addr('0x'+o.asset.slice(-40))
    if(a)result.set(key(o),a)
  }
  for(let i=0;i<wrapped.length;i+=100){
    const chunk=wrapped.slice(i,i+100)
    const found=await c.multicall({multicallAddress:multi,batchSize:0,allowFailure:true,contracts:
      chunk.map(o=>({...contract,functionName:'wrappedAsset' as const,args:[o.wid,o.asset] as const}))})
    if(found.some(s=>s.status!=='success'))throw Error('WTT 등록 조회 실패')
    found.forEach((x,j)=>{const a=addr(x.result);if(a)result.set(key(chunk[j]),a)})
  }
  return result
}
async function inspect(id:number,address:Address,o:Origin):Promise<Token>{
  const n=whChain(id),c=client(id),target={address,abi:erc20Abi}
  const [symbol,decimals,wrapped]=await Promise.all([
    c.readContract({...target,functionName:'symbol'}),c.readContract({...target,functionName:'decimals'}),
    c.readContract({address:getAddress(n.bridge),abi:whAbi,functionName:'isWrappedAsset',args:[address]})])
  if(!symbolOK(symbol)||!decimalsOK(decimals)||wrapped===(n.wid===o.wid))throw Error('토큰 확인 실패')
  if(wrapped){
    const [w,a]=await Promise.all([c.readContract({address,abi:whAbi,functionName:'chainId'}),
      c.readContract({address,abi:whAbi,functionName:'nativeContract'})])
    if(w!==o.wid||!same(a,o.asset))throw Error('원본 불일치')
  }else if(!same(universal(address),o.asset))throw Error('원본 주소 불일치')
  return {address,symbol,decimals,chainId:id,name:symbol+' · WTT'}
}
export async function syncWhEvm(a:number,b:number,signal:AbortSignal,_force=false){
  const data=await json('https://api.wormholescan.io/v1/governor/token_list',signal)
  const have=new Set(whPairs(a,b).map(key)),wa=whChain(a),wb=whChain(b)
  if(!wa.peers.includes(b)||!wb.peers.includes(a))throw Error('체인 미등록')
  const priority=(t:Origin)=>[wa.wid,wb.wid,1].includes(t.wid)?0:1
  const source=origins(data).filter(t=>!have.has(key(t))).sort((x,y)=>priority(x)-priority(y))
  const {selected,advance}=batch('wtt:'+Math.min(a,b)+':'+Math.max(a,b),source,300,key)
  const [left,right]=await Promise.all([registered(a,b,selected),registered(b,a,selected)])
  const pairs:WhPair[]=[],again:string[]=[]
  const common=selected.filter(o=>left.has(key(o))&&right.has(key(o)))
  await bounded(common.slice(0,12),2,signal,async o=>{
    const k=key(o)
    try{
      const [from,to]=await Promise.all([inspect(a,left.get(k)!,o),inspect(b,right.get(k)!,o)])
      if(from.decimals!==to.decimals||[from.address,to.address].includes(zeroAddress))throw Error('단위 불일치')
      const origin=whChains.find(n=>n.wid===o.wid)?.name||'Wormhole '+o.wid
      pairs.push({...o,origin,from,to,precision:Math.min(from.decimals,8)})
    }catch{again.push(k)}
  })
  return ()=>{
    const added=installWh(a,b,pairs)
    advance([...common.slice(12).map(key),...pairs.map(key)])
    return {partial:again.length>0,note:(added?'신규 '+added+'개 · ':'')+(source.length>selected.length?'순차 확인':'등록 확인')}
  }
}

// Rebuild a pair from canonical contracts when the sender used a different
// browser or the discovery scan has not reached this asset yet.
export async function recoverWh(a:number,b:number,left:string,right:string):Promise<WhPair>{
  const l=addr(left),r=addr(right),n=whChain(a)
  if(!l||!r||!n.peers.includes(b)||!whChain(b).peers.includes(a))throw Error('미확인 WTT 기록')
  const c=client(a),wrapped=await c.readContract({address:getAddress(n.bridge),abi:whAbi,functionName:'isWrappedAsset',args:[l]})
  const o:Origin=wrapped?{wid:await c.readContract({address:l,abi:whAbi,functionName:'chainId'}),
    asset:await c.readContract({address:l,abi:whAbi,functionName:'nativeContract'})}:{wid:n.wid,asset:universal(l)}
  const [src,dst]=await Promise.all([registered(a,b,[o]),registered(b,a,[o])])
  if(!same(src.get(key(o)),l)||!same(dst.get(key(o)),r))throw Error('원본 등록 주소 불일치')
  const [from,to]=await Promise.all([inspect(a,l,o),inspect(b,r,o)])
  if(from.decimals!==to.decimals)throw Error('양쪽 단위 불일치')
  const p:WhPair={...o,from,to,origin:whChains.find(x=>x.wid===o.wid)?.name||'Wormhole '+o.wid,precision:Math.min(8,from.decimals)}
  installWh(a,b,[p])
  const known=whPairs(a,b).find(t=>same(t.from.address,left)&&same(t.to.address,right))
  if(!known)throw Error('기존 경로와 충돌하는 WTT 자산입니다.')
  return known
}
