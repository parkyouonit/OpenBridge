import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
const {outputFiles}=await build({stdin:{contents:"export * from './src/lib/bridgeHistorySync'; export * from './src/lib/browserRecords'",resolveDir:process.cwd()},platform:'node',format:'esm',bundle:true,write:false})
const code=outputFiles[0].text
const api=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
test('Local receipts are visible only for connected senders and no network is used',()=>{
  assert.doesNotMatch(code,/fetch\(|WebSocket|XMLHttpRequest|\/api\//)
  const rows=[{protocol:'ccip',record:{sender:'0xAa'}},{protocol:'layerzero',record:{sender:'0xBb'}},{protocol:'wrap',record:{account:'SolOne'}}]
  assert.deepEqual(api.myRecords(rows,[]),[])
  assert.deepEqual(api.myRecords(rows,['0xaa','solone']),[rows[0]])
  assert.deepEqual(api.myRecords(rows,['0xBB','SolOne']),[rows[1],rows[2]])
})
test('An unresolved CCIP action prevents starting a second one',async(t)=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  const storage=new class {getItem(k){return this[k]??null} setItem(k,v){this[k]=String(v)}}()
  Object.defineProperty(globalThis,'localStorage',{value:storage,configurable:true})
  t.after(()=>{if(old)Object.defineProperty(globalThis,'localStorage',old);else delete globalThis.localStorage})
  const d={id:'a',source:'signing',sender:'wallet',token:'demo',route:{source:{selector:'one'}}}
  await api.reserveRequest(d)
  await assert.rejects(api.reserveRequest({...d,id:'b'}),/진행 중/)
  await assert.rejects(api.reserveRequest({...d,id:'c',source:'success'}))
})
test('Fallback catalog contains only valid asset routes and local logos',()=>{
  const {chains,assets}=JSON.parse(readFileSync('public/chains.json'))
  const keys=new Set(chains.map(c=>c.key))
  assert.ok(keys.has('solana')&&keys.has('ethereum')&&!keys.has('sepolia'))
  assert.ok(assets.length>3000&&assets.every(t=>keys.has(t.chain)))
  const icons=JSON.parse(readFileSync('src/lib/markIndex.json'))
  const names=new Set(readdirSync('public/bridge-marks-v1'))
  for (const f of [...Object.values(icons.chains),...Object.values(icons.tokens)]) assert.ok(names.has(f))
})
test('The Site contains no local server, account history API or secret artifacts',()=>{
  for (const file of readdirSync('dist',{recursive:true,withFileTypes:true})) {
    if (!file.isFile())continue
    assert.match(file.name,/^[\w.-]+\.(?:html|js|css|png|webp|svg|jpg|json)$/)
    const body=readFileSync(join(file.parentPath,file.name),'utf8')
    assert.equal(/\/api\/bridge\/history|127\.0\.0\.1:(?:4175|4187|8788)|-----BEGIN .*PRIVATE KEY-----|bridge-history\.sqlite/i.test(body),false)
  }
})
