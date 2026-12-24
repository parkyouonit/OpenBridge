import {erc20Abi,type Address,type Hex} from 'viem'
import {addr,bounded,decimalsOK,json,symbolOK} from './catalogFeed'
import {assetList,exclusions,installPairs,type Pair} from './officialAssets'
import {routers,read,standard} from './officialBridge'
import {checkMapping,endpoints,zkVault,zkVault2} from './officialTokenEngine'
import {client} from './liEngine'
import {same} from './liCatalog'
import {opIds} from './superchain'

const arbitrum='https://tokenlist.arbitrum.io/ArbTokenLists/'
const superchain='https://static.optimism.io/optimism.tokenlist.json'
const sources:Record<number,string[]>={
  42161:['arbitrum_token_token_list','arbed_full','arbed_coinmarketcap','arbed_coingecko','arbed_uniswap_labs_default'].map(n=>arbitrum+n+'.json'),
  42170:['42170_arbed_uniswap_labs_default','42170_arbed_uniswap_labs','42170_arbed_coinmarketcap'].map(n=>arbitrum+n+'.json'),
  ...Object.fromEntries(opIds.map(id=>[id,[superchain]])),
  59144:['https://raw.githubusercontent.com/Consensys-Incorporated/linea-token-list/main/json/linea-mainnet-token-shortlist.json'],
  5000:['https://token-list.mantle.xyz/mantle.tokenlist.json'],
  534352:['https://scroll-tech.github.io/token-list/scroll.tokenlist.json'],
}
type Candidate={id:number;a:Address;b:Address;symbol:string;decimals:number}
type Row={chainId:number;address:string;symbol:string;decimals:number;l1Address?:string;l2Address?:string;extensions?:any;extension?:any;tokenType?:string[]}
const native=(h:string)=>/^0x0{36}/i.test(h)
export function candidates(id:number,rows:Row[]){
  const result:Candidate[]=[]
  const main=rows.filter(t=>t?.chainId===1&&addr(t.address))
  const known=assetList(id),excluded=exclusions(id)
  const skip=new Set([...known.flatMap(t=>[t.one.address,t.two.address]),...excluded.flatMap(t=>[t.l1,t.l2])].map(s=>s.toLowerCase()))
  const primary=(x:Row)=>x.extensions?.opTokenId??x.extensions?.scrollTokenId
  const seen=new Set<string>()
  for(const t of rows){
    if(!t||!symbolOK(t.symbol)||!decimalsOK(t.decimals)||id!==324&&t.chainId!==id)continue
    const b=addr(id===324?t.l2Address:t.address)
    if(!b||native(b)||skip.has(b.toLowerCase()))continue
    let a:Address|undefined
    if(id===324)a=addr(t.l1Address)
    else if(id===42161||id===42170)a=addr(t.extensions?.bridgeInfo?.[1]?.tokenAddress)
    else if(id===59144&&t.extension?.rootChainId===1&&t.tokenType?.includes('canonical-bridge'))a=addr(t.extension.rootAddress)
    else if(opIds.includes(id)||id===5000||id===534352){
      const peers=main.filter(x=>x.decimals===t.decimals&&(id===5000?
        x.symbol===t.symbol&&same(x.extensions?.optimismBridgeAddress,routers[id][0])&&same(t.extensions?.optimismBridgeAddress,standard):
        !!primary(t)&&primary(x)===primary(t)))
      if(peers.length!==1)continue
      a=addr(peers[0].address)
    }
    if(!a||native(a)||skip.has(a.toLowerCase())||seen.has(a+b))continue
    seen.add(a+b)
    if(known.some(x=>x.one.symbol.toLowerCase()===t.symbol.toLowerCase()||x.two.symbol.toLowerCase()===t.symbol.toLowerCase()))continue
    result.push({id,a,b,symbol:t.symbol,decimals:t.decimals})
  }
  return result
}
async function metadata(id:number,address:Address){
  const c=client(id)
  const [chain,decimals,symbol]=await Promise.all([c.getChainId(),c.readContract({address,abi:erc20Abi,functionName:'decimals'}),c.readContract({address,abi:erc20Abi,functionName:'symbol'})])
  if(id!==chain||!symbolOK(symbol)||!decimalsOK(decimals))throw Error('단위 또는 체인 불일치')
  return {address,chainId:id,decimals,symbol,name:symbol+' · 공식 경로 확인'}
}
export async function verifyOfficial({id,a,b,symbol,decimals}:Candidate):Promise<Pair>{
  const [one,two]=await Promise.all([metadata(1,a),metadata(id,b)])
  if(one.decimals!==decimals||two.decimals!==decimals||two.symbol!==symbol||one.symbol!==symbol)throw Error('원본 토큰 대조 실패')
  const pair:Pair={id,one,two,mode:id===59144?'linea':id===534352?'scroll':id===324?'zk':[42161,42170].includes(id)?'arb':'op'}
  if(pair.mode==='arb'||pair.mode==='scroll'){
    const [left,right]=endpoints(pair),arb=pair.mode==='arb'
    const gateway=(n:number,c:Address,t:Address)=>read(n,c,(arb?'getGateway':'getERC20Gateway')+'(address) view returns(address)',[t])
    const [p,q]=await Promise.all([gateway(1,left,a),gateway(id,right,arb?a:b)])
    pair.parent=addr(p);pair.child=addr(q)
    if(!pair.parent||!pair.child||!assetList(id).some(t=>t.mode===pair.mode&&same(t.parent,p)&&same(t.child,q)))throw Error('검토되지 않은 게이트웨이')
  }else if(id===324){
    pair.asset=await read(1,zkVault,'assetId(address) view returns(bytes32)',[a]) as Hex
    if(!/^0x[0-9a-f]{64}$/i.test(pair.asset)||!BigInt(pair.asset))throw Error('자산 ID 불일치')
    const source=await read(id,zkVault2,'originChainId(bytes32) view returns(uint256)',[pair.asset])
    if(source===324n)pair.mode='zkNative'
  }
  await checkMapping(pair,true)
  return pair
}
const cursor='bridge:catalog:zkPage'
let zkPage=2
try{
  const v=Number(localStorage.getItem(cursor))
  if(Number.isInteger(v)&&v>=2&&v<=100&&v%2===0)zkPage=v
}catch{}
const checked=new Map<string,number>()
export async function syncOfficial(id:number,signal:AbortSignal){
  const urls=id===324?[...new Set([1,zkPage,Math.min(100,zkPage+1)])].map(n=>'https://block-explorer-api.mainnet.zksync.io/tokens?limit=100&page='+n):sources[id]
  if(!urls?.length)throw Error('토큰 목록이 없는 체인입니다.')
  const all=await Promise.allSettled(urls.map(async url=>{
    const value=await json(url,signal)
    const rows=Array.isArray(value)?value:value?.tokens||value?.items
    if(!Array.isArray(rows)||!rows.length||rows.length>20000||!rows.some(x=>addr(x?.address||x?.l2Address)))throw Error('잘못된 목록')
    return rows
  }))
  const rows=all.flatMap(r=>r.status==='fulfilled'?r.value:[])
  if(!rows.length)throw Error('공식 목록 조회 실패')
  const todo=candidates(id,rows).sort((a,b)=>(checked.get(id+a.b)||0)-(checked.get(id+b.b)||0))
  const admitted:Pair[]=[]
  let skipped=0
  await bounded(todo.slice(0,12),2,signal,async row=>{
    try{admitted.push(await verifyOfficial(row))}
    catch{skipped++}
    checked.set(id+row.b,Date.now())
  })
  return ()=>{
    if(id===324&&all.every(r=>r.status==='fulfilled')){
      zkPage=zkPage>=100?2:zkPage+2
      try{localStorage.setItem(cursor,String(zkPage))}catch{}
    }
    const added=installPairs(id,admitted)
    return {partial:all.some(r=>r.status==='rejected')||skipped>0||todo.length>12,
      note:[added?'신규 '+added+'개':'',skipped?'검증 보류 '+skipped+'개':'',todo.length>12?'순차 확인 중':''].filter(Boolean).join(' · ')}
  }
}

export async function recoverOfficial(id:number,one:string,two:string){
  const a=addr(one),b=addr(two)
  if(!a||!b||!routers[id]||exclusions(id).some(x=>same(x.l1,a)||same(x.l2,b)))throw Error('공식 주소 확인 필요')
  const token=await metadata(1,a)
  return verifyOfficial({id,a,b,symbol:token.symbol,decimals:token.decimals})
}
