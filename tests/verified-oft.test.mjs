import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { PublicKey } from '@solana/web3.js'
import { getAddress, pad, zeroAddress } from 'viem'

const req=createRequire(import.meta.url)
const bundle=await build({stdin:{resolveDir:process.cwd(),contents:['verifiedOft','chzTransfer','chzSolana','bridgeFinder','bridgeFees','ccipEvm']
  .map(k=>'export * from "./src/lib/'+k+'"').join('\n')},format:'cjs',platform:'node',bundle:true,write:false,packages:'external',define:{'import.meta.env':'{}'}})
const mod={}
new Function('module','require',bundle.outputFiles[0].text)(mod,req)
const m=mod.exports
const {chains,stations}=req('../src/lib/verifiedOft.json')
const id=s=>s.chain==='solana'?'solana':'evm:'+chains[s.chain].id
const recipient=getAddress('0x'+'12'.repeat(20))
function route(a,b,symbol,pool=false){
  const from=typeof a==='number'?'evm:'+a:a,to=typeof b==='number'?'evm:'+b:b
  const leg=m.oftPaths(from,to).find(({a})=>a.symbol===symbol&&!!a.msg===pool)
  assert.ok(leg)
  return m.chzRoute({from,to,path:leg.id})
}
test('Every published route binds both assets, adapters, domain and shared units',()=>{
  let oft=0,sg=0,sol=0
  for(const [key,n] of Object.entries(chains)){
    assert.ok(n.id>0&&n.eid>30000&&n.rpc.length&&n.rpc.every(x=>new URL(x).protocol==='https:'))
    assert.equal(n.endpoint,getAddress(n.endpoint))
    assert.ok(key)
  }
  for(const a of stations){
    assert.equal(a.to.length,new Set(a.to).size)
    assert.ok(a.shared>=0&&a.shared<=a.decimals)
    if(a.chain!=='solana'){
      assert.equal(getAddress(a.adapter),a.adapter)
      assert.notEqual(a.adapter,zeroAddress)
      if(a.token!=='native')assert.equal(getAddress(a.token),a.token)
    }
    for(const i of a.to){
      const b=stations[i]
      assert.ok(b&&id(a)!==id(b))
      assert.equal(a.shared,b.shared)
      assert.equal(a.fan,b.fan)
      assert.equal(a.asset,b.asset)
      if(a.msg){assert.ok(a.asset&&b.msg);sg++}
      else if(a.chain==='solana'||b.chain==='solana'){assert.ok(a.fan);sol++}
      else oft++
    }
  }
  assert.ok(sg>=1500&&oft>=5700&&sol>=330)
})
test('Hedera transaction value is in weibars, independent of ABI tinybars. Tempo CCIP pays only pathUSD',()=>{
  assert.equal(m.rpcFee(295,3421427726n),34214277260000000000n)
  assert.equal(m.rpcFee(1,3421427726n),3421427726n)
  assert.equal(m.tempoCharge(2000000000001n),3n)
  const intent={amount:1n,recipient,path:{source:{chainId:'4217'},dest:{family:'evm'},sendToken:{tokenAddress:recipient}}}
  assert.equal(m.routerMessage(intent).feeToken,m.pathUsd)
  intent.path.source.chainId='295'
  assert.equal(m.routerMessage(intent).feeToken,zeroAddress)
})
test('Alternative fee token, spender and exact allowance cannot silently change between review and signature',async()=>{
  const LZD='0x0cEb237E109eE22374a567c6b09F373C73FA4cBb'
  const rpc={readContract:async x=>({nativeToken:LZD,userTokens:zeroAddress,quoteUserTokenFee:100n,symbol:'LZD',decimals:6,balanceOf:200n,allowance:99n}[x.functionName])}
  const gas=await m.tempoGas(rpc,recipient)
  assert.equal(gas.address,m.pathUsd)
  const find=s=>stations.find(t=>t.chain==='tempo'&&t.symbol===s)
  const fee=async s=>m.altPayment(rpc,4217,chains.tempo.endpoint,find(s).adapter,gas,100n)
  const payment=await fee('USDT0')
  assert.equal(payment.address,LZD)
  assert.equal((await fee('frxUSD')).address,m.pathUsd)
  assert.equal(await m.tokenFeeApproval(rpc,recipient,payment,find('USDT0').adapter,100n),true)
  assert.equal(await m.tokenFeeApproval(rpc,recipient,payment,find('USDT0').adapter,98n),false)
  await assert.rejects(()=>m.tokenFeeApproval(rpc,recipient,payment,recipient,201n))
  await assert.rejects(()=>m.altPayment(rpc,4217,chains.anubis.endpoint,recipient,gas,100n))
  assert.equal(m.oftPaths('evm:4217','evm:1').some(p=>p.a.symbol==='USDY'),true)
  await assert.rejects(()=>fee('USDY'))
  await assert.rejects(()=>m.altPayment({...rpc,getCode:async()=>'0x01',getStorageAt:async()=>pad(recipient)},4217,chains.tempo.endpoint,find('USDY').adapter,gas,100n))
  const q={feeAsset:payment,feeApproval:true,gasAsset:gas,checked:Date.now(),fee:100n,gas:200n}
  assert.doesNotThrow(()=>m.checkReview(q,q))
  for(const change of [{fee:99n},{gasAsset:payment},{feeAsset:gas},{feeApproval:false}])
    assert.throws(()=>m.checkReview(q,{...q,...change}))
})
test('Stargate native and ERC-20 use the same Taxi pool ID with different tokens and exact limit',()=>{
  for(const symbol of ['ETH','USDC']){
    const r=route(1,8453,symbol,true)
    assert.equal(r.from.address==='native',symbol==='ETH')
    assert.equal(r.receive.symbol,symbol)
    assert.equal(r.from.station.asset,symbol==='ETH'?13:1)
    assert.equal(m.oftPeer(r.to),pad(r.to.station.msg,{size:32}))
    const amount=m.chzAmount(r,'2.000001'),param=m.sendParam(r,recipient,amount)
    assert.equal(param.dstEid,30184)
    assert.equal(param.amountLD,amount)
    assert.equal(param.minAmountLD,amount)
    assert.equal(param.oftCmd,'0x')
    assert.equal(param.extraOptions,'0x')
    assert.throws(()=>m.chzAmount(r,'2.0000001'))
    assert.throws(()=>m.recipientAddress(r,r.to.station.msg))
    assert.throws(()=>m.recipientAddress(r,r.to.station.adapter))
  }
})
test('Issuer assets are selected in the app without a network catalog and reject changed deployments',()=>{
  const data={layer:[]},index=m.chainIndex(data)
  const all=m.findCoins(index.get('evm:8453'),index.get('evm:88888'),data)
  const official=all.flatMap(c=>c.routes.filter(p=>p.project==='Chiliz'))
  assert.equal(official.length,84)
  assert.ok(official.every(p=>p.launch&&!p.external))
  const t=all.find(c=>c.symbol==='ACM').routes.find(p=>p.project==='Chiliz').launch
  assert.equal(m.chzRoute(t).send.symbol,'ACM')
  assert.throws(()=>m.chzRoute({...t,path:t.path+'x'}))
  assert.throws(()=>m.chzRoute({...t,to:'evm:1'}))
  assert.throws(()=>m.chzRoute({...t,from:t.to,to:t.from}))
  const r=route(8453,88888,'PEPPER')
  assert.equal(r.from.station.approve,false)
  assert.throws(()=>m.chzAmount(r,'0.0001'))
})
test('All Solana OFT transactions use only the selected mint, store, payer and peer accounts',()=>{
  const owner=new PublicKey('11111111111111111111111111111111')
  let count=0
  for(const to of ['evm:88888','evm:8453','evm:4663']){
    for(const p of m.oftPaths('solana',to)){
      const r=m.chzRoute({from:'solana',to,path:p.id})
      const amount=m.chzAmount(r,'1'),ix=m.instructions(r.to,owner,recipient,amount).send(1n)
      assert.equal(ix.keys[5].pubkey.toBase58(),r.from.address)
      assert.equal(ix.keys[2].pubkey.toBase58(),p.a.adapter)
      assert.deepEqual(ix.keys.filter(k=>k.isSigner).map(k=>k.pubkey.toBase58()),[owner.toBase58()])
      assert.equal(ix.data.readBigUInt64LE(44),amount)
      if(m.quantum(r)>1n)assert.throws(()=>m.instructions(r.to,owner,recipient,amount+1n))
      count++
    }
  }
  assert.equal(count,167)
})
