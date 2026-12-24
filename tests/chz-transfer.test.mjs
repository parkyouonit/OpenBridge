import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { PublicKey } from '@solana/web3.js'
import { decodeFunctionData, getAddress, pad, toHex, zeroAddress, parseEther } from 'viem'

const bundle=await build({stdin:{resolveDir:process.cwd(),contents:[
  'export * from "./src/lib/chzTransfer"','export * from "./src/lib/chzSolana"',
  'export * from "./src/lib/bridgeFinder"',
].join('\n')},format:'cjs',platform:'node',bundle:true,write:false,packages:'external',define:{'import.meta.env':'{}'}})
const mod={}
new Function('module','require',bundle.outputFiles[0].text)(mod,createRequire(import.meta.url))
const m=mod.exports
const ethereum='evm:1',chiliz='evm:88888',base='evm:8453',solana='solana'
const recipient=getAddress('0x'+'12'.repeat(20))
const pair=(from,to)=>m.chzRoute({from,to})
const qty=parseEther('5000')

test('Ethereum and Chiliz deposit payloads have distinct domains, contracts, exact fees and 20-byte recipients',()=>{
  for(const [a,b,domain,fee] of [[ethereum,chiliz,1,0n],[chiliz,ethereum,0,parseEther('50')]]){
    const r=pair(a,b),tx=m.depositRequest(r,recipient,qty,fee)
    assert.equal(tx.to,domain===1?'0xC94c4Ec62a59fCF4964873cC6529559Cc7717388':'0xd5242992fC9cdAcde09a2B9F40B0Ec6a9a19F72e')
    assert.equal(tx.value,domain===1?0n:qty)
    const decoded=decodeFunctionData({abi:m.depositAbi,data:tx.data})
    assert.equal(decoded.functionName,'deposit')
    assert.deepEqual(decoded.args,[domain,'0x01'+'88'.repeat(31),toHex(qty-fee,{size:32})+toHex(20,{size:32}).slice(2)+recipient.slice(2)])
    assert.equal(tx.expected,qty-fee)
  }
  assert.throws(()=>m.depositRequest(pair(chiliz,ethereum),recipient,qty,qty))
  assert.throws(()=>m.depositRequest(pair(base,chiliz),recipient,qty,0n))
  assert.throws(()=>m.depositRequest(pair(ethereum,chiliz),zeroAddress,qty,0n))
})
test('CHZ OFT pins EIDs, source amount, refund inputs, execution budget and recipient format',()=>{
  const param=m.sendParam(pair(base,chiliz),recipient,qty)
  assert.equal(param.to,pad(recipient))
  assert.equal(param.dstEid,30409)
  assert.equal(param.amountLD,param.minAmountLD)
  assert.equal(param.extraOptions,'0x00030100110100000000000000000000000000030d40')
  assert.equal(m.oftPeer(pair(base,solana).to),'0x7d50ff648ac471ecb31cca40cb6bc41cb87cf8b96b717acc56cc3f68ad2d2f40')
  assert.throws(()=>m.sendParam(pair(base,chiliz),recipient,qty+1n))
  assert.throws(()=>m.sendParam(pair(base,solana),recipient,qty))
  assert.throws(()=>m.chzAmount(pair(base,chiliz),'0.000000001'))
  assert.throws(()=>m.chzAmount(pair(base,chiliz),'1e12'))
  assert.throws(()=>m.chzAmount(pair(chiliz,ethereum),'-12'))
  assert.throws(()=>m.recipientAddress(pair(base,chiliz),m.chzChains.chiliz.adapter))
  assert.throws(()=>pair(base,ethereum))
  assert.equal(m.chzAmount(pair(solana,base),'0.00000001'),1n)
})
test('OFT 302 Solana message matches SDK byte vector and only the expected payer signs',()=>{
  const owner=new PublicKey('11111111111111111111111111111112')
  const wallet=PublicKey.findProgramAddressSync([Buffer.from('wallet')],owner)[0]
  assert.throws(()=>m.recipientAddress(pair(chiliz,solana),wallet.toBase58()))
  const user=new PublicKey('Vote111111111111111111111111111111111111111')
  const payer=PublicKey.isOnCurve(user.toBytes())?user:PublicKey.default
  for(const [target,eid,len] of [[chiliz,30409,43],[base,30184,47],['evm:4663',30416,43]]){
    const b=pair(solana,target).to
    const req=m.instructions(b,payer,recipient,123456789n)
    const ix=req.send(123456n)
    assert.equal(ix.programId.toBase58(),m.solProgram)
    assert.equal(ix.keys.length,len)
    assert.equal(ix.keys.filter(k=>k.isSigner).length,1)
    assert.equal(ix.keys[0].pubkey.toBase58(),payer.toBase58())
    assert.equal(ix.data.readUInt32LE(8),eid)
    assert.equal(ix.data.subarray(12,44).toString('hex'),pad(recipient).slice(2))
    assert.equal(ix.data.subarray(44).toString('hex'),'15cd5b070000000015cd5b0700000000000000000040e20100000000000000000000000000')
    assert.equal(req.quote.keys.length,len-14)
  }
})
test('Each review is bound to the current wallet, recipient, exact token amount, route and fee',()=>{
  const q={from:ethereum,to:chiliz,account:recipient,recipient,amount:qty,expected:qty,fee:1n,gas:100n,action:'approve',
    target:pair(ethereum,chiliz).from.address,spender:m.chainBridge.ethereum.handler,checked:Date.now()}
  m.checkReview(q,q)
  for(const changed of [{account:zeroAddress},{recipient:zeroAddress},{amount:21n},{expected:1n},{fee:2n},{gas:112n},
    {action:'send'},{spender:recipient},{target:recipient},{to:base},{from:base},{minimum:1234n}]){
    assert.throws(()=>m.checkReview(q,{...q,...changed}))
  }
  assert.throws(()=>m.checkReview({...q,checked:Date.now()-100000},q))
})
test('Base to Chiliz native uses one in-app route even with a matching Stargate feed',()=>{
  const r=pair(base,chiliz)
  const data={layer:[r.from,r.to].map(n=>({key:n.key,chainId:n.evm,name:n.name,family:'evm'})),
    assets:[r.from,r.to].map(n=>({chain:n.key,mesh:'CHZ',symbol:'CHZ',address:n.address,native:n.address==='native',adapters:[]}))}
  const index=m.chainIndex(data),coins=m.findCoins(index.get(base),index.get(chiliz),data)
  const c=coins.find(c=>c.id===r.from.address.toLowerCase())
  assert.deepEqual(c.routes.map(r=>r.launch?.type),['chiliz'])
  assert.ok(!c.routes[0].external)
})
