import { VERIFIED_BRIDGE_DEPLOYMENTS } from '../bridgeAssets'
import { addressKey, identify, knownAssets, labels, rank } from './assetIdentity'
import { assetKey, chainOptions, connectedTransfers, findCoins, type Asset, type Chain, type Directory } from './bridgeFinder'
import { knownNetwork, nets } from './liCatalog'
import { assetList, officialTokenIds } from './officialAssets'
import { circleNetworks } from './circleCatalog'
import { chilizNetworks } from './issuerBridges'
import { oftNetworks, oftSources } from './verifiedOft'
import { reviews } from './routeReviews'
import { threshold } from './wormholeCatalog'
import plus from './whPlusRegistry.json'
import wtt from './wormholeTokens.json'
import orders from './dlnRoutes.json'
import pinned from './quoteTargets.json'
import twoTransfers from './twoTransfers.json'
import extraTransfers from './extraTransfers.json'

export type Source = Asset & { chain:string; id:string; kind:keyof typeof rank; aliases?:Set<string> }
export type Group = { key:string; symbol:string; sources:Source[]; terms:string }
const popular = ['ETH','USDT','USDC','CHZ','SOL','WETH','BNB','WBTC','BTC','WSOL','USDT0','DAI','STETH','WSTETH','ON','WON']
const priority=(symbol:string)=>popular.includes(symbol)?popular.indexOf(symbol):popular.length
// A group is a search aid only. Even similarly named assets such as USDC.e
// and USDC remain separate. A transaction always needs a chain and address.
export const symbolKey=(symbol:string)=>symbol.trim().toUpperCase().replaceAll('₮','T')
export function makeCoinDirectory(chains:Map<string,Chain>,data:Directory){
  const byChain=new Map<string,Map<string,Source>>()
  const byLayer=new Map<string,string>(), byWh=new Map<string,string>(), byCcip=new Map<string,string>()
  function put(chain:string|undefined,address:string,symbol:string,name?:string,trusted=true){
    const n=chain&&chains.get(chain)
    if(!n||!address||!symbol?.trim())return
    const entries=byChain.get(n.id)!
    const id=assetKey(n,address)
    let item=entries.get(id)
    if(!item){
      const info=identify({chain:n.id,address})
      item={chain:n.id,address,id,symbol:info.symbol||symbol,name,kind:info.kind}
      entries.set(id,item)
    }
    if(name&&!item.name)item.name=name
    if(trusted&&symbolKey(item.symbol)!==symbolKey(symbol))(item.aliases??=new Set()).add(symbol)
  }
  // Collect exact deployments without expanding every source/destination pair.
  for(const {value} of chainOptions(chains)){
    const n=chains.get(value)!
    byChain.set(n.id,new Map())
    if(n.layer)byLayer.set(n.layer.key,n.id)
    if(n.wh)byWh.set(n.wh.key,n.id)
    if(n.ccip)byCcip.set(n.ccip.key,n.id)
    const gas=(n.evm?knownNetwork(n.evm)?.symbol:undefined)||n.wh?.symbol||oftNetworks.find(o=>o.id===n.evm)?.gas||n.layer?.nativeSymbol
    for(const t of findCoins(n,n,data))put(n.id,t.address,t.symbol)
    for(const t of oftSources(n.id))if(t.token==='native')put(n.id,t.token,t.symbol)
    if(gas)put(n.id,'native',gas)
    for(const t of oftSources(n.id))put(n.id,t.token,t.symbol)
  }
  for(const n of circleNetworks)put('evm:'+n.id,n.token,'USDC','USD Coin')
  for(const n of chilizNetworks)put(n.evm?'evm:'+n.evm:n.key,n.address,'CHZ','Chiliz')
  for(const id of officialTokenIds)for(const {one,two,blocked} of assetList(id))if(!blocked){
    put('evm:1',one.address,one.symbol,one.name)
    put('evm:'+id,two.address,two.symbol,two.name)
  }
  for(const {tokens} of wtt)for(const [id,address,symbol] of tokens)put('evm:'+id,String(address),String(symbol))
  for(const [id,t] of Object.entries(threshold))put('evm:'+id,t.token,'tBTC')
  for(const {src} of plus.ntt)put(byWh.get(src.key),src.address,src.symbol)
  for(const t of plus.wtt)put(byWh.get(t.key),t.address,t.symbol)
  for(const {from:t} of orders.pairs)put('evm:'+t.chainId,t.address,t.symbol)
  for(const [leg] of [...twoTransfers,...extraTransfers])put(leg.from,leg.token,leg.symbol)
  for(const r of reviews)put(r.src,r.token,r.symbol)
  for(const [symbol,deployments] of Object.entries(data.ccip?.tokens??{}))
    for(const [key,d] of Object.entries(deployments))put(byCcip.get(key),d.tokenAddress,symbol,undefined,false)
  for(const t of [...VERIFIED_BRIDGE_DEPLOYMENTS,...(data.metadata||[])]){
    if(t.type==='OFT'||t.innerTokenAddress)put(byLayer.get(t.chainKey),t.innerTokenAddress||t.address,t.symbol,t.name,false)
  }
  for(const t of data.assets||[])if(!t.native)put(byLayer.get(t.chain),t.address,t.symbol,t.name,false)
  for(const [id,list] of data.li||[])for(const t of list)if(t.chainId===id)put('evm:'+id,t.address,t.symbol,t.name,false)
  // Include issued assets without a known lane, e.g. native Tether on Kaia.
  for(const id of byChain.keys())for(const [address,t] of knownAssets(id)??[])
    if(t.symbol)put(id,address,t.symbol)
  return byChain
}

export function groupCoins(directory:ReturnType<typeof makeCoinDirectory>,showUnknown:boolean){
  const groups=new Map<string,Group>()
  for(const items of directory.values())for(const t of items.values()){
    if(!showUnknown&&t.kind==='unknown')continue
    const key=symbolKey(t.symbol)
    const g=groups.get(key)??{key,symbol:t.symbol,sources:[],terms:''}
    g.sources.push(t)
    groups.set(key,g)
  }
  for(const g of groups.values()){
    g.sources.sort((x,y)=>rank[x.kind]-rank[y.kind]||Number(y.id==='native')-Number(x.id==='native'))
    g.symbol=g.sources[0].symbol
    g.terms=[...new Set(g.sources.flatMap(t=>[t.name,...t.aliases??[]]).filter(Boolean))].join(' ')
  }
  return [...groups.values()].sort((a,b)=>priority(a.key)-priority(b.key)||
    rank[a.sources[0].kind]-rank[b.sources[0].kind]||a.key.localeCompare(b.key))
}

// Keep opaque mint IDs case-sensitive even in the cross-chain search.
export function addressMatches(directory:ReturnType<typeof makeCoinDirectory>,term:string){
  if(term.length<20)return
  const hits:Source[]=[]
  for(const [chain,items] of directory){
    const key=addressKey(chain,term)
    if(chain==='aptos'||chain==='sui'){
      for(const t of items.values())if(addressKey(chain,t.address)===key)hits.push(t)
    }else{
      const t=items.get(key)
      if(t)hits.push(t)
    }
  }
  return hits.length||/^0x[\da-f]{40}$/i.test(term)||/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(term)?hits:undefined
}

export type Destination = { id:string; note:string; order:number }
const quoteTargets:Record<string,string>=pinned
// Reuse the execution catalog, including its blocked lanes and exact multi-leg checks.
// Resolve locally and lazily. A generic swap input never proves a route.
export function* destinations(source:Source,chains:Map<string,Chain>,data:Directory,showUnknown:boolean){
  const a=chains.get(source.chain)
  if(!a||(!showUnknown&&identify(source).kind==='unknown'))return
  const local={...data,li:undefined}
  const input=a.evm?data.li?.get(a.evm)?.find(t=>t.chainId===a.evm&&assetKey(a,t.address)===source.id):undefined
  const allowed=(chain:string,address:string)=>showUnknown||identify({chain,address}).kind!=='unknown'
  function destination(a:Chain,b:Chain):Destination|undefined{
    const coin=findCoins(a,b,local,source.id)[0]
    const rows:Destination[]=[]
    function add(order:number,note:string,t?:Asset){
      if(t&&!allowed(b.id,t.address))return
      const info=t&&identify({chain:b.id,address:t.address})
      rows.push({id:b.id,note:note+(t&&info?' · '+(info.symbol||t.symbol)+' · '+labels[info.kind]:''),order})
    }
    // If multiple providers serve one destination, preview a canonical route first.
    const routes=[...(coin?.routes??[])].sort((x,y)=>Number(y.key.startsWith('canonical:'))-Number(x.key.startsWith('canonical:')))
    for(const r of routes){
      if(!r.launch)continue
      if(!r.receive)add(4,'수령 주소 확인 필요')
      else if(r.conditional)add(3,'한도 확인',r.receive)
      else if(r.key.startsWith('dln:'))add(2,'교환 견적',r.receive)
      else if(coin?.review?.state==='access')add(3,'권한 필요',r.receive)
      else add(0,r.name,r.receive)
    }
    if(coin?.journey){
      const steps=connectedTransfers(coin,chains,local)
      if(steps?.every((s,i)=>allowed(coin.journey![i].to,s.receive))){
        const last=steps[steps.length-1]
        const quote=coin.journey.some(s=>s.path.startsWith('lifi:'))
        add(quote?2:1,steps.slice(0,-1).map(s=>s.to).join(' · ')+' 경유'+(quote?' · 견적 필요':''),
          {address:last.receive,symbol:last.end})
      }
    }
    if(!rows.length&&input&&b.evm&&nets.has(b.evm)&&a.evm!==239&&b.evm!==239&&b.evm!==8822&&
       coin?.review?.state!=='none'&&coin?.review?.state!=='pending'){
      const target=quoteTargets[[a.evm,input.address.toLowerCase(),b.evm].join(':')]
      const targets=target?[target]:coin?.review?.state==='quote'?coin.review.targets:[]
      if(targets.some(t=>allowed(b.id,t)))add(2,'LI.FI · 견적 필요')
    }
    const first=rows.sort((x,y)=>x.order-y.order)[0]
    if(first&&rows.length>1)first.note+=' 외 '+(rows.length-1)+'개'
    return first
  }
  for(const {value} of chainOptions(chains))if(a.id!==value)yield destination(a,chains.get(value)!)
}
