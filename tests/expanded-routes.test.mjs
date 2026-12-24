import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {build} from 'esbuild'
import {zeroAddress,parseAbi,encodeAbiParameters,encodeEventTopics,pad,decodeFunctionData} from 'viem'

const req=createRequire(import.meta.url)
const modules=['bridgeFinder','bridgeFees','chzTransfer','verifiedOft','whCatalogPlus','officialAssets','liEngine','issuerEngine','projectEngine']
const out=await build({stdin:{resolveDir:process.cwd(),contents:modules.map(s=>'export * from "./src/lib/'+s+'"').join('\n')},
  format:'cjs',bundle:true,platform:'node',packages:'external',write:false,define:{'import.meta.env':'{}'}})
const mod={}
new Function('module','require',out.outputFiles[0].text)(mod,req)
const m=mod.exports,data={layer:[]},nets=m.chainIndex(data)
const chain=id=>nets.get(typeof id==='number'?'evm:'+id:id)
const coins=(a,b)=>m.findCoins(chain(a),chain(b),data)
const staged=(a,b,s)=>coins(a,b).find(c=>c.symbol===s&&c.journey)
const resolve=c=>m.connectedTransfers(c,nets,data)
const routes=req('../src/lib/extraTransfers.json')
const keys=(a,s)=>m.assetKey(chain(a),s)
test('Every added journey preserves the exact intermediate asset and is unique for that departure',()=>{
  const seen=new Set()
  assert.ok(routes.length>=140)
  for(const steps of routes){
    assert.ok(steps.length>=2&&steps.length<=3)
    const k=[steps[0].from,keys(steps[0].from,steps[0].token),steps.at(-1).to].join('/')
    assert.equal(seen.has(k),false,k)
    seen.add(k)
    for(let i=1;i<steps.length;i++){
      const x=steps[i-1],y=steps[i]
      assert.equal(x.to,y.from)
      assert.equal(keys(x.to,x.receive),keys(y.from,y.token))
    }
  }
})
test('WETH unwrap into Mantle and FXS via Fraxtal use native aliases only at the correct step',()=>{
  const weth=staged(1,5000,'WETH')
  assert.deepEqual(resolve(weth).map(l=>l.launch.type),['conversion','transfer'])
  const coin=staged(1,8453,'FXS'),steps=resolve(coin)
  assert.deepEqual(steps.map(l=>l.end),['FRAX','WFRAX','WFRAX'])
  assert.equal(steps.at(-1).receive.toLowerCase(),'0x0ceac003b0d2479bebec9f4b2ebad0a803759bbf')
  assert.equal(resolve({...coin,journey:coin.journey.map((x,i)=>i===1?{...x,token:steps.at(-1).receive}:x)}),undefined)
  assert.equal(resolve({...coin,address:zeroAddress}),undefined)
  assert.equal(resolve({...weth,journey:weth.journey.map((x,i)=>i?{...x,path:'wrong'}:x)}),undefined)
})
test('DIMO reaches the verified Wormhole mint and will not silently accept a different Solana address',()=>{
  const c=staged(137,'solana','DIMO'),legs=resolve(c),last=legs.at(-1)
  assert.equal(last.launch.kind,'WTT')
  const mint=m.wttReceipt('Ethereum','Solana',last.token).address
  assert.equal(mint,'3vx72dR2UpYSQL2EL2nBv2cyMEnyTs2qmmTwxp6Ffo6v')
  assert.equal(m.wttReceipt('Solana','Ethereum',mint.toLowerCase()),undefined)
  assert.equal(resolve({...c,journey:c.journey.map((x,i)=>i?{...x,receive:mint.toLowerCase()}:x)}),undefined)
})
test('Zero issuance is gated and retired LayerZero lanes do not appear in the finder',async()=>{
  const row=coins(42161,1).find(t=>t.symbol==='TMX').routes.find(t=>t.conditional)
  const route=m.chzRoute(row.launch)
  assert.ok(route.from.station.conditional.includes(route.to.key))
  assert.match(row.note,/한도/)
  await assert.rejects(m.probeConditional({from:'evm:1',to:'evm:88888'}))
  assert.equal(m.unavailableLane(1,8822),true)
  assert.equal(m.unavailableLane(8822,1),false)
  assert.equal(m.unavailableLane(2741,10),true)
  for(const [a,b] of [[1,2741],[1,8822]])if(chain(a)&&chain(b))
    assert.ok(!coins(a,b).some(c=>c.routes.some(t=>t.key.startsWith('oft:'))))
})
test('Fraxtal portal separates gas FRAX from legacy FRAX and TheDAO pins both addresses',async()=>{
  const f=m.assetList(252),gas=f.find(t=>t.mode==='fraxGas')
  assert.equal(gas.one.symbol,'FXS')
  assert.equal(gas.two.address,zeroAddress)
  assert.ok(!f.some(t=>t.one.address===zeroAddress))
  assert.ok(f.some(t=>t.one.symbol==='FRAX'&&t.two.symbol==='LFRAX'))
  const p=m.assetList(10).find(t=>t.one.symbol==='TheDAO')
  assert.equal(p.one.decimals,16)
  const quote={i:{from:p.one,to:p.two},tool:'native_bridge'}
  assert.equal(await m.canonicalDecimals({...quote,tool:'other'},p.one,1),1)
  assert.equal(await m.canonicalDecimals({...quote,i:{from:p.one,to:{...p.two,address:zeroAddress}}},p.one,1),1)
})
test('PYUSDx uses its own portal ABI and fails closed on frozen recipients or insufficient mint capacity',async()=>{
  const routes=coins(1,42161).find(c=>c.symbol==='PYUSDx').routes
  const pair=routes.find(t=>t.name==='PYUSDx · M0 Portal')
  const r=m.chzRoute(pair.launch),amount=2000000n
  const account='0x1111111111111111111111111111111111111111',recipient='0x2222222222222222222222222222222222222222'
  const token=r.from.address,portal=r.from.station.adapter,adapter=r.from.station.portal
  const mock=(a,b,overrides={})=>({readContract:async({functionName})=>{
    const n=m.evmStation(a.station),d=m.evmStation(b.station)
    const v={quote:100n,pyusdx:token,currentChainId:a.evm,sendPaused:false,receivePaused:false,
      paused:false,defaultBridgeAdapter:adapter,supportedBridgeAdapter:true,portal,endpoint:n.endpoint,
      getBridgeChainId:BigInt(d.eid),getPeer:pad(adapter).toLowerCase(),hasRole:true,isFrozen:false,getRemainingAmount:amount,...overrides}
    assert.ok(Object.hasOwn(v,functionName))
    return v[functionName]
  }})
  const request=async overrides=>m.issuerRequest({r,account,recipient,amount,c:mock(r.from,r.to),d:mock(r.to,r.from,overrides)})
  const send=await request({})
  assert.equal(send.to,portal)
  assert.equal(send.value,100n)
  const abi=parseAbi(['function sendToken(uint256,address,uint32,bytes32,bytes32,bytes32) payable returns(bytes32)',
    'event TokenSent(address indexed sourceToken,uint32 destinationChainId,bytes32 destinationToken,address indexed sender,bytes32 indexed recipient,uint256 amount,address bridgeAdapter,bytes32 messageId)'])
  const call=decodeFunctionData({abi,data:send.data})
  assert.deepEqual(call.args,[amount,token,42161,pad(token).toLowerCase(),pad(recipient),pad(account)])
  for(const bad of [{isFrozen:true},{getRemainingAmount:amount-1n},{hasRole:false},{receivePaused:true},{getBridgeChainId:42161n},{pyusdx:zeroAddress}])
    await assert.rejects(request(bad))
  const topics=encodeEventTopics({abi,eventName:'TokenSent',args:{sourceToken:token,sender:account,recipient:pad(recipient)}})
  const bytes=encodeAbiParameters(abi[1].inputs.filter(t=>!t.indexed),[42161,pad(token),amount,adapter,pad(recipient)])
  const logs=[{address:portal,topics,data:bytes}]
  m.checkPySent(logs,42161,account,recipient,amount)
  assert.throws(()=>m.checkPySent(logs,42161,account,account,amount))
  assert.throws(()=>m.checkPySent(logs,8453,account,recipient,amount))
  assert.throws(()=>m.checkPySent(logs,42161,account,recipient,amount+1n))
})
test('Circle USDC appears before same-ticker wrappers without merging contracts',()=>{
  const rows=coins(1,42161).filter(c=>c.symbol==='USDC')
  assert.ok(rows.length>1)
  assert.ok(rows[0].routes.some(p=>p.key==='cctp'))
  assert.equal(new Set(rows.map(t=>t.id)).size,rows.length)
})
test('Exact quote input pins the listed destination. Ambiguous ticker matches cannot replace it',()=>{
  const [[k,address]]=Object.entries(req('../src/lib/quoteTargets.json'))
  const [a,token,b]=k.split(':')
  const li={chainId:Number(a),address:token,symbol:'S',coinKey:'X'},to={...li,chainId:Number(b),address,coinKey:'Y'},bad={...to,coinKey:'X',address:'0x'+'9'.repeat(40)}
  const find=options=>m.liOption(chain(+a),chain(+b),{li,routes:[]},options)
  assert.equal(find([bad]).launch,undefined)
  assert.equal(find([bad,to]).launch.route.receiveToken,address)
  assert.equal(find([bad,to,to]).launch,undefined)
})
