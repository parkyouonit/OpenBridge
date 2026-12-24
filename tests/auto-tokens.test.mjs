import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {build} from 'esbuild'

const require=createRequire(import.meta.url)
const out=await build({stdin:{contents:['catalogFeed','officialAssets','officialSync','whCatalogPlus','whPlusSync','whEvmSync','liEngine'].map(n=>'export * from "./src/lib/'+n+'"').join(';'),resolveDir:process.cwd()},
  format:'cjs',platform:'node',bundle:true,write:false,logLevel:'silent',plugins:[{name:'sdk',setup(b){
    b.onResolve({filter:/^[a-z@]/},a=>{if(!a.path.startsWith('@wormhole-foundation/'))return {path:a.path,external:true}})
  }}]})
const mod={}
new Function('require','module','__dirname','__filename',out.outputFiles[0].text)(require,mod,process.cwd(),'wh-test.cjs')
const m=mod.exports
const one='0x'+'13'.repeat(20),two='0x'+'24'.repeat(20),other='0x'+'35'.repeat(20)
const signal=new AbortController().signal

test('SDK imports accept data only, and WTT origins must be valid and unique',()=>{
  const code='const mainnetTokenEntries = [["Ethereum",[["WETH",{symbol:"WETH",address:"'+one+'",decimals:18,}],]],] as const'
  assert.equal(m.parseSdk(code).get('Ethereum')[0][1].address,one)
  assert.throws(()=>m.parseSdk(code.replace('18','(globalThis.injected=true)')))
  assert.equal(globalThis.injected,undefined)
  const valid={originChainId:2,originAddress:'0x'+'00'.repeat(12)+one.slice(2)}
  assert.deepEqual(m.origins({entries:[valid,valid,{...valid,originChainId:-1},{...valid,originAddress:two}]}),[{wid:2,asset:valid.originAddress}])
  assert.throws(()=>m.origins({entries:[{...valid,originAddress:'0x'+'0'.repeat(64)}]}))
})
test('An L2 listing requires an unambiguous asset ID. An update cannot replace a known pair',async()=>{
  const l1={chainId:1,symbol:'SYNC_TEST',address:one,decimals:8,extensions:{opTokenId:'sample'}}
  const l2={...l1,chainId:10,address:two}
  assert.equal(m.candidates(10,[l1,{...l2,extensions:{opTokenId:'other'}}]).length,0)
  assert.equal(m.candidates(10,[l1,l1,l2]).length,0)
  assert.equal(m.candidates(10,[l1,l2,l2]).length,1)
  const pair={id:10,one:l1,two:l2,mode:'op'}
  assert.equal(m.installPairs(10,[pair,pair,{...pair,two:{...l2,address:other}}]),1)
  assert.equal(m.candidates(10,[l1,l2]).length,0)
  const prev=globalThis.fetch
  try{
    globalThis.fetch=async()=>new Response('',{status:503})
    await assert.rejects(m.syncOfficial(10,signal))
    assert.equal(m.assetList(10).find(p=>p.one.address===one).two.address,two)
  }finally{globalThis.fetch=prev}
})
test('Candidate WTT assets stay separate from verified NTT assets and pinned managers',()=>{
  const n=m.net('Ethereum'),r={symbol:'SYNC_TEST',address:one,origin:'Ethereum'}
  assert.equal(m.addWtt(n,[r,r,{...r,address:'native'},{...r,address:'0x0'}]),1)
  assert.equal(m.route('WTT','Ethereum','Solana',one).live,true)
  assert.throws(()=>m.route('NTT','Ethereum','Solana',one))
  const w=m.options('NTT','Ethereum','Solana').find(t=>t.symbol==='W')
  assert.equal(m.addNtt([{src:{...w.src,manager:other},dst:w.dst}]),0)
  assert.equal(m.knownManager({...w.src,xc:one}),false)
  const row={wormholeChainId:n.wid,token:{address:one,symbol:'SYNC_TEST',decimals:8},
    manager:{address:two,version:'1.0.0',transceivers:[{address:other,index:0,type:'wormhole'}]}}
  assert.equal(m.leg(row).address,one)
  row.manager.transceivers.push({address:other,index:1,type:'wormhole'})
  assert.equal(m.leg(row),undefined)
})
test('Discovery rotates after reload and browser hints cannot add arbitrary addresses',()=>{
  const data=new Map(),prev=globalThis.localStorage
  try{
    globalThis.localStorage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)}
    const scan=(all)=>m.batch('test',all,2,x=>x)
    const items=[one,two,other]
    const a=scan(items)
    assert.deepEqual(a.selected,[one,two])
    a.advance()
    assert.deepEqual(scan(items).selected,[other,one])
    scan(items).advance([one])
    assert.deepEqual(scan(items).selected,[one,two])
    assert.deepEqual(scan([one]).selected,[one])
  }finally{if(prev)globalThis.localStorage=prev;else delete globalThis.localStorage}
})
test('LI.FI refresh bypasses stale state. Missing NTT records are distinct from feed outages',async()=>{
  const prev=globalThis.fetch
  let calls=0
  try{
    const n={id:1,name:'Ethereum',symbol:'ETH',decimals:18}
    globalThis.fetch=async (url,init)=>{
      assert.equal(init.credentials,'omit')
      assert.equal(init.cache,'no-store')
      return Response.json({tokens:{1:[{chainId:1,address:++calls>1?two:one,symbol:'SYNC_TEST',decimals:8}]}})
    }
    assert.equal((await m.tokensFor(n,true))[1].address,one)
    assert.equal((await m.tokensFor(n))[1].address,one)
    assert.equal((await m.tokensFor(n,true))[1].address,two)
    assert.equal(calls,2)
    globalThis.fetch=async()=>new Response('',{status:404})
    await assert.rejects(m.json('https://example.org',signal),m.MissingFeedEntry)
    globalThis.fetch=async()=>new Response('',{status:503})
    await assert.rejects(m.json('https://example.org',signal),e=>!(e instanceof m.MissingFeedEntry))
  }finally{globalThis.fetch=prev}
})

test('Visible scope refreshes every 15 minutes and pauses while signing. Late results cannot change a different route',async()=>{
  const compiled=await build({entryPoints:['src/components/CatalogSync.tsx'],platform:'node',bundle:true,format:'cjs',
    jsx:'automatic',write:false,loader:{'.css':'empty'},external:['react','react/jsx-runtime'],logLevel:'silent'})
  let now=1000,tick,reads=0,commits=0,finish,clean=[]
  const doc=new EventTarget(),win=new EventTarget(),clock=class extends Date {static now(){return now}}
  const mockReact={useState:v=>[v,()=>{}],useRef:current=>({current}),useLayoutEffect:f=>f(),useEffect:f=>{const c=f();if(c)clean.push(c)}}
  const mod={}
  new Function('require','module','document','window','setInterval','clearInterval','Date',compiled.outputFiles[0].text)(
    name=>name==='react'?mockReact:require(name),mod,doc,win,f=>{tick=f},()=>{},clock)
  const turn=()=>new Promise(resolve=>setImmediate(resolve))
  const opts={scope:'a',paused:false,read:async()=>{reads++;return ()=>{commits++}}}
  mod.exports.useCatalogSync(opts)
  await turn()
  assert.equal(reads,1)
  now+=899999;tick();await turn()
  assert.equal(reads,1)
  doc.hidden=true;now++;tick();await turn()
  assert.equal(reads,1)
  doc.hidden=false;opts.paused=true;win.dispatchEvent(new Event('focus'));await turn()
  assert.equal(reads,1)
  opts.paused=false;tick();await turn()
  assert.equal(commits,2)
  let sendPartial,partial=0
  opts.read=(_,__,publish)=>new Promise(resolve=>{sendPartial=()=>publish(()=>{partial++});finish=()=>resolve(()=>{commits++})})
  now+=900000;tick();sendPartial();assert.equal(partial,1)
  opts.paused=true;sendPartial();finish();await turn()
  assert.equal(partial,1)
  assert.equal(commits,2)
  opts.paused=false;tick();await turn()
  assert.equal(partial,2)
  assert.equal(commits,3)
  now+=900000;tick();clean.forEach(f=>f());sendPartial();finish();await turn()
  assert.equal(partial,2)
  assert.equal(commits,3)
})
