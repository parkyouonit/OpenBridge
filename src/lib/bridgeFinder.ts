import { reviewPair, type Review } from './routeReviews'
import dlnRoutes from './dlnRoutes.json'
import twoTransfers from './twoTransfers.json'
import extraTransfers from './extraTransfers.json'
import quoteTargets from './quoteTargets.json'
import { isAddress, zeroAddress } from 'viem'
import { VERIFIED_BRIDGE_DEPLOYMENTS } from '../bridgeAssets'
import { choices, type Catalog, type Network } from './ccipNetworks'
import { unavailable } from './ccipSupport'
import { chilizBridge, chilizNetworks, projectPairs } from './issuerBridges'
import { abstractWithdrawal, oftNetworks, oftPaths, blockedDirect, stationName, issuerNotice } from './verifiedOft'
import { altEndpoint, unavailableLane } from './bridgeFees'
import { circleNetworks, circleRoute } from './circleCatalog'
import { layerTerms, stargateLink, type LayerAsset } from './layerDirectory'
import { native, nets, opOnly, type Token } from './liCatalog'
import { assetList, assetWarning, officialTokenIds, tokenSide } from './officialAssets'
import { OROCHI } from './orochiCcip'
import { wttReceipt, idOf, networks, options, toList, type Kind, type PlusChain } from './whCatalogPlus'
import { whChains, whChoices } from './wormholeCatalog'
import { conversions, stEth, type Direction } from './wrapCatalog'
import type { BridgeMetadataRow } from './bridgeMetadata'
import type { Shortcut } from './recentRoutes'
import type { LayerTarget } from './layerResume'
import type { BridgeBackendChain } from './stargateBackend'

export type Directory = {
  layer: BridgeBackendChain[]
  assets?: LayerAsset[]
  metadata?: BridgeMetadataRow[]
  ccip?: Catalog
  li?: Map<number, Token[]>
}
export type Chain = {
  id: string
  name: string
  terms: string
  evm?: number
  layer?: BridgeBackendChain
  wh?: PlusChain
  ccip?: Network
}
export type Asset = { symbol: string; address: string; name?: string }
export type Launch =
  | { type: 'transfer'; route: Shortcut }
  | { type: 'chiliz'; from: string; to: string; path?: string }
  | { type: 'plus'; kind: Kind; from: string; to: string; token: string }
  | { type: 'conversion'; pair: string; mode: Direction | 'bridge' }
export type Candidate = {
  key: string
  name: string
  note: string
  receive?: Asset
  conditional?: boolean
  launch?: Launch
  external?: string
  project?: string
  documentation?: string
}
export type Journey=(typeof twoTransfers)[number]
const transfers = new Map<string,Journey[]>()
for(const steps of [...twoTransfers,...extraTransfers]){
  if(steps.length<2||steps.length>3)continue
  const k=steps[0].from+'>'+steps[steps.length-1].to
  transfers.set(k,[...(transfers.get(k)||[]),steps])
}
const exactQuoteTargets:Record<string,string> = quoteTargets
export type Coin = Asset & { review?:Review; journey?:Journey; id: string; routes: Candidate[]; li?: Token; aliases: Set<string> }
export type Selection = { from: string; to: string; token: string; receive?: string; symbol?: string }
export const initialSelection: Selection = { from: '', to: '', token: '' }

const aliases: Record<string,string> = {
  1:'이더리움 eth', 42161:'아비트럼 arb arbitrum one', 42170:'아비트럼 노바', 59144:'리네아 라인아',
  10:'옵티미즘 optimism', 8453:'베이스', 56:'비앤비 bnb bsc 바이낸스', 534352:'스크롤', 324:'지케이싱크',
  5000:'맨틀', 8217:'카이아 klaytn kaia', 137:'폴리곤 matic', 43114:'아발란체', 130:'유니체인',
  999:'하이퍼리퀴드 hype', 143:'모나드', solana:'솔라나 sol', aptos:'앱토스 apt', sui:'수이',
  88888:'칠리즈 칠리즈체인 chiliz chain chz', 4663:'로빈후드 robinhood chain',
}
const commonChains = ['evm:1','evm:56','evm:42161','evm:8453','solana','evm:10','evm:999','evm:137','evm:59144']
const commonCoins = ['ETH','BNB','SOL','USDC','USDT','USDT0','GHO','CHZ','WETH','WBTC','DAI','WSTETH','W','ZETA','ON','WON','TREAD']
const rank = (order: string[], key: string) => order.includes(key) ? order.indexOf(key) : order.length

// Non-EVM IDs (notably Aptos chain 1 and Fogo) are in separate namespaces.
export function chainIndex(data: Directory) {
  const map = new Map<string,Chain>()
  function put(name: string, key: string, evm?: number) {
    const id = evm ? 'evm:' + evm : key.toLowerCase()
    const chain: Chain = map.get(id) || { id, evm, name: evm === 56 ? 'BNB Chain' : name,
      terms: [aliases[evm ?? id], evm, id].join(' ') }
    chain.terms += ' ' + key + ' ' + name
    map.set(id,chain)
    return chain
  }
  for (const n of nets.values()) put(n.name,n.key,n.id)
  for (const n of opOnly) put(n.name,n.key,n.id)
  for (const n of circleNetworks) put(n.name,n.name,n.id)
  for (const n of networks) {
    const name = n.platform === 'Cosmwasm' ? n.name + ' · Cosmos' : n.name
    put(name,n.key,n.platform === 'Evm' ? n.id : undefined).wh = n
  }
  // Pinned deployments work even while the directory is being refreshed.
  for (const n of chilizNetworks) put(n.name,n.key,n.evm)
  for (const n of oftNetworks) put(n.name,n.key,n.id)
  for (const n of data.layer) {
    const evm = !n.family || n.family === 'evm'
    if (evm && (!Number.isSafeInteger(n.chainId) || n.chainId <= 0)) continue
    const key = ['solana','aptos','sui'].includes(n.key) ? n.key : 'lz:' + n.key
    const chain = put(n.name,key,evm ? n.chainId : undefined)
    chain.layer = n
    chain.terms += ' ' + layerTerms(n)
  }
  for (const n of data.ccip?.networks.values() || []) {
    if (!['evm','aptos','solana'].includes(n.family) || !n.router) continue
    const evm = n.family === 'evm'
    const id = Number(n.chainId)
    if (evm && (!n.registry || !Number.isSafeInteger(id) || id <= 0)) continue
    put(n.name,n.family,evm ? id : undefined).ccip = n
  }
  put('Canton Mainnet','canton')
  put('TAC','tac',239)
  put('IOTA EVM','iota',8822)
  return map
}

export function chainOptions(index: Map<string,Chain>) {
  return Array.from(index.values()).sort((a,b) =>
    rank(commonChains,a.id) - rank(commonChains,b.id) || a.name.localeCompare(b.name)
  ).map(n => ({ value:n.id, label:n.name, terms:n.terms, chain:n.name, detail:n.evm ? 'ID '+n.evm : '' }))
}

export function assetKey(chain: Chain, address: string) {
  if (address === 'native' || (chain.evm && address === zeroAddress)) return 'native'
  return chain.evm ? address.toLowerCase() : address
}
export const shortAsset = (address: string) => address === 'native' || address === zeroAddress
  ? '네이티브' : address.length <= 18 ? address : address.slice(0,8) + '…' + address.slice(-6)

function layerId(n: Chain) {
  return n.layer?.key || (n.evm === 1 ? 'ethereum' : n.evm === 56 ? 'bsc' : n.evm === 999 ? 'hyperliquid' : undefined)
}
export function layerNumber(a: Chain, b: Chain) {
  const id = a.evm === 1 ? b.evm : b.evm === 1 ? a.evm : undefined
  return b.evm!==2741 && id && officialTokenIds.includes(id) ? id : undefined
}
export function evmWtt(a: Chain,b: Chain) {
  const left = whChains.find(n=>n.id===a.evm), right = whChains.find(n=>n.id===b.evm)
  return !!left && !!right && left.peers.includes(right.id) && right.peers.includes(left.id)
}
export function supportsPlus(kind: Kind,a: Chain,b: Chain) {
  return !!a.wh && !!b.wh && (kind === 'NTT' || !!a.wh.bridge) && toList(kind,a.wh.key).some(n=>n.key===b.wh?.key)
}

type Add = (asset: Asset, path: Candidate) => void
function wrapRoutes(a: Chain, add: Add) {
  function pair(id: string, base: Asset, wrapped: Asset) {
    const item = (mode: Direction,receive: Asset): Candidate => ({
      key: 'wrap:'+id+':'+mode, name:mode === 'wrap' ? '랩' : '언랩',
      note: a.name + '에서 변환', receive, launch:{type:'conversion',pair:id,mode},
    })
    add(base,item('wrap',wrapped))
    add(wrapped,item('unwrap',base))
  }
  for (const p of conversions) {
    if ('chain' in p ? p.chain.id !== a.evm : a.id !== 'solana') continue
    pair(p.id,{ symbol:p.token, address:p.wrapped === 'wstETH' ? stEth : 'native' },{symbol:p.wrapped,address:p.address})
  }
  if (a.evm === 1) pair('on',{symbol:'ON',address:OROCHI.ethOn},{symbol:'wON',address:OROCHI.won})
}

function transfer(a: Chain,b: Chain,send: Asset,receive: Asset,
  fields: Pick<Shortcut,'protocol'|'from'|'to'> & Partial<Shortcut>): Launch {
  return {type:'transfer',route:{
    fromName:a.name,toName:b.name,symbol:send.symbol,token:send.address,receiveToken:receive.address,...fields,
  }}
}
function evmTransfer(a: Chain,b: Chain,send: Asset,receive: Asset,method: 'official'|'wormhole'|'lifi') {
  return transfer(a,b,send,receive,{
    from:String(a.evm),to:String(b.evm),protocol:method === 'wormhole' ? 'wormhole' : 'lifi',
    official:method === 'official',
  })
}

function directRoutes(a: Chain,b: Chain,data: Directory,add: Add) {
  const audited=reviewPair(a.id,b.id)
  for(const pair of dlnRoutes.pairs)if(pair.from.chainId===a.evm&&pair.to.chainId===b.evm){
    add(pair.from,{key:'dln:'+pair.to.address,name:'deBridge · DLN',note:'교환이 포함된 주문입니다. 지갑 연결 후 수령량과 비용을 먼저 확인하세요.',
      receive:pair.to,launch:transfer(a,b,pair.from,pair.to,{from:String(a.evm),to:String(b.evm),protocol:'lifi',dln:true})})
  }
  const circle=circleRoute(a.id,b.id)
  if(circle)add(circle.send,{
    key:'cctp',project:'Circle USDC',name:'CCTP V2',note:circle.note,documentation:circle.documentation,
    receive:circle.receive,launch:{type:'chiliz',from:a.id,to:b.id,path:circle.path},
  })
  const chz = chilizBridge(a.id,b.id)
  if (chz) add(chz.send,{
    key:'chiliz',project:'Chiliz',name:chz.ethereum ? 'Chiliz Bridge' : 'LayerZero · OFT',
    note:chz.note+' · 앱에서 수수료 확인 후 전송',
    receive:chz.receive,launch:{type:'chiliz',from:a.id,to:b.id},
  })
  const projects = a.evm && b.evm ? projectPairs(a.evm,b.evm) : []
  const ccip = a.ccip && b.ccip && data.ccip && !unavailable({source:a.ccip,dest:b.ccip})
    ? choices(data.ccip,a.ccip.selector,b.ccip.selector) : []
  const source = layerId(a), dest = layerId(b)
  const match = (x: string,y: string) => x.toLowerCase() === y.toLowerCase()
  const mapped = new Set<string>()
  function oft(send: Asset,receive: Asset,adapter: string,remote: string,project?: typeof projects[number]) {
    if (audited?.has(assetKey(a,send.address))) return
    if (!a.evm || !b.evm || !source || !dest || unavailableLane(a.evm,b.evm) || altEndpoint(a.evm) || blockedDirect(source,adapter,dest,remote) ||
        ![send.address,receive.address,adapter,remote].every(s=>isAddress(s,{strict:false}) && s !== zeroAddress)) return
    const key = [send.address, receive.address, adapter, remote].join(':').toLowerCase()
    if (mapped.has(key)) return
    mapped.add(key)
    add(send,{key:'oft:'+key,name:'LayerZero · OFT',note:'양쪽 계약 확인 후 전송',receive,
      project:project?.name,external:project?.link,documentation:project?.documentation,
      launch:transfer(a,b,send,receive,{ protocol:'layerzero',from:source,to:dest,mode:'direct',adapter,
        receiveAdapter:remote, layerIds:[a.evm,b.evm],
        endpointIds:a.layer && b.layer ? [a.layer.eid,b.layer.eid] : undefined })})
  }
  for (const p of projects) {
    if (p.protocol === 'layerzero' && source === p.from.key && dest === p.to.key &&
        a.layer?.eid === p.from.eid && b.layer?.eid === p.to.eid) {
      oft(p.from,p.to,p.from.adapter,p.to.adapter,p)
    }
  }
  for (const {a:left,b:right,id} of oftPaths(a.id,b.id)) {
    if(unavailableLane(a.evm,b.evm)&&!abstractWithdrawal(left,b.evm))continue
    const conditional=left.conditional?.includes(right.chain)
    const key=[left.token,right.token,left.adapter,right.adapter].join(':').toLowerCase()
    if(mapped.has(key))continue
    const project=projects.find(p=>p.protocol==='layerzero'&&match(p.from.address,left.token)&&
      match(p.to.address,right.token)&&match(p.from.adapter,left.adapter)&&match(p.to.adapter,right.adapter))
    const asset=(v:typeof left)=>({symbol:v.symbol,address:v.token})
    mapped.add(key)
    add(asset(left),{key:'oft:'+key,name:stationName(left),conditional,
      note:conditional?'출발 체인 발행량과 전송 한도가 0이었습니다. 지갑 연결 없이 다시 확인하세요.':issuerNotice(left,right)||(left.msg?'유동성, 수수료와 예상 수령량 확인 후 전송':'양쪽 토큰과 상대 계약 확인 후 전송'),
      receive:asset(right),project:left.fan?'Chiliz':project?.name,
      launch:{type:'chiliz',from:a.id,to:b.id,path:id}})
  }
  for (const r of ccip) {
    const send = {symbol:r.symbol,address:r.sendToken.tokenAddress}, receive = {symbol:r.symbol,address:r.receiveToken.tokenAddress}
    const p = projects.find(p=>p.protocol === 'ccip' && match(p.from.address,send.address) && match(p.to.address,receive.address))
    add(send,{key:'ccip:'+r.symbol,name:'Chainlink CCIP',note:'전송 전 운영 상태와 한도 확인',
      project:p?.name,external:p?.link,documentation:p?.documentation,receive,
      launch:transfer(a,b,send,receive,{protocol:'ccip',from:r.source.selector,to:r.dest.selector})})
  }
  if (a.evm === 56 && b.evm === 1 && !ccip.some(r=>match(r.sendToken.tokenAddress,OROCHI.bscOn) && match(r.receiveToken.tokenAddress,OROCHI.won))) {
    add({symbol:'ON',address:OROCHI.bscOn},{key:'on',name:'Orochi · CCIP',note:'도착 후 ON으로 언랩 가능',
      receive:{symbol:'wON',address:OROCHI.won},launch:{type:'conversion',pair:'on',mode:'bridge'}})
  }
  if (!source || !dest || source === dest) return
  // The direct engine verifies EndpointV2 and ERC-20 OFTs only.
  const rows = [...VERIFIED_BRIDGE_DEPLOYMENTS,...(data.metadata || []).filter(r=>
    r.source === 'metadata' && r.endpointVersion === 'v2' &&
    (r.type === 'OFT' || (r.type === 'OFT_ADAPTER' && !!r.innerTokenAddress)))]
  const target = new Map(rows.filter(r=>r.chainKey===dest).map(r=>[r.group,r]))
  const asset = (r: BridgeMetadataRow) => ({symbol:r.symbol,name:r.name,address:r.innerTokenAddress || r.address})
  for (const r of rows) {
    const other = target.get(r.group)
    if (r.chainKey===source && other && r.sharedDecimals===other.sharedDecimals)
      oft(asset(r),asset(other),r.address,other.address)
  }
  const peers = new Map<string,LayerAsset[]>()
  for (const t of data.assets || []) if (t.chain===dest && t.mesh) {
    const list = peers.get(t.mesh) || []
    list.push(t)
    peers.set(t.mesh,list)
  }
  const token = (t: LayerAsset) => ({symbol:t.symbol,name:t.name,address:t.native ? 'native' : t.address})
  for (const t of data.assets || []) {
    if (t.chain !== source) continue
    const ends = peers.get(t.mesh) || []
    for (const u of ends) {
      const link = stargateLink(t,u)
      if (!link) continue
      if (a.evm && b.evm && !t.native && !u.native && ends.length===1 && t.adapters.length===1 && u.adapters.length===1) {
        oft(token(t),token(u),t.adapters[0],u.adapters[0])
      }
    }
  }
}

function wormholeRoutes(a: Chain,b: Chain,add: Add) {
  if (a.evm && b.evm && evmWtt(a,b)) {
    for (const pair of whChoices(a.evm,b.evm)) {
      const native = pair.wid === b.wh?.wid
      add(pair.from,{key:'wtt:'+pair.to.address,name:pair.threshold?'Threshold · tBTC':'Wormhole · WTT',receive:pair.to,
        note:pair.threshold?'Threshold 공식 tBTC · Wormhole 메시지로 도착 체인에서 직접 수령':(native ? '원본 토큰' : 'Wormhole 래핑 토큰 · 같은 티커의 다른 토큰과 주소가 다를 수 있습니다') + ' · 도착 체인에서 직접 수령',
        launch:evmTransfer(a,b,pair.from,pair.to,'wormhole')})
    }
  }
  if (!a.wh || !b.wh) return
  for (const kind of ['NTT','WTT'] as const) {
    if (!supportsPlus(kind,a,b)) continue
    for (const item of options(kind,a.wh.key,b.wh.key)) {
      const token = idOf(item)
      const receipt=kind==='WTT'?wttReceipt(a.wh.key,b.wh.key,item.address):undefined
      add(item,{key:kind+':'+token,name:'Wormhole · '+kind,
        note:kind === 'NTT' ? '한도 확인 · 도착 체인에서 직접 수령' : 'Wormhole 래핑 또는 원본 자산 · 도착 주소 확인 후 직접 수령',
        receive:item.dst??receipt, launch:{type:'plus',kind,from:a.wh.key,to:b.wh.key,token}})
    }
  }
}

export function tokenList(data: Directory,chain: Chain) {
  const n = chain.evm && nets.get(chain.evm)
  return n ? data.li?.get(n.id) || [native(n)] : []
}

export function findCoins(a: Chain,b: Chain,data: Directory,only?:string) {
  const coins = new Map<string,Coin>()
  function coin(t: Asset) {
    const id = assetKey(a,t.address)
    let c = coins.get(id)
    if (!c) {
      c = {id,symbol:t.symbol,name:t.name,address:t.address,routes:[],aliases:new Set()}
      coins.set(id,c)
    }
    c.aliases.add(t.symbol)
    if (t.name) c.aliases.add(t.name)
    return c
  }
  const add: Add = (t,path) => {
    if (only && assetKey(a,t.address)!==only) return
    const c = coin(t)
    if (c.review && !path.receive && path.launch?.type==='plus' && path.launch.kind==='WTT')return
    if ((path.name==='Stargate' || path.key.startsWith('oft:')) && path.receive &&
        c.routes.some(r=>r.key==='chiliz' && r.receive &&
          assetKey(b,r.receive.address)===assetKey(b,path.receive!.address))) return
    if (!c.routes.some(r=>r.key === path.key)) c.routes.push(path)
  }
  if (a.id === b.id) wrapRoutes(a,add)
  else {
    for(const review of reviewPair(a.id,b.id)?.values()??[]){
      if(only && assetKey(a,review.token)!==only)continue
      const c=coin({symbol:review.symbol,address:review.token})
      c.review=review
    }
    // TAC has suspended all cross-chain traffic, including previously advertised lanes.
    if(a.evm===239||b.evm===239)return [...coins.values()].sort((x,y)=>x.symbol.localeCompare(y.symbol))
    directRoutes(a,b,data,add)
    for(const journey of transfers.get(a.id+'>'+b.id)||[]){
      const x=journey[0]
      if(only && assetKey(a,x.token)!==only)continue
      coin({symbol:x.symbol,address:x.token}).journey=journey
    }
    const layer = layerNumber(a,b)
    if (a.evm && b.evm && layer) {
      for (const pair of assetList(layer)) {
        if (pair.blocked) continue
        const from = tokenSide(pair,a.evm), to = tokenSide(pair,b.evm)
        add(from,{key:'canonical:'+to.address,name:pair.mode==='pos'?'Polygon PoS 공식 브릿지':pair.mode==='snx'?'Synthetix 공식 브릿지':(a.evm === 1 ? b.name : a.name) + ' 공식 브릿지',
          note:assetWarning(pair)||(a.evm === 1 ? 'Ethereum에서 입금' : '출금 대기 후 Ethereum에서 직접 수령'),
          receive:to,launch:evmTransfer(a,b,from,to,'official')})
      }
    }
    wormholeRoutes(a,b,add)
    if (a.evm && b.evm && nets.has(a.evm) && nets.has(b.evm)) {
      for (const t of tokenList(data,a)) if (t.chainId===a.evm && (!only || assetKey(a,t.address)===only)) coin(t).li = t
    }
  }
  const order = (c: Coin) => c.id === 'native'&&!c.review ? -1 : (c.routes.length||c.journey ? 0 : c.review&&!c.li ? 200 : 100) + rank(commonCoins,c.symbol.toUpperCase())
  // For duplicate symbols, present the issuer first and keep each contract independently selectable.
  const priority=(c:Coin)=>c.routes.some(r=>r.project)?0:c.routes.some(r=>r.key.startsWith('canonical:'))?1:
    c.routes.some(r=>!r.conditional&&!r.key.startsWith('wtt:')&&!r.key.startsWith('WTT:'))?2:c.li?3:4
  return [...coins.values()].sort((x,y)=>order(x)-order(y) || x.symbol.localeCompare(y.symbol) ||
    priority(x)-priority(y) || x.id.localeCompare(y.id))
}

export const wethQuote:{from:Token;to:Token}={
  from:{chainId:1,address:'0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',symbol:'WETH',name:'Wrapped Ether',decimals:18},
  to:{chainId:56,address:'0x2170Ed0880ac9A755fd29B2688956BD959F933F8',symbol:'WETH',name:'Wrapped Ether',decimals:18},
}
// Each leg is re-resolved against the same current directory, including both token addresses.
export function connectedTransfers(coin:Coin|undefined,chains:Map<string,Chain>,data:Directory){
  if(!coin?.journey)return
  const steps=coin.journey
  const resolve=(leg:Journey[number],index:number)=>{
    const a=chains.get(leg.from),b=chains.get(leg.to)
    if(!a||!b)return
    const source=assetKey(a,leg.token)
    const previous=steps[index-1]
    if(previous ? previous.to!==a.id||assetKey(a,previous.receive)!==source : assetKey(a,coin.address)!==source)return
    if(leg.path==='lifi:weth-bsc'){
      const {from,to}=wethQuote
      if(index!==1||steps.length!==2||a.evm!==from.chainId||b.evm!==to.chainId||
        source!==assetKey(a,from.address)||assetKey(b,leg.receive)!==assetKey(b,to.address))return
      return {name:'LI.FI · 교환 견적',from:a.name,to:b.name,token:from.address,receive:to.address,
        symbol:from.symbol,end:to.symbol,launch:evmTransfer(a,b,from,to,'lifi')}
    }
    const token=findCoins(a,b,data,source).find(t=>t.id===source)
    const path=token?.routes.find(t=>!t.conditional&&t.key===leg.path&&t.receive&&
      assetKey(b,t.receive.address)===assetKey(b,leg.receive))
    if(!path?.launch||!path.receive)return
    return {name:path.name,from:a.name,to:b.name,token:leg.token,receive:leg.receive,symbol:leg.symbol,end:path.receive.symbol,launch:path.launch}
  }
  const legs=steps.map(resolve)
  if(legs.length<2||legs.length>3||legs.some(t=>!t))return
  return legs.map(t=>t!)
}

// A LI.FI token listing is only a quote input. Never infer a bridge or a
// replacement asset from a matching ticker, even for two stablecoins.
export function liOption(a: Chain,b: Chain,coin: Coin,targets: Token[],address?: string) {
  const from = coin.li
  if (!from || a.evm===239 || b.evm===239 || b.evm===8822 || a.evm !== from.chainId || !b.evm || a.id === b.id) return
  const nativePair = from.address===zeroAddress && coin.routes.some(p=>p.launch?.type==='transfer' &&
    p.launch.route.official && p.receive?.address===zeroAddress)
  const pinned=exactQuoteTargets[[a.evm,from.address.toLowerCase(),b.evm].join(':')]
  const matches = targets.filter(t=>t.chainId === b.evm && (address !== undefined
    ? t.address === address : pinned ? t.address.toLowerCase()===pinned : coin.review ? !['none','pending'].includes(coin.review.state)&&coin.review.targets.includes(assetKey(b,t.address)) : nativePair ? t.address===zeroAddress : !!from.coinKey && t.coinKey === from.coinKey))
  const receive = matches.length === 1 ? matches[0] : undefined
  return {receive,launch:receive && evmTransfer(a,b,from,receive,'lifi')}
}

export function checkLayerSelection(route: LayerTarget,from: {chainId:number;eid:number},to: {chainId:number;eid:number},
  target?: { token:string; adapter:string }) {
  if (route.layerIds && (route.layerIds[0]!==from.chainId || route.layerIds[1]!==to.chainId)) return false
  if (route.endpointIds && (route.endpointIds[0]!==from.eid || route.endpointIds[1]!==to.eid)) return false
  if (target && (route.receiveToken && String(route.receiveToken).toLowerCase()!==target.token.toLowerCase() ||
    route.receiveAdapter && String(route.receiveAdapter).toLowerCase()!==target.adapter.toLowerCase())) return false
  return true
}
