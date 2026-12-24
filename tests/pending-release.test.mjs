import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { build } from 'esbuild'
const { outputFiles } = await build({
  stdin: { contents: "export * from './src/lib/ccipPending';export * from './src/lib/bridgeHistorySync'", resolveDir: process.cwd() },
  platform: 'node', format: 'esm', bundle: true, write: false,
})
const api = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
const hash = '0x' + 'ab'.repeat(32)
const r = {
  id: randomUUID(), sender: 'user', recipient: 'recipient', token: 'asset', time: 1,
  amount: '125', kind: 'eth-send', source: 'signing', arrival: 'waiting', direction: 'network',
  route: {source: {name: 'BNB', family: 'evm', selector: '1'}, dest: {name: 'ETH', family: 'evm', selector: '2'}},
}
test('Only unsubmitted requests can be released, including legacy transfers without a digest', () => {
  for (const kind of ['eth-send','approve','sol-send','aptos-send']) {
    assert.equal(api.canRelease({...r, kind}), true)
    assert.equal(api.canRelease({...r, kind, source: 'unknown', callDigest: hash}), true)
  }
  for (const patch of [{tx:hash},{batchId:hash},{messageId:hash},{source:'submitted'},{source:'failed'},
    {source:'success'},{source:'dismissed'},{arrival:'success'},{arrival:'failed'}])
    assert.equal(api.canRelease({...r,...patch}), false)
})
function setup(t) {
  const storage = new class {
    getItem(k) { return this[k] ?? null }
    setItem(k,v) { this[k]=v }
  }()
  const key=api.historyPrefix+r.id
  const locks = {request:async (name, opts, fn) => { assert.equal(name,'bridge:zeta-ccip:sign'); assert.equal(opts.ifAvailable,true); return fn({}) }}
  for (const [name,value] of Object.entries({localStorage:storage,navigator:{locks}})) {
    const previous=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{configurable:true,value})
    t.after(()=>{if(previous)Object.defineProperty(globalThis,name,previous);else delete globalThis[name]})
  }
  storage.setItem(key, JSON.stringify(r))
  return {storage,key,locks}
}
test('An active signature blocks release before any write',async t=>{
  const {locks,storage,key}=setup(t)
  locks.request=async (_name,_opts,fn)=>fn(null)
  await assert.rejects(api.releasePending(r),/서명 중/)
  assert.deepEqual(JSON.parse(storage.getItem(key)),r)
})
test('Browser-only release keeps other accounts untouched and requires a fresh explicit reservation',async t=>{
  const {storage,key}=setup(t)
  t.mock.method(globalThis,'fetch',()=>assert.fail('Unexpected network request'))
  const next={...r,id:randomUUID()}
  const other={...r,id:randomUUID(),sender:'other'}
  storage.setItem(api.historyPrefix+other.id,JSON.stringify(other))
  await assert.rejects(api.reserveRequest(next),/진행 중/)
  await api.releasePending(r)
  assert.deepEqual(JSON.parse(storage.getItem(key)),{...r,source:'dismissed'})
  assert.equal(api.readSharedHistory().rows.length,2)
  assert.deepEqual(JSON.parse(storage.getItem(api.historyPrefix+other.id)),other)
  await assert.rejects(api.releasePending(r),/상태/)
  await api.reserveRequest(next)
  assert.equal(JSON.parse(storage.getItem(api.historyPrefix+next.id)).source,'signing')
})
test('A transaction that arrived while reviewing the dialog wins',async t=>{
  const {storage,key}=setup(t)
  storage.setItem(key,JSON.stringify({...r,tx:hash,source:'submitted'}))
  await assert.rejects(api.releasePending(r),/상태/)
  assert.equal(JSON.parse(storage.getItem(key)).tx,hash)
})
