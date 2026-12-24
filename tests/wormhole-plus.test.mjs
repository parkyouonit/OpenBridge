import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {encodeFunctionData,erc20Abi} from 'viem'
import {build} from 'esbuild'

const require=createRequire(import.meta.url)
const out=await build({stdin:{contents:['whCatalogPlus','whFlow','whRuntime','whStages','whMobile'].map(n=>'export * from "./src/lib/'+n+'"').join(';'),resolveDir:process.cwd()},
  format:'cjs',platform:'node',bundle:true,write:false,logLevel:'silent',plugins:[{name:'sdk',setup(b){
    b.onResolve({filter:/^[a-z@]/},a=>{if(!a.path.startsWith('@wormhole-foundation/'))return {path:a.path,external:true}})
  }}]})
const mod={}
new Function('require','module','__dirname','__filename',out.outputFiles[0].text)(require,mod,process.cwd(),'wh-test.cjs')
const {net,options,fromList,toList,route,idOf,scale,tokenDecimals,verifyEvm,checkDestination,stages,claimJob,runtime,checkMobilePayer,forWallet}=mod.exports
const eth=net('Ethereum'),sol=net('Solana')
const w=options('NTT',eth.key,sol.key).find(t=>t.symbol==='W')
test('All configured WTT networks have a selectable source, a mainnet Core and a reverse route',()=>{
  assert.equal(fromList('WTT').length,27)
  for(const n of fromList('WTT')){
    assert(n.bridge&&n.core&&n.rpc[0].startsWith('https://'))
    const peers=toList('WTT',n.key)
    assert(peers.length&&options('WTT',n.key,peers[0].key).length)
    for(const p of peers)assert(toList('WTT',p.key).some(t=>t.key===n.key))
  }
})
test('NTT paths are paired by manager, not symbol. Unknown contracts never become NTT',()=>{
  let count=0
  for(const n of fromList('NTT'))for(const dest of toList('NTT',n.key)){
    const list=options('NTT',n.key,dest.key)
    assert.equal(new Set(list.map(idOf)).size,list.length)
    for(const row of list){
      assert(row.src.xc&&row.dst.xc)
      assert(options('NTT',dest.key,n.key).some(t=>t.src.manager===row.dst.manager&&t.dst.manager===row.src.manager))
      count++
    }
  }
  assert(count>=658)
  assert(w.src.address.startsWith('0xB0fFa')&&w.dst.address.startsWith('85VB'))
  assert.throws(()=>route('NTT',eth.key,sol.key,'custom:'+w.src.address))
  assert.throws(()=>route('NTT',eth.key,sol.key,idOf(w)+'x'))
})
test('WTT custom address is typed for the selected network, with no arbitrary URL',()=>{
  assert.equal(route('WTT',sol.key,eth.key,'custom:'+w.dst.address).address,w.dst.address)
  for(const v of ['custom:https://test.invalid','custom:'+w.src.address,'','custom:native'])
    assert.throws(()=>route('WTT',sol.key,eth.key,v))
  assert.throws(()=>route('WTT',eth.key,eth.key,'custom:'+w.src.address))
})
test('Bridge precision enforces eight significant fractional digits, never rounds or overflows',()=>{
  assert.equal(scale(10n**18n,18,6),10n**6n)
  assert.equal(scale(125n,6,18),125000000000000n)
  for(const v of [0n,-1n,1n,2n**64n*10n**10n])assert.throws(()=>scale(v,18,8))
})
test('Wrong recipients, wrong chains, invalid hashes and already executed messages fail before signing',async()=>{
  assert.throws(()=>checkDestination('A','B','Base','Base'))
  assert.throws(()=>checkDestination('A','A','Base','Solana'))
  await assert.rejects(claimJob('NTT',eth.key,sol.key,'xyz','owner'))
  await assert.rejects(stages({draft:{from:eth.key,to:sol.key},complete:true}).next(),/이미 수령/)
})
test('WalletConnect preserves only explicitly reviewed program signers and keeps the payer unsigned',()=>{
  const bytes=new Uint8Array([10,30])
  const tx={message:{header:{numRequiredSignatures:2},staticAccountKeys:[{toBase58:()=>w.dst.address}]},signatures:[new Uint8Array(64),new Uint8Array(64).fill(1)]}
  assert.throws(()=>checkMobilePayer(bytes,tx,w.dst.address))
  checkMobilePayer(forWallet(bytes),tx,w.dst.address)
  assert.throws(()=>checkMobilePayer(bytes.slice(),tx,w.dst.address))
  assert.throws(()=>checkMobilePayer(bytes,tx,'other'))
  tx.signatures[0][0]=1
  assert.throws(()=>checkMobilePayer(bytes,tx,w.dst.address))
})
test('EVM approval is exact and a claim cannot transfer native value or target a different contract',()=>{
  const owner='0x'+'12'.repeat(20)
  const job={draft:{kind:'WTT'},token:w.address,raw:33n,manager:w.src.manager,dstManager:eth.bridge,fee:0n}
  const approval=raw=>({chainId:eth.id,from:owner,to:job.token,data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[job.manager,raw]})})
  assert(verifyEvm(job,eth,approval(33n),owner).approval)
  assert.throws(()=>verifyEvm(job,eth,approval(34n),owner))
  assert.throws(()=>verifyEvm(job,eth,{...approval(33n),chainId:56},owner))
  const received={...job,hash:'hash'}
  assert.throws(()=>verifyEvm(received,eth,{...approval(33n),to:eth.bridge,value:1n},owner))
  assert.throws(()=>verifyEvm(received,eth,approval(33n),owner))
})
test('SDK platform and Core addresses match pinned mainnet deployments without wallet access',async()=>{
  for(const n of fromList('WTT').filter(n=>n.platform!=='Evm')){
    const {src,dst}=await runtime(n,eth)
    assert.equal(src.config.contracts.coreBridge,n.core)
    assert.equal(dst.config.contracts.coreBridge,eth.core)
  }
  await assert.rejects(runtime({...sol,core:'changed'},eth))
})
test('Manual, locked workflow stores a submission before waiting for its receipt',()=>{
  const ui=readFileSync('src/components/WormholePage.tsx','utf8')
  assert.match(ui,/if\(readPending\(\)\)throw/)
  assert.match(ui,/if\(sending\)\{save\(row\)[\s\S]*await v.part.wait\(id\)\s+markPending\(''\)/)
  assert.match(ui,/connectionTest\(\)\|\|!APP_CONFIG.enableMainnetBridge/)
})

test('Native INJ uses 18 decimals even if the Cosmos platform fallback is 6',async()=>{
  const ctx={getDecimals:async()=>6}
  assert.equal(await tokenDecimals(ctx,net('Injective'),'native'),18)
  assert.equal(await tokenDecimals(ctx,net('Sei'),'native'),6)
  assert.equal(await tokenDecimals(ctx,net('Injective'),'cw20'),6)
})
