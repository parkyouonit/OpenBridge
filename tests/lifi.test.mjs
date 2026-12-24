import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { encodeAbiParameters, parseAbiParameters, zeroAddress, toHex } from 'viem'
const {outputFiles}=await build({stdin:{contents:"export * from './src/lib/liEngine';export * from './src/lib/liCatalog';export * from './src/lib/bridgeHistorySync';export * from './src/lib/ccipPending'",resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node'})
const api=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const source=api.network(1), target=api.network(59144), account='0x'+'ab'.repeat(20), tx='0x'+'cd'.repeat(32)
const from=api.native(source), to=api.native(target), amount=10n**17n
const i={from,to,amount:'0.1',account,order:'RECOMMENDED'}
const data=(receiver=account,dest=59144n,deposit=amount,refund=account)=>'0xee9e98e0'+encodeAbiParameters(
  parseAbiParameters('(bytes32,string,string,address,address,address,uint256,uint256,bool,bool),(bytes32,address,address,bytes32,bytes,uint256)'),
  [[tx,'layerswap','openbridge',zeroAddress,zeroAddress,receiver,deposit,dest,false,false],[tx,account,refund,tx,'0x',1n]]).slice(2)
const fixture=()=>({tool:'layerswap',action:{fromToken:from,toToken:to,fromChainId:1,toChainId:59144,fromAddress:account,toAddress:account,fromAmount:String(amount),slippage:0.005},
 estimate:{fromAmount:String(amount),toAmount:String(amount-1n),toAmountMin:String(amount-2n),gasCosts:[{amount:'12',token:from}],executionDuration:30},
 transactionRequest:{from:account,to:source.diamond,chainId:1,value:toHex(amount),data:data()}})
const record={id:randomUUID(),direction:'lifi',time:Date.now(),source:'signing',kind:'eth-send',arrival:'waiting',
  sender:account,recipient:account,amount:'0.1',token:from.address,receiveToken:to.address,symbol:'ETH',targetSymbol:'ETH',fromChain:1,toChain:59144,tool:'across',digest:tx}
test('Unified finder opens the L1/L2 form, filters cover both directions and exclude same chain',()=>{
  const shell=readFileSync('src/BridgeApp.tsx','utf8')
  assert.match(shell, /page === 'finder' \? <BridgeFinder/)
  assert.match(shell, /page === 'lifi' \? <LiBridgePage/)
  assert.doesNotMatch(shell, /method-tabs/)
  assert.deepEqual(api.available('eth',42161).map(n=>n.id),[1])
  for(const id of [42161,59144,10,8453])assert.ok(api.available('eth',1).some(n=>n.id===id))
  assert.ok(!api.available('rollups',59144).some(n=>[1,59144].includes(n.id)))
  assert.equal(api.routeGroup(42161,8453),'rollups')
  assert.ok(api.available('all').length>=50)
  for(const n of api.available('all')){
    assert.ok(!api.available('all',n.id).some(c=>c.id===n.id))
    assert.match(n.diamond,/^0x[0-9a-f]{40}$/)
  }
})
test('Reject wrong router, source, calldata receiver, amount, destination and excessive fees',()=>{
  const q=api.validateQuote(i,fixture())
  assert.equal(q.amount,amount)
  for(const change of [{to:account},{from:zeroAddress},{value:toHex(amount+1n)},{data:data(zeroAddress)},{data:data(account,10n)},{data:data(account,59144n,30n)},{data:'0x1234'},{data:'0x12345678'+data().slice(10)},{data:data()+'00'},{data:data(account,59144n,amount,zeroAddress)}]){
    const f=fixture();Object.assign(f.transactionRequest,change);assert.throws(()=>api.validateQuote(i,f))
  }
  for (const v of ['0','1e3','-1','0.0000000000000000001'])assert.throws(()=>api.rawAmount(v,from))
})
test('Only explicit, unexpired, wallet-matched calls reach the mock provider',async()=>{
  const q=api.validateQuote(i,fixture()),calls=[]
  const p={request:async({method,params})=>{if(method==='eth_accounts')return [account];if(method==='eth_chainId')return '0x1';calls.push({method,params});return tx}}
  await assert.rejects(api.requestSignature(p,{...q,time:0},{call:q.call}))
  await assert.rejects(api.requestSignature(p,{...q,i:{...i,account:undefined}},{call:q.call}))
  await assert.rejects(api.walletMatches(p,account,10))
  assert.equal(calls.length,0)
  assert.equal(await api.requestSignature(p,q,{call:q.call}),tx)
  assert.equal(calls.length,1)
  assert.equal(calls[0].method,'eth_sendTransaction')
})
test('Arrival, refund and partial outcomes stay distinct and only the requested transaction can match',()=>{
  const r={...record,source:'success',tx}
  const x={sending:{txHash:tx,chainId:1},receiving:{txHash:tx,chainId:59144,token:to},toAddress:account,status:'DONE',substatus:'COMPLETED'}
  assert.equal(api.delivery(r,x).arrival,'success')
  assert.equal(api.delivery(r,{...x,toAddress:zeroAddress}).arrival,'waiting')
  assert.equal(api.delivery(r,{...x,substatus:'REFUNDED'}).outcome,'refunded')
  assert.equal(api.delivery(r,{...x,substatus:'PARTIAL'}).outcome,'partial')
  assert.equal(api.delivery({...r,source:'submitted'},x).arrival,'waiting')
})
test('Public LI.FI reservations, stale release, and record filtering run locally',async t=>{
  const storage=new class {getItem(k){return this[k]??null} setItem(k,v){this[k]=v}}()
  for(const [key,value] of Object.entries({localStorage:storage,navigator:{locks:{request:(_,opts,fn)=>fn({})}}})){
    const orig=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>{if(orig)Object.defineProperty(globalThis,key,orig);else delete globalThis[key]})
  }
  t.mock.method(globalThis,'fetch',()=>assert.fail('unexpected private API call'))
  await api.reserveLi(record)
  await assert.rejects(api.reserveLi({...record,id:randomUUID()}))
  await api.releasePending(record)
  assert.equal(api.liHistory()[0].source,'dismissed')
  api.saveLi({...record,tx,source:'submitted'})
  await assert.rejects(api.releasePending(record))
  await api.syncHistory()
  assert.equal(api.readSharedHistory().rows[0].protocol,'lifi')
})
