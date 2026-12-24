import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
const require=createRequire(import.meta.url)
const {outputFiles}=await build({stdin:{contents:[
  'export * from "./src/lib/assetIdentity"',
  'export * from "./src/lib/assetBalances"',
].join('\n'),resolveDir:process.cwd()},bundle:true,platform:'node',packages:'external',format:'cjs',write:false})
const mod={}
new Function('module','require',outputFiles[0].text)(mod,require)
const {identify,officialMatches,addressKey,readHoldings}=mod.exports
const kaia='evm:8217',eth='evm:1',sol='solana'
const tether='0xd077a400968890eacc75cdc901f0356c943e4fdb'
const stargate='0x9025095263d1e548dc890a7589a4c78038ac40ab'
const avalanche='0xd17795a7783dd1be6c21a5b54b89f5c5806d1ed5'
const mint='6eftxVbSAunVEoxUWdGhPdxg5UdsJ8Wkwy5w5YFuxouw'
const check=(chain,address)=>identify({chain,address,symbol:'USDT'})
test('issuer match is scoped to chain and full contract, including the Kaia namesakes',()=>{
  assert.equal(check(kaia,tether.toUpperCase()).issuer,'Tether')
  assert.equal(check(kaia,tether).kind,'official')
  assert.equal(check(eth,tether).kind,'unknown')
  assert.equal(check(kaia,tether.slice(0,-1)+'c').kind,'unknown')
  assert.equal(check(kaia,stargate).kind,'bridge')
  assert.equal(check(kaia,stargate).issuer,'Stargate')
  assert.equal(check(kaia,avalanche).kind,'bridge')
  assert.equal(check(kaia,avalanche).origin,'Avalanche')
  assert.equal(check(eth,'0xdac17f958d2ee523a2206206994597c13d831ec7').issuer,'Tether')
  assert.equal(check(eth,'0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48').symbol,'USDC')
  assert.equal(check(eth,'0x'+'0'.repeat(40)).kind,'official')
  assert.equal(check(sol,'0x'+'0'.repeat(40)).kind,'unknown')
  assert.equal(check('','native').kind,'unknown')
})
test('no Solana case folding, no cross-chain or Move type aliasing',()=>{
  assert.equal(check(sol,mint).kind,'official')
  assert.equal(check(sol,mint.toLowerCase()).kind,'unknown')
  assert.equal(check('fogo',mint).kind,'unknown')
  assert.equal(addressKey('sui','0x01::a::T'),addressKey('sui','0x1::a::T'))
  assert.notEqual(addressKey('sui','0x01::a::T'),addressKey('sui','0x01::a::t'))
})
test('issuer-only choices do not inherit a bridge route or produce duplicate rows',()=>{
  const items=[{symbol:'USDt',address:avalanche,routes:['wh'],li:{}}]
  const extra=officialMatches(kaia,items)
  assert.deepEqual(extra,[{address:tether,symbol:'USDT'}])
  assert.deepEqual(officialMatches(kaia,[...items,...extra]),[])
})
test('DIMO contracts stay distinct from the WTT receipt, and split OFT directions use the same Hemi deployment',()=>{
  assert.equal(check(eth,'0x5fab9761d60419C9eeEbe3915A8FA1ed7e8d2E1B').kind,'official')
  assert.equal(check(eth,'0xa64d51bc18D516FdDd0C9772F12f4A7028dCD4c3').kind,'bridge')
  assert.equal(check('evm:43111','0x9778bC12904DB935Ca8be4fae26636BF7D6Da456').kind,'bridge')
  assert.equal(check(eth,'0x9778bC12904DB935Ca8be4fae26636BF7D6Da456').kind,'unknown')
})
test('registry uses known sources and unique chain/address pairs',()=>{
  const keys=new Set()
  for(const group of require('../src/lib/issuerRegistry.json')){
    assert.ok(['official','bridge'].includes(group.kind))
    assert.equal(new URL(group.source).protocol,'https:')
    for(const [chain,address,symbol] of group.assets){
      const key=chain+':'+addressKey(chain,address)
      assert.ok(!keys.has(key),key)
      keys.add(key)
      assert.ok(symbol&&group.issuer)
      assert.equal(check(chain,address).kind,group.kind,key)
    }
  }
})
function mock(t,fn){
  const old=globalThis.fetch
  t.after(()=>{globalThis.fetch=old})
  globalThis.fetch=async(url,{body})=>{
    const data=JSON.parse(body)
    const reply=({id,method,params})=>({id,result:fn(method,params)})
    return Response.json(Array.isArray(data)?data.map(reply).reverse():reply(data))
  }
}
test('balances use raw amounts, on-chain decimals and reordered batch responses',async t=>{
  const word=n=>'0x'+BigInt(n).toString(16).padStart(64,'0')
  mock(t,(m,p)=>{
    if(m==='eth_chainId')return '0x2019'
    if(m==='eth_getBalance')return '0x0'
    if(m==='eth_call')return p[0].data==='0x313ce567'?word(6):word(123456789123456789123n)
  })
  const out=await readHoldings(kaia,tether,[tether,'native'],new AbortController().signal)
  assert.equal(out.get('native'),'0')
  assert.equal(out.get(tether),'123456789123456.789123')
})
test('wrong chain, empty return data and disconnected wallets never report a zero',async t=>{
  let calls=0,wrong=true
  mock(t,m=>{if(m==='eth_chainId')return wrong?'0x1':'0x2019';calls++;return '0x'})
  const read=owner=>readHoldings(kaia,owner,[tether],new AbortController().signal)
  assert.equal((await read(tether)).size,0)
  assert.equal((await read('')).size,0)
  assert.equal(calls,0)
  wrong=false
  assert.equal((await read(tether)).size,0)
  assert.ok(calls>0)
})
test('Solana sums multiple token accounts using their actual mint and decimals',async t=>{
  const owner='11111111111111111111111111111111'
  mock(t,(m,p)=>{
    if(m==='getGenesisHash')return '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
    if(m==='getBalance')return {value:1500000000}
    if(m==='getTokenAccountsByOwner')return {value:p[1].programId.startsWith('Tokenk')?
      ['10001','20001'].map(amount=>({account:{data:{parsed:{info:{owner,mint,tokenAmount:{amount,decimals:4}}}}}})):[]}
  })
  const out=await readHoldings(sol,owner,['native',mint],new AbortController().signal)
  assert.equal(out.get('native'),'1.5')
  assert.equal(out.get(mint),'3.0002')
})
