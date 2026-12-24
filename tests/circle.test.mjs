import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { concat, decodeFunctionData, getAddress, pad, parseAbi, toHex, zeroAddress, zeroHash } from 'viem'
const req=createRequire(import.meta.url),mod={}
const out=await build({stdin:{resolveDir:process.cwd(),contents:['circleEngine','chzTransfer','circleCatalog','bridgeFinder']
  .map(k=>'export * from "./src/lib/'+k+'"').join('\n')},format:'cjs',platform:'node',bundle:true,write:false,packages:'external',define:{'import.meta.env':'{}'}})
new Function('module','require',out.outputFiles[0].text)(mod,req)
const m=mod.exports
const id=n=>'evm:'+n.id,sender=getAddress('0x'+'17'.repeat(20)),recipient=getAddress('0x'+'2a'.repeat(20))
const abi=parseAbi(['function depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)'])
const [a,b]=m.circleNetworks
const amount=1234567n
test('Circle CCTP matches both domains and native USDC addresses on all configured EVM pairs',()=>{
  const pins=m.circleNetworks
  assert.equal(new Set(pins.map(t=>t.id)).size,25)
  assert.equal(new Set(pins.map(t=>t.domain)).size,25)
  let count=0
  for(const x of pins)for(const y of pins){
    if(x===y){assert.equal(m.circleRoute(id(x),id(y)),undefined);continue}
    const r=m.circleRoute(id(x),id(y))
    assert.ok(r)
    const pair={from:id(x),to:id(y),path:r.path}
    assert.equal(m.chzRoute(pair).from.address,x.token)
    assert.equal(r.receive.address,y.token)
    assert.equal(m.chzAmount(r,'1.234567'),amount)
    assert.ok(m.chainFor(r.from).rpc.length)
    const data=m.burnData(x,y,recipient,amount)
    const call=decodeFunctionData({abi,data})
    assert.equal(call.functionName,'depositForBurn')
    assert.deepEqual(call.args,[amount,y.domain,pad(recipient).toLowerCase(),x.token,zeroHash,0n,2000])
    count++
  }
  assert.equal(count,600)
})
test('USDC.e cannot substitute for native USDC and stale selections cannot start a burn',()=>{
  const data={layer:[]},idx=m.chainIndex(data)
  const coin=m.findCoins(idx.get('evm:1'),idx.get('evm:42161'),data).find(t=>t.id===a.token.toLowerCase())
  const selected=coin.routes.find(r=>r.key==='cctp')
  assert.ok(selected.launch.path.startsWith('cctp:'))
  assert.equal(selected.receive.symbol,'USDC')
  assert.equal(selected.receive.address.toLowerCase(),'0xaf88d065e77c8cc2239327c5edb3a432268e5831')
  assert.throws(()=>m.chzRoute({...selected.launch,path:selected.launch.path+'x'}))
  assert.throws(()=>m.chzRoute({...selected.launch,to:'evm:10'}))
  assert.throws(()=>m.sendParam(m.chzRoute(selected.launch),recipient,amount))
  for(const t of [zeroAddress,b.minter,b.transmitter,b.token,b.messenger])assert.throws(()=>m.burnData(a,b,t,amount))
})
test('Standard receipt verification rejects any change to contracts, recipient, amount, fees, caller or domain',()=>{
  const u=x=>toHex(x,{size:4}),w=x=>toHex(x,{size:32})
  const msg=signed=>concat([u(1),u(a.domain),u(b.domain),signed?w(1):zeroHash,pad(a.messenger),pad(b.messenger),
    zeroHash,u(2000),u(signed?2000:0),u(1),pad(a.token),pad(recipient),w(amount),pad(sender),zeroHash,zeroHash,zeroHash])
  const verify=(raw,signed=true)=>m.checkMessage(raw,a,b,sender,recipient,amount,signed)
  assert.equal(verify(msg(true)),w(1))
  assert.equal(verify(msg(false),false),zeroHash)
  assert.throws(()=>verify(msg(false)))
  for(const offset of [0,4,8,44,76,108,140,148,152,184,216,248,280,312]){
    const raw=msg(true),i=2+offset*2
    assert.throws(()=>verify(raw.slice(0,i)+'ab'+raw.slice(i+2)))
  }
  assert.throws(()=>verify(msg(true)+'01'))
})
