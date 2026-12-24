import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const output=await build({
  stdin:{resolveDir:process.cwd(),contents:[
    'export * from "./src/lib/bridgeFinder"',
    'export * from "./src/lib/coinDirectory"',
    'export * from "./src/lib/assetIdentity"',
    'export {reviews} from "./src/lib/routeReviews"',
  ].join('\n')},
  bundle:true,write:false,platform:'node',format:'cjs',packages:'external',define:{'import.meta.env':'{}'},
})
const mod={}
new Function('module','require',output.outputFiles[0].text)(mod,createRequire(import.meta.url))
const m=mod.exports
const fake='0x'+'ab'.repeat(20)
const data={layer:[],li:new Map([[8217,[{address:fake,chainId:8217,symbol:'USDT',name:'Fake Tether',coinKey:'USDT'}]]])}
const chains=m.chainIndex(data)
const directory=m.makeCoinDirectory(chains,data)
const groups=m.groupCoins(directory,false)
const entries=key=>groups.find(g=>g.key===key)?.sources??[]
const source=(chain,id)=>directory.get(chain)?.get(id)
const paths=(s,all=false)=>[...m.destinations(s,chains,data,all)].filter(Boolean)
const eth='evm:1',kaia='evm:8217',chiliz='evm:88888'
test('initial selection has no implicit asset and groups keep receipts and wrapped coins distinct',()=>{
  assert.deepEqual(m.initialSelection,{from:'',to:'',token:''})
  for(const [base,wrapped] of [['ETH','WETH'],['SOL','WSOL'],['STETH','WSTETH'],['ON','WON'],['USDC','USDC.E']]){
    assert.ok(entries(base).length,base)
    assert.ok(entries(wrapped).length,wrapped)
    assert.ok(entries(base).every(s=>!entries(wrapped).includes(s)))
  }
  assert.ok(entries('ETH').some(s=>s.chain===eth&&s.id==='native'))
  assert.ok(entries('WETH').some(s=>s.chain===eth&&s.id==='0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'))
  for(const s of entries('USDT'))assert.notEqual(s.kind,'unknown')
  assert.equal(entries('USDT')[0].kind,'official')
  assert.ok(m.groupCoins(directory,true).find(g=>g.key==='USDT').sources.some(s=>s.id===fake))
})
test('exact global search respects network boundaries, mint case and registered aliases',()=>{
  const mint='6eftxVbSAunVEoxUWdGhPdxg5UdsJ8Wkwy5w5YFuxouw'
  assert.ok(m.addressMatches(directory,mint).some(t=>t.chain==='solana'&&t.symbol==='CHZ'))
  assert.equal(m.addressMatches(directory,mint.toLowerCase()).length,0)
  const hits=m.addressMatches(directory,'0x4200000000000000000000000000000000000006')
  assert.ok(hits.some(t=>t.chain==='evm:8453')&&hits.some(t=>t.chain==='evm:10'))
  assert.equal(source('evm:1480','native').symbol,'VANA')
  assert.equal(m.addressMatches(directory,'USDT'),undefined)
})
test('Chiliz native CHZ suggests only its supported direct destinations and never itself',()=>{
  const t=source(chiliz,'native')
  assert.equal(t.symbol,'CHZ')
  assert.deepEqual(paths(t).filter(r=>r.order===0).map(r=>r.id).sort(),[eth,'evm:8453','evm:4663','solana'].sort())
  assert.ok(paths(t).every(r=>r.id!==chiliz))
  const base=source('evm:8453','0x70c8392de9b39a1e48d12a70af6ff4be25d6d0a2')
  assert.match(paths(base).find(r=>r.id===chiliz).note,/LayerZero.*CHZ.*공식 발행/)
})
test('Kaia issuer and bridge namesakes never lend lanes to each other or an unverified LI.FI input',()=>{
  const original=source(kaia,'0xd077a400968890eacc75cdc901f0356c943e4fdb')
  const stargate=source(kaia,'0x9025095263d1e548dc890a7589a4c78038ac40ab')
  assert.equal(original.kind,'official')
  assert.equal(stargate.kind,'bridge')
  assert.equal(paths(original).find(r=>r.id===eth),undefined)
  assert.match(paths(stargate).find(r=>r.id===eth).note,/공식 발행/)
  assert.deepEqual(paths(source(kaia,fake),true),[])
  assert.deepEqual(paths(source(kaia,fake)),[])
})
test('same-chain conversion needs the exact address and cannot become a cross-chain suggestion',()=>{
  for(const n of chains.values())for(const t of m.findCoins(n,n,data)){
    const item=source(n.id,t.id)
    assert.ok(item,n.id+' '+t.symbol)
    const [exact]=m.findCoins(n,n,data,item.id)
    assert.equal(exact.id,t.id)
    assert.ok(exact.routes[0].launch.type==='conversion')
    assert.deepEqual(m.findCoins(n,n,data,fake),[])
  }
  const list=paths(source(eth,'native'))
  assert.ok(!list.some(t=>t.id===eth||t.id==='evm:239'))
  assert.match(list.find(t=>t.id==='evm:42161').note,/공식 브릿지.*ETH.*공식 발행/)
})
test('destination scan rechecks each hop and labels an indirect route separately',()=>{
  const t=source('evm:6714','0x287a0e98fec5c41fbaf53b63882a602a24d21640')
  const result=paths(t,true).find(r=>r.id==='evm:5031')
  assert.equal(result.order,1)
  assert.match(result.note,/Ethereum 경유/)
  const missing=new Map(chains)
  missing.delete(eth)
  assert.ok(![...m.destinations(t,missing,data,true)].some(r=>r?.id==='evm:5031'))
})
test('registered review sources remain discoverable by exact chain and token',()=>{
  for(const r of m.reviews){
    const n=chains.get(r.src)
    if(n)assert.ok(source(n.id,m.assetKey(n,r.token)),n.id+' '+r.symbol)
  }
})
