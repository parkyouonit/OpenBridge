import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {build} from 'esbuild'
import {zeroAddress} from 'viem'

const req=createRequire(import.meta.url)
const modules=['bridgeFinder','bridgeFees','chzTransfer','verifiedOft','whCatalogPlus','officialAssets','liEngine','issuerEngine','projectEngine','routeReviews','dln']
const out=await build({stdin:{resolveDir:process.cwd(),contents:modules.map(s=>'export * from "./src/lib/'+s+'"').join('\n')},
  format:'cjs',bundle:true,platform:'node',packages:'external',write:false,define:{'import.meta.env':'{}'}})
const mod={}
new Function('module','require',out.outputFiles[0].text)(mod,req)
const m=mod.exports,data={layer:[]},nets=m.chainIndex(data)
const chain=id=>nets.get(typeof id==='number'?'evm:'+id:id)
const coins=(a,b)=>m.findCoins(chain(a),chain(b),data)
const staged=(a,b,s)=>coins(a,b).find(c=>c.symbol===s&&c.journey)
const resolve=c=>m.connectedTransfers(c,nets,data)

const lookup=(a,b,s,state)=>coins(a,b).find(c=>c.review?.symbol===s&&c.review.state===state)
test('Reviewed directions retain exact address and distinct unsupported and investigation labels',()=>{
  const seen=new Set()
  assert.equal(m.statusLabels.none,'경로 없음')
  assert.equal(m.statusLabels.pending,'조사 중')
  for(const r of m.reviews){
    assert.ok(nets.has(r.src)&&nets.has(r.dst)&&r.reason&&m.statusLabels[r.state])
    const key=[r.src,r.dst,r.token].join('/')
    assert.ok(!seen.has(key)); seen.add(key)
    assert.equal(m.reviewPair(r.src,r.dst).get(r.token),r)
  }
  assert.equal(seen.size,2189+128)
  assert.equal(lookup(42161,8453,'USDA','none').routes.length,0)
  assert.ok(coins(42161,1).some(t=>t.symbol==='USDA'&&t.routes.some(p=>p.name.includes('Angle'))))
  assert.ok(coins(42161,8453).some(t=>t.symbol==='ANGLE'&&t.routes.some(p=>p.name.includes('Angle'))))
  assert.equal(lookup(1,8453,'FPI','none').routes.length,0)
  assert.equal(lookup(56,239,'TAC','none').routes.length,0)
  assert.equal(m.unavailableLane(239,1),true)
  assert.equal(m.unavailableLane(56,239),true)
  assert.equal(coins(239,1).every(t=>!t.routes.length&&!t.journey&&!t.li),true)
  assert.equal(lookup('canton',8453,'RIZE','pending').routes.length,0)
  const token=lookup(1,8453,'FPI','none')
  const li={chainId:1,address:token.address,coinKey:'FPI'}
  const wrong={chainId:8453,address:zeroAddress,coinKey:'FPI'}
  assert.equal(m.liOption(chain(1),chain(8453),{...token,li},[wrong]).receive,undefined)
})
test('Abstract exit is one-way. Only the specified USDC.e pool can use Stargate',()=>{
  const rows=coins(2741,1).flatMap(t=>t.routes).filter(t=>t.key.startsWith('oft:'))
  assert.equal(rows.length,1)
  const {from}=m.chzRoute(rows[0].launch)
  assert.ok(m.abstractWithdrawal(from.station,1))
  assert.ok(!m.abstractWithdrawal({...from.station,token:zeroAddress},1))
  assert.ok(!m.abstractWithdrawal(from.station,252))
  assert.ok(lookup(2741,1,'ETH','direct').routes.some(x=>x.launch.route?.official))
  assert.ok(!coins(1,2741).some(t=>t.routes.some(r=>r.launch.route?.official)))
  assert.ok(lookup(4217,291,'USDC.e','direct').routes.some(t=>t.launch.type==='chiliz'))
  for(const [a,s] of [[30,'RBTC'],[1329,'SEI']]){
    const row=lookup(a,s==='RBTC'?8453:1,s,'direct')
    assert.ok(row.routes.some(t=>t.launch.type==='chiliz'))
  }
})
test('Staged transfers pin the intermediate receipt, including the final WETH quote',()=>{
  for(const [a,b,s,n] of [[8453,56,'RITUAL',784],[56,8453,'RITUAL',784],[42161,250,'DAI',1]]){
    const c=lookup(a,b,s,'via'),steps=resolve(c)
    assert.equal(steps[0].to,chain(n).name)
    assert.equal(steps[0].receive.toLowerCase(),steps[1].token.toLowerCase())
  }
  for(const a of [250,2222]){
    const c=lookup(a,56,'WETH','quote')
    const leg=resolve(c).at(-1)
    assert.equal(leg.launch.route.protocol,'lifi')
    assert.equal(leg.launch.route.receiveToken.toLowerCase(),m.wethQuote.to.address.toLowerCase())
    const journey=structuredClone(c.journey)
    journey[1].receive=zeroAddress
    assert.equal(resolve({...c,journey}),undefined)
  }
})
test('Dinari requires allowlisted account and sufficient combined VUSD balance',async()=>{
  const c=lookup(202110,42161,'VUSD','access')
  const fee={address:m.chzRoute(c.routes[0].launch).from.station.token,symbol:'VUSD',decimals:18}
  assert.ok(c.routes.some(t=>t.launch.type==='chiliz'))
  await assert.rejects(m.dinariAccess({readContract:async()=>0n},zeroAddress),/허용/)
  await m.dinariAccess({readContract:async()=>1n},zeroAddress)
  const check=(value,spender)=>m.checkFeeCombination(202110,fee,c.address,spender,0n,value,10n,1n)
  assert.throws(()=>check(10n),/잔액/)
  assert.throws(()=>check(11n,zeroAddress),/승인/)
  check(11n)
})
test('DLN orders are opt-in, bound to both exact tokens and cannot reuse unverified calls',async()=>{
  assert.equal(m.dlnPairs.length,6)
  for(const pair of m.dlnPairs){
    const {from:a,to:b}=pair
    const match=lookup(a.chainId,b.chainId,a.symbol,'quote').routes.find(r=>r.launch?.route?.dln)
    assert.equal(match.receive.address,b.address)
    assert.equal(match.launch.route.token,a.address)
    assert.equal(m.dlnPair(a.chainId,b.chainId,a.address,zeroAddress),undefined)
    assert.throws(()=>m.validateDln({...pair,amount:'1',account:zeroAddress},{}))
    await assert.rejects(m.dlnQuote({...pair,amount:'1'}),/지갑/)
  }
  await assert.rejects(m.checkDln({tool:'debridge_dln'}),/중단/)
})
