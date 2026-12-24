import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { zeroAddress, decodeFunctionData, encodePacked, encodeEventTopics, encodeAbiParameters,
  parseAbiParameters, erc20Abi, parseEther, toHex, hexToBytes, getAddress } from 'viem'
const {outputFiles}=await build({stdin:{contents:"export * from './src/lib/wormhole';export * from './src/lib/wormholeCatalog';export * from './src/lib/wormholeProgress';export * from './src/lib/liEngine';export * from './src/lib/recentRoutes';export * from './src/lib/amountBalance';",resolveDir:process.cwd()},platform:'node',bundle:true,write:false,format:'esm'})
const m=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))
const account='0x'+'12'.repeat(20),hash='0x'+'67'.repeat(32)
const make=(p)=>({account,from:p.from,to:p.to,amount:'0.125',order:'RECOMMENDED'})
const native=m.whPairs(1,56).find(p=>p.from.address===zeroAddress)
const token=m.whPairs(1,56).find(p=>p.asset===native.asset&&p.from.address!==zeroAddress)
const i=make(native),amount=parseEther(i.amount),call=m.whCall(i,0n)
const q={i,call,amount,tool:'wh_wtt',time:Date.now(),fees:[{cost:'0 ETH'}],expected:i.amount,minimum:i.amount}
const r={direction:'lifi',kind:'eth-send',source:'success',arrival:'waiting',id:'a',tx:hash,amount:i.amount,
  fromChain:1,toChain:56,sender:account,recipient:account,digest:m.fingerprint(call),token:i.from.address,receiveToken:i.to.address,symbol:'ETH',targetSymbol:'WETH',tool:'wh_wtt'}

test('WTT offers only reciprocal peers and unambiguous deployments, including native aliases',()=>{
  let directions=0,erc=0
  const origins=new Set(),deployments=new Set()
  for(const a of m.whChains) {
    const dest=m.whDestinations(a.id)
    assert.ok(dest.length>0)
    for(const b of dest) {
      directions++
      const options=m.whPairs(a.id,b.id)
      assert.ok(a.peers.includes(b.id)&&b.peers.includes(a.id))
      assert.equal(new Set(options.map(p=>p.from.address)).size,options.length)
      for(const p of options) {
        assert.equal(m.whPair(a.id,b.id,p.from.address,p.to.address),p)
        assert.ok(p.precision<=8&&p.precision<=p.from.decimals)
        assert.notEqual(p.to.address,zeroAddress)
        if(p.from.address===zeroAddress){assert.equal(p.wid,a.wid);continue}
        erc++
        origins.add(p.wid+':'+p.asset)
        deployments.add(a.id+':'+p.from.address)
        const reverse=m.whPair(b.id,a.id,p.to.address,p.from.address)
        assert.equal(p.asset,reverse.asset)
        assert.equal(p.wid,reverse.wid)
      }
    }
  }
  assert.equal(m.whChains.length,19)
  assert.equal(directions,310)
  assert.equal(erc,15950)
  assert.equal(origins.size,1532)
  assert.equal(deployments.size,4671)
  assert.throws(()=>m.whChain(0))
})
test('WTT exact recipient, destination, amount and zero relayer fee for native and ERC20',()=>{
  for (const p of [native,token]) {
    const tx=m.whCall(make(p),13n)
    const {functionName,args}=decodeFunctionData({abi:m.whAbi,data:tx.data})
    assert.equal(tx.to,getAddress(m.whChain(1).bridge))
    assert.equal(tx.value,13n+(p===native?amount:0n))
    assert.equal(functionName,p===native?'wrapAndTransferETH':'transferTokens')
    assert.deepEqual(args.slice(-4),[4,m.universal(account),0n,0])
    if(p===token)assert.deepEqual(args.slice(0,2),[p.from.address,amount])
  }
  assert.equal(m.portion({raw:parseEther('1.123456789'),decimals:18,precision:native.precision},5000n),'0.56172839')
  for(const n of ['0','0.000000001','184467440738'])assert.throws(()=>m.whCall({...i,amount:n},0n))
  assert.throws(()=>m.whCall({...i,to:{...i.to,address:account}},0n))
  assert.throws(()=>m.whCall({...i,account:undefined},0n))
})
test('WTT cannot substitute another spender, payee, fee or LI.FI method while signing',async()=>{
  m.verifyWh(q)
  const requests=[]
  const mock={request:async({method})=>{requests.push(method);return method==='eth_accounts'?[account]:method==='eth_chainId'?'0x1':hash}}
  const check={call,approve:false}
  for(const edit of [{spender:account},{call:{...call,to:account}},{call:{...call,value:amount+1n}},
    {i:{...i,account:'0x'+'34'.repeat(20)}},{tool:'other'}])
    await assert.rejects(m.requestSignature(mock,{...q,...edit},check,false,true))
  await assert.rejects(m.requestSignature(mock,q,check))
  assert.deepEqual(requests,[])
  assert.equal(await m.requestSignature(mock,q,check,false,true),hash)
  assert.equal(requests.filter(s=>s==='eth_sendTransaction').length,1)
  assert.equal(await m.trackLi(r),r)
})
test('only a completed original WTT route becomes a Wormhole shortcut',()=>{
  const done={...r,arrival:'success',destinationHash:hash}
  const rows=[r,{...done,tool:'wh_claim_a'},{...done,kind:'approve'},{...done,source:'failed'},done,done]
  const items=m.recentRoutes(rows.map(record=>({protocol:'lifi',record})))
  assert.equal(items.length,1)
  assert.equal(items[0].protocol,'wormhole')
  assert.equal(items[0].receiveToken,i.to.address)
  assert.equal(items[0].amount,undefined)
})
test('WTT claim matches Core message, signed body, destination redemption and actual token transfer',async()=>{
  const a=m.whChain(1),b=m.whChain(56),sequence=23n,consistency=15,emitter=m.universal(a.bridge)
  const payload=encodePacked(['uint8','uint256','bytes32','uint16','bytes32','uint16','uint256'],
    [1,12500000n,native.asset,2,m.universal(account),4,0n])
  const body=encodePacked(['uint32','uint32','uint16','bytes32','uint64','uint8','bytes'],[10,0,2,emitter,sequence,consistency,payload])
  const vaa=hexToBytes('0x010000000701'+'00'.repeat(66)+body.slice(2))
  const msg={chain:2,emitter,sequence,consistency,payload}
  const digest=m.whProof(vaa,msg)
  for(const edit of [{chain:4},{emitter:m.universal(account)},{sequence:24n},{consistency:4},{payload:'0x01'}])
    assert.throws(()=>m.whProof(vaa,{...msg,...edit}))
  const src=m.client(1),dst=m.client(56)
  const old=globalThis.fetch,backupS={...src},backupD={...dst}
  try{
    const sourceLog={address:a.core,topics:encodeEventTopics({abi:m.whAbi,eventName:'LogMessagePublished',args:{sender:a.bridge}}),
      data:encodeAbiParameters(parseAbiParameters('uint64,uint32,bytes,uint8'),[sequence,0,payload,consistency])}
    const deliveryLog={address:b.bridge,topics:encodeEventTopics({abi:m.whAbi,eventName:'TransferRedeemed',args:{
      emitterChainId:2,emitterAddress:emitter,sequence}}),data:'0x'}
    const received={address:i.to.address,topics:encodeEventTopics({abi:erc20Abi,eventName:'Transfer',args:{from:zeroAddress,to:account}}),
      data:toHex(amount,{size:32})}
    Object.assign(src,{getChainId:async()=>1,getTransaction:async()=>({hash,from:account,to:a.bridge,input:call.data,value:amount,blockHash:hash}),
      getTransactionReceipt:async()=>({transactionHash:hash,status:'success',blockHash:hash,logs:[sourceLog]})})
    let completed=false,logs=[deliveryLog,received],simulations=0
    Object.assign(dst,{getChainId:async()=>56,readContract:async x=>{assert.equal(x.args[0],digest);return completed},
      call:async x=>{assert.equal(x.to,getAddress(b.bridge));simulations++},
      getTransactionReceipt:async()=>({transactionHash:hash,status:'success',logs})})
    globalThis.fetch=async()=>new Response(null,{status:404})
    assert.equal((await m.whProgress(r)).call,undefined)
    globalThis.fetch=async()=>Response.json({data:{vaa:Buffer.from(vaa).toString('base64')}})
    const step=await m.whProgress(r)
    assert.equal(step.stage,'claim')
    assert.equal(step.call.value,0n)
    assert.equal(decodeFunctionData({abi:m.whAbi,data:step.call.data}).functionName,'completeTransfer')
    completed=true
    assert.equal((await m.whProgress(r)).call,undefined)
    assert.equal(simulations,1)
    const claim={...r,fromChain:56,tool:'wh_claim_a'}
    assert.equal((await m.whProgress(r,claim)).arrived,hash)
    for(const bad of [[deliveryLog],[received],[deliveryLog,{...received,address:account}]]){
      logs=bad
      assert.equal((await m.whProgress(r,claim)).arrived,undefined)
    }
    await assert.rejects(m.whProgress({...r,recipient:zeroAddress}))
    await assert.rejects(m.whProgress({...r,digest:hash}))
  }finally{globalThis.fetch=old;Object.assign(src,backupS);Object.assign(dst,backupD)}
})

test('WTT rejects a changed peer, wrapper origin, fee, fork, cap or insufficient backing before sending',async()=>{
  const a=m.whChain(1),b=m.whChain(56)
  const src=m.client(1),dst=m.client(56),oldS={...src},oldD={...dst}
  let override={}
  function mock(n,peer){
    return {getChainId:async()=>n.id,readContract:async({address,functionName:f})=>{
      const isToken=address.toLowerCase()===native.to.address.toLowerCase()
      const state={chainId:isToken?a.wid:n.wid,evmChainId:BigInt(n.id),wormhole:n.core,bridgeContracts:m.universal(peer.bridge),
        isFork:false,decimals:18,isWrappedAsset:n.id===56,WETH:a.weth,wrappedAsset:native.to.address,nativeContract:native.asset,
        outstandingBridged:12500000n,balanceOf:amount,messageFee:7n,...override}
      assert.ok(Object.hasOwn(state,f))
      return state[f]
    }}
  }
  try {
    Object.assign(src,mock(a,b));Object.assign(dst,mock(b,a))
    const valid=await m.whQuote(i)
    assert.equal(valid.call.value,amount+7n)
    await m.recheckWh(valid)
    override={messageFee:8n}
    await assert.rejects(m.recheckWh(valid))
    for(const bad of [{bridgeContracts:hash},{isFork:true},{nativeContract:hash},{wrappedAsset:account},{WETH:account},
      {decimals:8},{outstandingBridged:2n**64n-1n},{wormhole:account}]){
      override=bad
      await assert.rejects(m.whQuote(i))
    }
    const reverse=make(m.whPair(56,1,native.to.address,token.from.address))
    override={}
    assert.equal((await m.whQuote(reverse)).call.value,7n)
    for(const bad of [{balanceOf:amount-1n},{outstandingBridged:12499999n}]){
      override=bad
      await assert.rejects(m.whQuote(reverse),/반환 가능 잔액/)
    }
  } finally {Object.assign(src,oldS);Object.assign(dst,oldD)}
})
