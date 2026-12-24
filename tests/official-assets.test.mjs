import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { zeroAddress, encodeEventTopics,encodeAbiParameters, formatEther, decodeFunctionData, parseAbi, encodeFunctionData, erc20Abi } from 'viem'
const {outputFiles}=await build({stdin:{contents:"export * from './src/lib/officialBridge';export * from './src/lib/liEngine';export * from './src/lib/officialProgress';export * from './src/lib/officialAssets';export * from './src/lib/officialTokenEngine';",resolveDir:process.cwd()},platform:'node',bundle:true,write:false,format:'esm'})
const m=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const account='0x'+'12'.repeat(20),hash='0x'+'67'.repeat(32)

const ids=m.officialIds
const pair=(id,sym)=>m.assetList(id).find(p=>p.one.symbol===sym)
function quote(p,deposit) {
  const i={account,from:deposit?p.one:p.two,to:deposit?p.two:p.one,amount:'1',order:'RECOMMENDED'}
  const amount=10n**BigInt(i.from.decimals)
  const ticket=deposit&&p.mode==='arb'?{price:2n,units:3n,submission:4n}:undefined
  const fee=ticket?10n:deposit&&['linea','lineaNative','zk','zkNative','scroll'].includes(p.mode)?1n:0n
  const call=m.assetCall(p,deposit,account,amount,fee,ticket)
  return {i,call,amount,time:Date.now(),ticket,spender:m.spender(p,deposit),tool:m.canonicalTool,
    fees:[{cost:formatEther(fee)+(i.from.chainId===5000?' MNT':' ETH')}]}
}
test('Every deployed token pair resolves from both addresses, with two direct encodings and exact decimals',()=>{
  let count=0,blocked=0
  for(const id of ids){
    const list=m.assetList(id)
    assert.equal(list[0].mode,'eth')
    assert.equal(new Set(list.map(p=>p.one.address)).size,list.length)
    assert.equal(new Set(list.map(p=>p.two.address)).size,list.length)
    for(const p of list.slice(1)){
      count++
      for(const dep of [true,false]){
        const q=quote(p,dep)
        assert.equal(m.requirePair(q.i.from,q.i.to),p)
        assert.equal(q.call.to,m.endpoints(p)[dep?0:1])
        if(q.ticket)assert.deepEqual(m.ticketFromData(q.call.data),q.ticket)
        m.verifyCanonical(q)
      }
    }
    for(const item of m.exclusions(id)){
      blocked++
      assert.ok(item.reason)
      assert.equal(m.pairByAddress(1,id,item.l1,item.l2),undefined)
    }
  }
  assert.ok(count>=2080);assert.ok(blocked>0)
})
test('Nonstandard routes bind to their own gateways and distinguish native MNT, ZK and the bridged USDbC',()=>{
  const arb=pair(42161,'ARB'),zk=pair(324,'ZK'),mnt=pair(5000,'MNT')
  assert.equal(m.spender(arb,true),null)
  assert.equal(m.spender(arb,false),arb.child)
  assert.equal(m.spender(zk,true),null)
  assert.ok(m.spender(zk,false))
  for(const s of ['USDC','EURC','WETH'])assert.equal(m.spender(pair(534352,s),false),pair(534352,s).child)
  assert.equal(m.spender(pair(42161,'USDC'),true),pair(42161,'USDC').parent)
  assert.equal(quote(mnt,false).call.value,10n**18n)
  assert.equal(quote(mnt,true).call.value,0n)
  assert.equal(pair(8453,'USDC').two.symbol,'USDbC')
  for(const id of [10,42161])assert.equal(pair(id,'USDC').two.symbol,'USDC.e')
  assert.ok(m.exclusions(59144).some(t=>t.symbol==='USDC'))
  assert.equal(pair(10,'BitBTC'),undefined)
  const moon=pair(42170,'MOON')
  assert.equal(m.spender(moon,true),null)
  assert.equal(m.spender(moon,false),moon.child)
  assert.throws(()=>m.requirePair(pair(8453,'USDC').one,pair(8453,'DAI').two))
  assert.throws(()=>m.requirePair({...arb.one,decimals:6},arb.two))
})
test('Only the reviewed amount to the pinned gateway reaches a mock wallet, separately from transfer',async()=>{
  const q=quote(pair(42161,'USDC'),true),writes=[]
  const wallet={request:async a=>a.method==='eth_accounts'?[account]:a.method==='eth_chainId'?'0x1':(writes.push(a),hash)}
  const approve=(spender,amount)=>({approve:true,call:{to:q.i.from.address,value:0n,data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[spender,amount]})}})
  const ok=approve(q.spender,q.amount)
  for(const bad of [approve(q.call.to,q.amount),approve(q.spender,q.amount+1n)])await assert.rejects(m.requestSignature(wallet,q,bad,true))
  for(const changes of [{spender:q.call.to},{amount:q.amount+1n},{ticket:{...q.ticket,price:3n}},{call:{...q.call,to:account}},{i:{...q.i,account:zeroAddress}}])
    await assert.rejects(m.requestSignature(wallet,{...q,...changes},ok,true))
  assert.equal(writes.length,0)
  await m.requestSignature(wallet,q,ok,true)
  assert.equal(writes.length,1)
  assert.equal(writes[0].params[0].to,q.i.from.address)
  const approval=decodeFunctionData({abi:erc20Abi,data:writes[0].params[0].data})
  assert.deepEqual(approval.args,[q.spender,1000000n])
  await m.requestSignature(wallet,q,{approve:false,call:q.call},true)
  assert.equal(writes.length,2)
  assert.equal(writes[1].params[0].to,q.call.to)
})
test('Destination verification requires the correct asset, recipient and amount in a Transfer event',()=>{
  const token=pair(8453,'USDC').two.address
  const abi=parseAbi(['event Transfer(address indexed from,address indexed to,uint256 value)'])
  const topics=encodeEventTopics({abi,eventName:'Transfer',args:{from:zeroAddress,to:account}})
  const receipt={logs:[{address:token,topics,data:encodeAbiParameters([{type:'uint256'}],[1000000n])}]}
  assert.ok(m.deliveredToken(receipt,token,account,1000000n))
  for(const args of [[account,account,1000000n],[token,zeroAddress,1000000n],[token,account,1n]])assert.equal(m.deliveredToken(receipt,...args),false)
})
