import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { zeroAddress, parseEther, formatEther, decodeFunctionData, parseAbi, encodeFunctionData, erc20Abi } from 'viem'
const {outputFiles}=await build({stdin:{contents:"export * from './src/lib/officialBridge';export * from './src/lib/liEngine';export * from './src/lib/officialProgress';",resolveDir:process.cwd()},platform:'node',bundle:true,write:false,format:'esm'})
const m=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const account='0x'+'12'.repeat(20),hash='0x'+'67'.repeat(32)
const intent=(a,b)=>({account,from:m.canonicalToken(a),to:m.canonicalToken(b),amount:'0.125',order:'RECOMMENDED'})
function q(a,b,fee=0n){
  const i=intent(a,b),call=m.buildCanonical(i,fee)
  return {call,tool:m.canonicalTool,i,fees:[{cost:formatEther(fee)+' ETH'}],amount:parseEther(i.amount),time:Date.now()}
}
test('All sixteen official ETH pairs are direct and pinned in both directions',()=>{
  const selectors={59144:['9f3ce55a','9f3ce55a'],42161:['439370b1','25e16063'],42170:['439370b1','25e16063'],
    10:['e11013dd','e11013dd'],8453:['e11013dd','e11013dd'],5000:['9a2ac6d5','a3a79548'],324:['d52471c1','51cff8d9'],534352:['ce0b63ce','2fcc29fa']}
  for(const id of [130,480,57073,1868,34443,4326,7777777,81224])selectors[id]=['e11013dd','e11013dd']
  assert.equal(m.officialIds.length,16)
  for(const id of m.officialIds)for(const deposit of [true,false]){
    const f=deposit?1:id,t=deposit?id:1
    const x=q(f,t)
    assert.equal(x.call.data.slice(2,10),selectors[id][deposit?0:1])
    assert.equal(x.call.to,m.routers[id][deposit?0:1])
    assert.equal(x.call.value,f===5000?0n:x.amount)
    m.verifyCanonical(x)
  }
  assert.equal(m.canonicalToken(5000).address,m.mantleETH)
  assert.throws(()=>q(10,8453))
  assert.throws(()=>q(1,56))
  assert.throws(()=>q(1,10,1n))
})
test('Linea fee, Scroll call and ZKsync refund preserve recipient and full original amount',()=>{
  const l=q(59144,1,41n),s=q(1,534352,57n),z=q(1,324,66n)
  function decode(x,fn){return decodeFunctionData({abi:parseAbi(['function '+fn]),data:x.call.data}).args}
  assert.deepEqual(decode(l,'sendMessage(address,uint256,bytes)'),[account,41n,'0x'])
  assert.deepEqual(decode(s,'depositETH(address,uint256,uint256)'),[account,s.amount,200000n])
  assert.deepEqual(decode(z,'requestL2TransactionDirect((uint256,uint256,address,uint256,bytes,uint256,uint256,bytes[],address))')[0],
    [324n,z.amount+66n,account,z.amount,'0x',500000n,800n,[],account])
  assert.equal(l.call.value,l.amount+41n)
  assert.equal(s.call.value,s.amount+57n)
  assert.equal(z.call.value,z.amount+66n)
})
test('Mismatch, stale quote, changed fees, tampered recipient and wrong chain never reach a wallet',async()=>{
  const x=q(1,10),writes=[]
  const p={request:async a=>a.method==='eth_accounts'?[account]:a.method==='eth_chainId'?'0x1':(writes.push(a),hash)}
  for(const changed of [{time:0},{fees:[{cost:'2 ETH'}]},{call:{...x.call,to:account}},
    {call:{...x.call,data:x.call.data+'00'}},{i:{...x.i,account:zeroAddress}},{amount:x.amount+1n},{i:{...x.i,to:{...x.i.to,address:account}}}]){
    await assert.rejects(m.requestSignature(p,{...x,...changed},{call:x.call},true))
  }
  await assert.rejects(m.requestSignature(p,x,{call:x.call}))
  await assert.rejects(m.requestSignature(p,q(10,1),{call:x.call},true))
  assert.equal(writes.length,0)
  assert.equal(await m.requestSignature(p,x,{call:x.call},true),hash)
  assert.equal(writes.length,1)
  assert.equal(writes[0].params[0].to,x.call.to)
})
test('Mantle ETH only approves the exact amount and the official L2 contract',async()=>{
  const x=q(5000,1),writes=[]
  const p={request:async a=>a.method==='eth_accounts'?[account]:a.method==='eth_chainId'?'0x1388':(writes.push(a),hash)}
  const approve=(n)=>({approve:true,call:{to:m.mantleETH,value:0n,data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[x.call.to,n]})}})
  await assert.rejects(m.requestSignature(p,x,approve(x.amount+1n),true))
  assert.equal(await m.requestSignature(p,x,approve(x.amount),true),hash)
  assert.equal(writes.length,1)
  assert.equal(writes[0].params[0].value,'0x0')
})
test('No portal links or automatic signatures, forged cross-account proofs fail before RPC',async()=>{
  const src=readFileSync('src/components/LiBridgePage.tsx','utf8')
  assert.doesNotMatch(src,/href=|window\.open|portals\[/)
  assert.match(src,/if\(official\)await recheckCanonical/)
  const r={kind:'eth-send',fromChain:1,toChain:42161,tool:m.canonicalTool,tx:hash,source:'success',arrival:'waiting',amount:'0.01',sender:account,recipient:zeroAddress}
  await assert.rejects(m.officialProgress(r),/원래 거래/)
  await assert.rejects(m.officialProgress({...r,recipient:account,kind:'approve'}),/원래 거래/)
  const proof=readFileSync('src/components/OfficialTasks.tsx','utf8')
  assert.match(proof,/value:'0x0'/)
  assert.match(proof,/connectionTest\(\)/)
})
