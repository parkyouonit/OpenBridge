import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {build} from 'esbuild'
import {decodeFunctionData, encodeFunctionResult, getAddress, pad, parseAbi, toHex, zeroHash} from 'viem'
const req=createRequire(import.meta.url)
const modules=['verifiedOft','chzTransfer','issuerEngine','bridgeFinder','wormhole','wormholeCatalog','projectEngine','fireBridge','celerBridge','officialAssets','officialTokenEngine']
const code=await build({stdin:{resolveDir:process.cwd(),contents:modules.map(k=>'export * from "./src/lib/'+k+'"').join('\n')},format:'cjs',bundle:true,platform:'node',packages:'external',write:false,define:{'import.meta.env':'{}'}})
const mod={}
new Function('module','require',code.outputFiles[0].text)(mod,req)
const m=mod.exports,v=req('../src/lib/verifiedOft.json'),newer=req('../src/lib/issuerStations.json')
const all=[...v.stations,...newer.stations],chains={...v.chains,...newer.chains}
const account=getAddress('0x'+'13'.repeat(20)),across=s=>'evm:'+chains[s.chain].id
function route(a,b=all[a.to[0]]){return m.registeredRoute(across(a),across(b),[a.adapter,a.token,b.adapter,b.token].join(':'))}
const pick=field=>newer.stations.find(s=>s[field]&&s.to.length)
test('All additional contracts resolve by chain, pair of token addresses and both adapters',()=>{
  assert.equal(newer.base,v.stations.length)
  const edges=new Set()
  for(const s of newer.stations){
    assert.equal(s.adapter,getAddress(s.adapter))
    if(s.token!=='native')assert.equal(s.token,getAddress(s.token))
    assert.ok(chains[s.chain].rpc.every(x=>new URL(x).protocol==='https:'))
    for(const i of s.to){
      const t=all[i],p=route(s,t)
      const key=[s.chain,s.token,s.adapter,t.chain,t.token,t.adapter].join(':')
      assert.ok(!edges.has(key))
      edges.add(key)
      assert.equal(p.send.address,s.token)
      assert.equal(p.receive.address,t.token)
      assert.equal(p.note,m.stationName(s))
      assert.equal(s.stock,t.stock)
      assert.equal(s.hub,t.hub)
      if(s.legacy)assert.match(s.legacy.hash,/^0x[0-9a-f]{64}$/)
    }
  }
  assert.ok(edges.size>5100)
  const a=pick('stock'),b=all[a.to[0]]
  assert.throws(()=>route(a,{...b,adapter:account}))
  assert.throws(()=>route(a,{...b,token:account}))
  const r=route(a)
  assert.equal(m.oftPeer(r.to).toLowerCase(),pad(b.ondo).toLowerCase())
  assert.equal(m.sendParam(r,account,m.chzAmount(r,'0.01')).extraOptions,'0x')
  assert.throws(()=>m.recipientAddress(r,b.ondo))
})
test('Issuer limits, messenger changes and incorrect fee deductions fail closed',async()=>{
  const a=pick('stock'),t=all[a.to[0]],eid=chains[t.chain].eid
  const response={tokenId:a.stock,oftToId:a.stock,idToOft:a.adapter,idToToken:a.token,getRateLimitedAmounts:[5n,0n,2n,0n]}
  const reader={getStorageAt:async()=>pad(a.ondo).toLowerCase(),readContract:async({functionName:f})=>response[f]}
  await m.inspectIssuer(reader,a,eid,4n,false)
  await assert.rejects(()=>m.inspectIssuer(reader,a,eid,4n,true))
  response.idToToken=account
  await assert.rejects(()=>m.inspectIssuer(reader,a,eid,1n,false))
  assert.equal(m.ferryNet(105n,5n,2n,20n,100n),100n)
  assert.throws(()=>m.ferryNet(1n,1n,2n,20n,100n))
  const r=route(pick('fire'))
  const abi=parseAbi(['function addEVMCrosschainRequest(uint256,address,uint256) returns(bytes32,(uint8,uint8,uint128,bytes32,bytes,bytes32,bytes,uint256,uint256,bytes))'])
  const word=v=>toHex(v,{size:32})
  const data=encodeFunctionResult({abi,functionName:'addEVMCrosschainRequest',result:[word(1),[3,0,1n,word(r.from.evm),pad(account),word(r.to.evm),pad(account),98n,2n,'0x']]})
  m.verifyFire(r,account,account,100n,98n,data)
  assert.throws(()=>m.verifyFire(r,account,account,100n,99n,data))
  assert.throws(()=>m.verifyFire(r,account,r.to.station.adapter,100n,98n,data))
})
test('Celer matches only the selected pegged pair and never accepts an API supplied contract',()=>{
  const a=pick('celer'),b=all[a.to[0]],[s,t]=a.celer.origin?[a,b]:[b,a]
  const asset=o=>({token:{address:o.token,symbol:o.celer.coin,decimal:o.decimals,xfer_disabled:false},transfer_disabled:false})
  const from=chains[s.chain].id,to=chains[t.chain].id
  const p={org_chain_id:from,pegged_chain_id:to,org_token:asset(s),pegged_token:asset(t),vault_version:2,bridge_version:2,
    pegged_deposit_contract_addr:s.adapter,pegged_burn_contract_addr:t.adapter}
  const cfg={chains:[from,to].map(id=>({id,disabled:false})),pegged_pair_configs:[p],blocked_bridge_direct:[]}
  m.checkCelerRoute(s,t,cfg)
  cfg.blocked_bridge_direct.push({symbol:s.celer.coin,src_chain_id:from,dst_chain_id:to})
  assert.throws(()=>m.checkCelerRoute(s,t,cfg))
  cfg.blocked_bridge_direct=[]
  p.pegged_deposit_contract_addr=account
  assert.throws(()=>m.checkCelerRoute(t,s,cfg))
})
test('Threshold tBTC has a distinct recipient and redemption route, no incoming mint to zero-limit destinations',()=>{
  const p=m.whChoices(1,8453).find(x=>x.threshold)
  const send=(p)=>m.whCall({account,from:p.from,to:p.to,amount:'0.01'},0n)
  const first=decodeFunctionData({abi:m.whAbi,data:send(p).data})
  assert.equal(first.functionName,'transferTokensWithPayload')
  assert.equal(first.args[3],m.universal(m.threshold[8453].gateway))
  assert.equal(first.args[5],m.universal(account))
  const rev=m.whPair(8453,1,p.to.address,p.from.address),back=send(rev)
  assert.equal(back.to,m.threshold[8453].gateway)
  assert.equal(decodeFunctionData({abi:m.whAbi,data:back.data}).functionName,'sendTbtc')
  assert.equal(m.whChoices(1,137).some(x=>x.threshold),false)
})
test('Polygon PoS never uses an ETH route and only the selected predicate can be approved',()=>{
  const list=m.assetList(137)
  assert.ok(list.length>=390&&list.every(p=>p.mode==='pos'))
  for(const p of list){
    assert.equal(m.spender(p,true),p.parent)
    assert.equal(m.spender(p,false),null)
    assert.equal(m.assetCall(p,true,account,2n,0n).to,m.posManager)
    assert.equal(m.assetCall(p,false,account,2n,0n).to,p.two.address)
    assert.equal(m.assetCall(p,false,account,2n,0n).data.slice(0,10),'0x2e1a7d4d')
  }
  const dimo=list.find(x=>x.one.symbol==='DIMO')
  assert.equal(dimo.parent,'0x9923263fA127b3d1484cFD649df8f1831c2A74e4')
  const seam=m.assetList(8453).find(x=>x.one.symbol==='SEAM')
  assert.equal(m.spender(seam,true),null)
  assert.equal(m.spender(seam,false),m.endpoints(seam)[1])
})
test('Constrained OFTs warn only on the affected source and destination and retain the shared minimum',()=>{
  const cases=[]
  for(const a of newer.stations)for(const key of a.narrowTo||[]){
    const b=a.to.map(i=>all[i]).find(t=>t.chain===key)
    assert.ok(b)
    const r=route(a,b)
    assert.match(m.issuerNotice(a,b),/한도가 매우 작습니다/)
    assert.doesNotMatch(m.issuerNotice(b,a)||'',/한도가 매우 작습니다/)
    assert.equal(m.chzAmount(r,'0.000001'),10n**BigInt(a.decimals-a.shared))
    assert.throws(()=>m.chzAmount(r,'0.0000001'))
    cases.push(a.chain+'-'+a.symbol)
  }
  assert.equal(cases.length,7)
})
test('Separate transfers require a matching intermediate token and both live launches',()=>{
  const data={layer:[]},chains=m.chainIndex(data)
  const jobs=req('../src/lib/twoTransfers.json')
  assert.equal(jobs.length,26)
  for(const [x,y] of jobs){
    const coin=m.findCoins(chains.get(x.from),chains.get(y.to),data).find(c=>c.id===x.token.toLowerCase())
    assert.ok(coin)
    const pair=m.connectedTransfers(coin,chains,data)
    assert.ok(pair&&pair.length===2&&pair.every(x=>x.launch),x.symbol+' '+x.from+' '+y.to)
    assert.equal(pair[0].receive,pair[1].token)
    assert.equal(m.connectedTransfers({...coin,journey:[x,{...y,token:zeroHash}]},chains,data),undefined)
  }
})
