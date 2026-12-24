import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { zeroAddress } from 'viem'

const output = await build({
  stdin:{resolveDir:process.cwd(),contents:[
    'export * from "./src/lib/bridgeFinder"',
    'export * from "./src/lib/issuerBridges"',
    'export {resolveCcip,resolveLayer} from "./src/lib/recentRoutes"',
    'export {route,wttReceipt} from "./src/lib/whCatalogPlus"',
    'export {whPair} from "./src/lib/wormholeCatalog"',
    'export {pairByAddress} from "./src/lib/officialAssets"',
  ].join('\n')},
  bundle:true,write:false,platform:'node',format:'cjs',packages:'external',define:{'import.meta.env':'{}'},
})
const mod = {}
new Function('module','require',output.outputFiles[0].text)(mod,createRequire(import.meta.url))
const m = mod.exports
const layer = [[1,'ethereum',30101],[42161,'arbitrum',30110],[56,'bsc',30102],[999,'hyperliquid',30367]]
  .map(([chainId,key,eid])=>({chainId,key,eid,name:key,family:'evm'}))
const data = {layer}
const chain = (id,d=data) => m.chainIndex(d).get(typeof id === 'number' ? 'evm:'+id : id)
const coins = (a,b,d=data)=>m.findCoins(chain(a,d),chain(b,d),d)
const project = (a,b,name,d=data)=>coins(a,b,d).flatMap(c=>c.routes).find(r=>r.project===name)
const fake = '0x'+'aa'.repeat(20)

test('Chain identities separate Aptos, Solana, Fogo, Sei and EVM while preserving aliases',()=>{
  const list = m.chainOptions(m.chainIndex(data))
  assert.equal(list.filter(n=>n.value==='evm:1').length,1)
  assert.match(list.find(n=>n.value==='evm:56').terms,/바이낸스/)
  assert.equal(chain('aptos').evm,undefined)
  assert.equal(chain('fogo').wh.key,'Fogo')
  assert.notEqual(chain('sei').wh.key,chain(1329).wh.key)
  assert.notEqual(m.assetKey(chain('solana'),'AAaa'),m.assetKey(chain('solana'),'aaAA'))
  assert.equal(m.assetKey(chain(1),fake),m.assetKey(chain(1),fake.toUpperCase()))
  assert.notEqual(m.assetKey(chain(1),fake),m.assetKey(chain(1),zeroAddress))
})

test('Ethereum native ETH and USDC open exact official and Wormhole pairs, including USDC.e',()=>{
  const list=coins(1,42161)
  const eth=list.find(t=>t.id==='native')
  assert.ok(eth.routes.some(r=>r.launch?.route?.official))
  assert.ok(eth.routes.some(r=>r.launch?.route?.protocol==='wormhole'))
  const arb=chain(42161)
  const li=m.liOption(chain(1),arb,eth,m.tokenList(data,arb))
  assert.equal(li.launch.route.receiveToken,zeroAddress)
  const usdc=list.find(c=>c.id==='0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48')
  assert.equal(usdc.routes.find(r=>r.launch?.route?.official).receive.symbol,'USDC.e')
  for (const [from,to] of [[1,42161],[42161,1],[1,8453],[56,1]]) {
    for(const c of coins(from,to)) for(const {launch} of c.routes) {
      const r=launch?.route
      if (r?.official) assert.ok(m.pairByAddress(from,to,r.token,r.receiveToken))
      if (r?.protocol==='wormhole') assert.ok(m.whPair(from,to,r.token,r.receiveToken))
    }
  }
  const base=coins(1,8453).find(t=>t.id===usdc.id).routes.find(r=>r.launch?.route?.official)
  assert.equal(base.receive.symbol,'USDbC')
  assert.equal(base.receive.address.toLowerCase(),'0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca')
  const nativeBaseUsdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
  assert.ok(!coins(8453,1).find(c=>c.id===nativeBaseUsdc)?.routes.some(r=>r.launch?.route?.official))
})

test('Chiliz launches the in-app sender for the 14 supported CHZ directions and exact assets',()=>{
  const endpoints = [
    [1,'ethereum','0x3506424F91fD33084466F402d5D97f05F8e3b4AF'],
    [88888,'chiliz','native'],
    [8453,'base','0x70c8392DE9b39a1E48d12A70Af6FF4Be25D6D0A2'],
    ['solana','solana','6eftxVbSAunVEoxUWdGhPdxg5UdsJ8Wkwy5w5YFuxouw'],
    [4663,'robinhood','0xdAdcc903a92d2C1a97b2A5465faa12C1EBb9c7ef'],
  ]
  const offline={layer:[]}
  assert.match(chain(88888,offline).terms,/칠리즈/)
  assert.equal(project(88888,42161,'Chiliz'),undefined)
  let supported=0
  for(const [a,from,address] of endpoints) for(const [b,to,receive] of endpoints){
    const entries=coins(a,b,offline).flatMap(c=>c.routes.filter(r=>r.key==='chiliz'&&r.project==='Chiliz').map(r=>({c,r})))
    const legacy=a===1 || b===1
    if(a===b || (legacy && a!==88888 && b!==88888)){
      assert.equal(entries.length,0)
      continue
    }
    assert.equal(entries.length,1)
    const [{c,r}]=entries
    assert.equal(c.symbol,'CHZ')
    assert.equal(c.address,address)
    assert.equal(r.receive.address,receive)
    assert.equal(r.receive.symbol,'CHZ')
    assert.equal(r.external,undefined)
    assert.deepEqual(r.launch,{type:'chiliz',from:chain(a).id,to:chain(b).id})
    assert.equal(r.name,legacy?'Chiliz Bridge':'LayerZero · OFT')
    supported++
  }
  assert.equal(supported,14)
})

test('Another CHZ, a wrapped token or an injected LayerZero chain key cannot acquire the official link',()=>{
  const d={layer:[...layer,{chainId:88888,eid:30409,key:'evil',family:'evm',name:'Chiliz'}],
    assets:['ethereum','evil'].map(chain=>({chain,symbol:'CHZ',address:fake,mesh:'CHZ',adapters:[]}))}
  for (const [a,b] of [[1,88888],[88888,1]]) {
    const entries=coins(a,b,d).filter(t=>t.symbol==='CHZ')
    assert.equal(entries.find(t=>t.id===fake),undefined)
    assert.equal(entries.filter(t=>t.routes.some(r=>r.project==='Chiliz')).length,1)
    assert.equal(project(a,b,'Chiliz',d).launch.from,chain(a).id)
  }
  assert.equal(m.chilizBridge('lz:chiliz','evm:1'),undefined)
  assert.equal(m.chilizBridge('evm:1','evm:88882'),undefined)
  assert.equal(m.chainOptions(m.chainIndex(d)).filter(c=>c.value==='evm:88888').length,1)
})

test('USDT0 routes are pinned in both directions and reject a changed endpoint, peer or token',()=>{
  for (const [a,b] of [[1,42161],[42161,1]]) {
    const q=project(a,b,'USDT0'),r=q.launch.route
    const p=m.projectPairs(a,b).find(t=>t.protocol==='layerzero')
    assert.equal(m.resolveLayer(r,[]).adapter,p.from.adapter)
    assert.equal(r.token,p.from.address)
    assert.equal(r.receiveToken,p.to.address)
    const url=new URL(q.external)
    assert.equal(url.origin,'https://usdt0.to')
    assert.equal(url.searchParams.get('source'),r.from)
    assert.equal(url.searchParams.get('destination'),r.to)
    const check=(x,y,v)=>m.checkLayerSelection(r,x,y,v)
    const left=chain(a).layer,right=chain(b).layer
    const dest={token:p.to.address,adapter:p.to.adapter}
    assert.equal(check(left,right,dest),true)
    assert.equal(check({...left,eid:1},right,dest),false)
    assert.equal(check(left,{...right,chainId:100},dest),false)
    assert.equal(check(left,right,{...dest,token:fake}),false)
    assert.equal(check(left,right,{...dest,adapter:fake}),false)
  }
  assert.equal(project(1,56,'USDT0'),undefined)
  assert.ok(project(1,42161,'USDT0',{layer:[]})?.launch?.path)
})

function directory() {
  const pair=m.projectPairs(1,42161).find(p=>p.protocol==='ccip')
  const net = (token,selector)=>({selector,family:'evm',key:String(token.chain),name:token.key,
    chainId:token.chain,router:'router',registry:'registry'})
  const entry = (t,other)=>({tokenAddress:t.address,pool:{address:'pool'},decimals:18,destinations:[String(other.chain)]})
  const {a,b}=pair
  return {layer,ccip:{
    networks:new Map([['A',net(a,'A')],['B',net(b,'B')]]),
    routes:new Map([['A>B',['GHO']],['B>A',['GHO']]]),
    tokens:{GHO:{1:entry(a,b),42161:entry(b,a)}},
  }}
}

test('GHO needs a complete CCIP lane and both addresses for the official label and in-app shortcut',()=>{
  const d=directory()
  for (const [a,b] of [[1,42161],[42161,1]]) {
    const q=project(a,b,'Aave GHO',d)
    assert.ok(m.resolveCcip(q.launch.route,d.ccip))
    assert.equal(new URL(q.external).hostname,'app.aave.com')
  }
  const original=project(1,42161,'Aave GHO',d).launch.route
  d.ccip.tokens.GHO[1].tokenAddress=fake
  assert.equal(m.resolveCcip(original,d.ccip),undefined)
  assert.equal(project(1,42161,'Aave GHO',d),undefined)
  assert.equal(coins(1,42161,d).find(c=>c.id===fake).routes[0].project,undefined)
  d.ccip.networks.get('A').router=undefined
  assert.equal(coins(1,42161,d).some(c=>c.id===fake),false)
})

test('WTT and NTT carry exact token and manager IDs into the multichain review',()=>{
  for(const [a,b] of [[1,'solana'],['solana',1]]) {
    const list=coins(a,b)
    for(const kind of ['WTT','NTT']) {
      const paths=list.flatMap(c=>c.routes).filter(p=>p.launch?.kind===kind)
      assert.ok(paths.length)
      for(const {launch,receive} of paths){
        const t=m.route(kind,launch.from,launch.to,launch.token)
        if(kind==='NTT'){
          assert.equal(t.dst.address,receive.address)
          assert.ok(launch.token.includes(t.dst.manager))
        }else assert.deepEqual(receive,m.wttReceipt(launch.from,launch.to,t.address))
      }
    }
  }
})

test('Same-chain choices only wrap or unwrap, including SOL, stETH and ON',()=>{
  for(const [n,sym,wrapped] of [[1,'ETH','WETH'],[1,'stETH','wstETH'],[1,'ON','wON'],['solana','SOL','WSOL'],[56,'BNB','WBNB']]){
    const list=coins(n,n)
    assert.ok(list.every(c=>!c.li&&c.routes.every(p=>p.launch.type==='conversion')))
    const path = sym=>list.find(t=>t.symbol===sym).routes[0]
    assert.equal(path(sym).launch.mode,'wrap')
    assert.equal(path(wrapped).launch.mode,'unwrap')
    assert.equal(path(sym).launch.pair,path(wrapped).launch.pair)
  }
  assert.equal(coins(56,1).find(c=>c.symbol==='ON').routes.find(p=>p.key==='on').launch.mode,'bridge')
})

test('LI.FI requires an explicit target for ambiguous or missing coin keys. No ticker fallback',()=>{
  const a=chain(1),b=chain(42161)
  const source={address:fake,symbol:'USDT',chainId:1,decimals:6}
  const target={...source,chainId:42161,address:'0x'+'bb'.repeat(20)}
  const d={layer,li:new Map([[1,[source]],[42161,[target]]])}
  const coin=coins(1,42161,d).find(c=>c.id===fake)
  assert.equal(coin.routes.length,0)
  assert.equal(m.liOption(a,b,coin,[target]).launch,undefined)
  assert.equal(m.liOption(a,b,coin,[target],target.address).launch.route.receiveToken,target.address)
  assert.equal(m.liOption(a,b,coin,[target],fake).launch,undefined)
  source.coinKey=target.coinKey='USDT'
  assert.equal(m.liOption(a,b,coin,[target]).launch.route.token,fake)
  assert.equal(m.liOption(a,b,coin,[target,{...target,address:fake}]).launch,undefined)
  assert.equal(m.liOption(a,b,coin,[source],source.address).launch,undefined)
})

test('Known OFTs survive directory outages. LayerZero meshes cannot merge by symbol alone',()=>{
  const base=coins(999,1,{layer:[]}).find(t=>t.symbol==='TREAD')
  assert.ok(base.routes.some(p=>p.name==='LayerZero · OFT'&&p.launch?.path))
  const asset={chain:'ethereum',symbol:'TEST',name:'TEST',address:fake,mesh:'A',adapters:[fake]}
  const end={...asset,chain:'arbitrum',address:'0x'+'bb'.repeat(20),mesh:'B'}
  const d={layer,assets:[asset,end]}
  assert.equal(coins(1,42161,d).find(t=>t.id===fake),undefined)
  end.mesh='A'
  assert.equal(coins(1,42161,d).find(t=>t.id===fake).routes[0].launch.route.receiveToken,end.address)
  end.adapters=[]
  assert.equal(coins(1,42161,d).find(t=>t.id===fake),undefined)
})

test('Direct OFT excludes legacy endpoints, native adapters, incomplete pairs and activity-only guesses',()=>{
  const src={symbol:'TEST',chainKey:'ethereum',group:'mesh',source:'metadata',address:fake,type:'OFT',endpointVersion:'v2'}
  const dest={...src,chainKey:'arbitrum',address:'0x'+'bb'.repeat(20)}
  const path=(row)=>coins(1,42161,{layer,metadata:[src,row]}).find(t=>t.id===fake)
  assert.equal(path(dest).routes[0].launch.route.receiveToken,dest.address)
  for (const update of [{endpointVersion:'v1'},{type:'NATIVE_OFT_ADAPTER'},{type:'OFT_ADAPTER'},
    {source:'activity'},{group:'other'},{sharedDecimals:10}]) assert.equal(path({...dest,...update}),undefined)
})
