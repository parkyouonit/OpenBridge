import {MissingFeedEntry,addr,batch,bounded,decimalsOK,json,sdkTokens,symbolOK} from './catalogFeed'
import {customToken,net,networks,options,addWtt,addNtt,knownManager,type PlusChain,type Leg,type Kind} from './whCatalogPlus'

const base='https://api.wormholescan.io/api/v1/'
const keys:Record<string,string>={Bsc:'binance-smart-chain',Klaytn:'klay-token',Avalanche:'avalanche',Arbitrum:'arbitrum-one',Optimism:'optimistic-ethereum',Polygon:'polygon-pos',Seievm:'sei-v2',Near:'near-protocol'}
const platform=(n:PlusChain)=>keys[n.key]||n.key.toLowerCase()
const address=(n:PlusChain,v:any)=>{
  if(typeof v!=='string')return
  if(n.platform==='Evm')return addr(v)
  if(n.platform==='Solana'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)&&!/^1+$/.test(v))return v
  if(n.platform!=='Solana')return customToken(n,'custom:'+v)?.address
}
async function wtt(n:PlusChain,signal:AbortSignal){
  const [tokens,scan]=await Promise.allSettled([sdkTokens(signal),json(base+'wormhole/assets/secured-tokens',signal)])
  const rows=new Map<string,{address:string;symbol:string;origin:string}>()
  const add=(v:unknown,s:unknown,orig:string)=>{
    const a=address(n,v)
    if(a&&symbolOK(s)&&!rows.has(a))rows.set(a,{address:a,symbol:s,origin:orig})
  }
  if(tokens.status==='fulfilled')for(const [,t] of tokens.value.get(n.key)||[]){
    if(t?.address!=='native'&&(!t?.original||networks.some(x=>x.key===t.original)))add(t?.address,t?.symbol,t?.original||n.name)
  }
  const available=scan.status==='fulfilled'&&Array.isArray(scan.value)&&scan.value.length>0
  if(available)for(const t of scan.value){
    if(t?.type==='PORTAL_TOKEN_BRIDGE')add(t.platforms?.[platform(n)],t.symbol?.toUpperCase?.(),'주소 대조 필요')
  }
  if(!available&&tokens.status==='rejected')throw Error('WTT 목록 없음')
  return ()=>{
    const size=addWtt(n,[...rows.values()])
    return {partial:!available||tokens.status==='rejected',note:size?'신규 후보 '+size+'개':'경로는 선택 후 확인'}
  }
}
type Entry={src:Leg;dst:Leg}
export function leg(row:any):Leg|undefined{
  const n=networks.find(t=>t.wid===row?.wormholeChainId)
  if(!n||!['Evm','Solana'].includes(n.platform))return
  const a=address(n,row.token?.address),manager=address(n,row.manager?.address)
  const transceivers=row.manager?.transceivers
  if(!a||!manager||!Array.isArray(transceivers)||!transceivers.length||manager===a)return
  const xc=address(n,transceivers[0]?.address)
  if(!xc||transceivers.some(t=>t?.index!==0||address(n,t.address)!==xc||!['unknown','wormhole'].includes(t.type)))return
  if(!symbolOK(row.token.symbol)||!decimalsOK(row.token.decimals)||!/^\d+\.\d+\.\d+$/.test(row.manager.version))return
  return {key:n.key,address:a,symbol:row.token.symbol,decimals:row.token.decimals,manager,xc,version:row.manager.version}
}
const detail=async(n:PlusChain,a:string,s:AbortSignal)=>{
  const v=await json(base+'ntt/token/'+n.wid+'/'+encodeURIComponent(n.platform==='Evm'?a.toLowerCase():a),s).catch(e=>{
    if(e instanceof MissingFeedEntry)return null
    throw e
  })
  const first=leg(v?.home)
  if(!first||first.key!==n.key||first.address!==a||!knownManager(first))return
  return {first,peers:(Array.isArray(v.peers)?v.peers:[]).map(leg).filter((x:Leg|undefined):x is Leg=>!!x&&knownManager(x))}
}
type Hint={source:PlusChain;token:string;opposite:PlusChain;peer?:string}
function hints(data:any[],a:PlusChain,b:PlusChain){
  const found=new Map<string,Hint>()
  for(const [n,other] of [[a,b],[b,a]]){
    const known=options('NTT',n.key,other.key)
    for(const row of data){
      const token=address(n,row?.platforms?.[platform(n)])
      if(!token||known.some(t=>address(n,t.address)===token))continue
      const peer=address(other,row.platforms[platform(other)])
      found.set(n.key+token,{source:n,token,opposite:other,peer})
    }
  }
  return [...found.values()].sort((a,b)=>Number(!!b.peer)-Number(!!a.peer))
}
async function ntt(a:PlusChain,b:PlusChain,signal:AbortSignal){
  const data=await json(base+'native-token-transfer/token-list',signal)
  if(!Array.isArray(data)||!data.length||data.length>5000||!data.some(t=>t?.platforms))throw Error('NTT 목록 없음')
  const key=(r:Hint)=>r.source.wid+'/'+r.token
  const todo=hints(data,a,b)
  const {selected,advance}=batch('ntt:'+Math.min(a.wid,b.wid)+':'+Math.max(a.wid,b.wid),todo,8,key)
  const pairs:Entry[]=[],keep:string[]=[]
  let failed=0
  await bounded(selected,2,signal,async h=>{
    try{
      const x=await detail(h.source,h.token,signal)
      if(!x)return
      const peers=x.peers.filter((r:Leg)=>r.key===h.opposite.key)
      if(!peers.length&&h.peer){
        const y=await detail(h.opposite,h.peer,signal)
        if(y)peers.push(y.first)
      }
      for(const peer of peers.slice(0,2)){
        if(signal.aborted)return
        const {verifyNttPair}=await import('./whFlow')
        await verifyNttPair(x.first,peer)
        pairs.push({src:x.first,dst:peer});keep.push(key(h))
      }
    }catch{failed++}
  })
  return ()=>{
    const added=addNtt(pairs)
    advance(keep)
    return {partial:failed>0,note:[added?'신규 '+added+'쌍':'',todo.length>selected.length?'순차 확인 중':'',failed?'확인 보류 '+failed+'건':''].filter(Boolean).join(' · ')}
  }
}
export function syncPlus(kind:Kind,from:string,to:string,signal:AbortSignal){
  return kind==='NTT'?ntt(net(from),net(to),signal):wtt(net(from),signal)
}

// Recover a new token by the source asset from its proof. Addresses returned
// by the index are hints until both on-chain managers and peers agree.
export async function recoverNtt(a:PlusChain,b:PlusChain,token:string){
  const t=address(a,token)
  if(!t)return
  const signal=new AbortController().signal
  const home=await detail(a,t,signal)
  if(!home)return
  const peers:Leg[]=home.peers.filter((p:Leg)=>p.key===b.key)
  if(!peers.length){
    const data=await json(base+'native-token-transfer/token-list',signal)
    const row=data.find((x:any)=>address(a,x?.platforms?.[platform(a)])===t)
    const y=address(b,row?.platforms?.[platform(b)])
    const peer=y&&await detail(b,y,signal)
    if(peer)peers.push(peer.first)
  }
  for(const peer of peers.slice(0,2)){
    const {verifyNttPair}=await import('./whFlow')
    await verifyNttPair(home.first,peer)
    addNtt([{src:home.first,dst:peer}])
  }
}
