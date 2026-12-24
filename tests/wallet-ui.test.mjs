import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), contents: [
    "export * from './src/lib/ccipMobile'",
    "export * from './src/lib/siteWallet'",
    "export * from './src/lib/walletChoice'",
    "export * from './src/lib/walletLogos'",
    "export * from './src/lib/zetaWallets'",
  ].join('\n') },
  bundle: true, platform: 'node', format: 'cjs', external: ['viem', '@solana/web3.js'], write: false,
  define: {
    'import.meta.env.VITE_WALLETCONNECT_PROJECT_ID': JSON.stringify('a'.repeat(32)),
    'import.meta.env.VITE_WALLETCONNECT_ORIGIN': JSON.stringify('https://example.invalid'),
  },
  plugins: [{ name: 'mock-wallet', setup(b) {
    b.onResolve({filter:/^(?:@walletconnect\/sign-client|@wallet-standard\/app)$/},
      args=>({namespace:'stub',path:args.path}))
    b.onLoad({filter:/.*/, namespace:'stub'}, args=>({contents:
      args.path.endsWith('/app') ? 'export const getWallets = () => registry' :
      'export default { init: async opts => { relay.options = opts; return relay } }'}))
  }}],
})
const evm = '0x' + '1'.repeat(40)
const sol = '1'.repeat(32)
function browser(origin='https://example.invalid') {
  const launches=[], requests=[], sessions=new Map(), registered=new Set()
  const registry={register(w){registered.add(w);return ()=>registered.delete(w)},get:()=>[...registered]}
  const location={origin,assign(url){ launches.push(url) }}
  const window=Object.assign(new EventTarget(),{location,isSecureContext:true})
  const navigator={userAgent:'Android Chrome/132.0 SamsungBrowser/28.0', userActivation:{isActive:true}}
  const document={hidden:false}
  const localStorage=new class {
    getItem(k){return this[k]??null} setItem(k,v){this[k]=String(v)} removeItem(k){delete this[k]}
  }()
  const relay={
    core:{relayer:{connected:true}},on(){},off(){},
    session:{get:t=>sessions.get(t),getAll:()=>[...sessions.values()]},
    async disconnect({topic}){sessions.delete(topic)},
    async request(){assert.fail('A connection must never request a signature')},
    async connect({requiredNamespaces:ns}) {
      const e=!!ns.eip155, name=e?'Rabby':'Jupiter', network=e?'eip155':'solana'
      const {chains:[chain],methods}=ns[network]
      const topic='session-'+requests.length, pair=(e?'a':'b').repeat(64)
      requests.push(name)
      const session={topic, pairingTopic:pair, expiry: Date.now()/1000+300,
        peer:{metadata:{name,url:e?'https://rabby.io':'https://jup.ag'}},
        namespaces:{[network]:{methods,accounts:[chain+':'+(e?evm:sol)]}}}
      return {uri:'wc:'+pair+'@2?relay-protocol=irn', approval:async()=>{
        if (relay.delay) await relay.delay
        sessions.set(topic,session)
        return session
      }}
    }
  }
  const mod={exports:{}}
  runInNewContext(outputFiles[0].text,{module:mod,require:createRequire(import.meta.url),console,URL,Event,
    window,navigator,document,localStorage,location,registry,relay,setTimeout,clearTimeout,Uint8Array})
  return {api:mod.exports,window,navigator,document,localStorage,launches,requests,relay}
}
test('Wallet logos use local assets or inline image data only',()=>{
  const {api}=browser()
  for(const name of ['Rabby','Jupiter Wallet','MetaMask','OKX Wallet','Phantom','Keplr','Nightly','Kaia Wallet','Binance Wallet','WalletConnect']){
    const url=api.walletLogo(name)
    assert.match(url,/^\/wallet-logos\/\w+\.(png|jpg)$/)
    assert.ok(readFileSync('public'+url).length>100)
  }
  assert.equal(api.walletLogo('Binance Web3 Wallet'),api.walletLogo('Binance Wallet'))
  assert.equal(api.walletLogo('Kaikas'),api.walletLogo('Kaia Wallet'))
  for(const bad of ['javascript:bad()', 'https://example.invalid/logo', 'data:text/html,hi','data:image/png;base64,'+'A'.repeat(262144)]) assert.equal(api.walletImage(bad),undefined)
  const svg='data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E'
  assert.equal(api.walletImage(svg),svg)
  assert.equal(api.walletLetters('Another Wallet'),'AW')
})
test('A legacy MetaMask proxy is superseded by the EIP-6963 wallet with its icon',()=>{
  const {window,api}=browser()
  const p={request(){},isMetaMask:true}
  window.ethereum={...p}
  let rows
  const stop=api.watchInjected(list=>{rows=list})
  const info={name:'MetaMask',rdns:'io.metamask',icon:'data:image/png;base64,AAAA',uuid:'12345678-1234-4123-8123-123456789abc'}
  const emit=(provider,info)=>window.dispatchEvent(Object.assign(new Event('eip6963:announceProvider'),{detail:{provider,info}}))
  emit(p,info)
  emit(p,info)
  emit({...p},info)
  assert.equal(rows.length,1)
  assert.equal(rows[0].provider,p)
  assert.equal(rows[0].icon,info.icon)
  emit({...p},{name:'Keplr',rdns:'app.keplr',icon:'https://example.invalid/logo'})
  assert.equal(rows.length,2)
  assert.equal(rows[1].icon,undefined)
  stop()
})
test('A copy on another host cannot initialise the relay or launch a wallet',async()=>{
  const {api,launches,requests,relay}=browser('https://example.invalid.other.org')
  assert.equal(api.siteRelayId,'')
  await assert.rejects(api.mobileRabby(1),/지갑 앱/)
  await assert.rejects(api.mobileSolana('Jupiter'),/지갑 앱/)
  assert.equal(relay.options,undefined)
  assert.deepEqual(launches,[])
  assert.deepEqual(requests,[])
})
test('Samsung opens each named app once, keeps both sessions and disconnects independently',async()=>{
  const {api,launches,requests,relay,window}=browser()
  assert.equal(await api.mobileRabby(1,false),undefined)
  assert.equal(await api.mobileSolana('Jupiter',false),undefined)
  const p=await api.mobileRabby(1)
  const w=await api.mobileSolana('Jupiter')
  assert.match(api.siteRelayId,/^[a-f0-9]{32}$/)
  assert.equal(relay.options.projectId,api.siteRelayId)
  assert.equal(relay.options.metadata.url,window.location.origin)
  assert.equal(relay.options.metadata.name,'OpenBridge')
  assert.equal((await p.request({method:'eth_accounts'}))[0],evm)
  assert.equal(api.jupiterAccount(w).address,sol)
  assert.ok(api.registeredSolana(w))
  assert.equal(launches.length,2)
  assert.match(launches[0],/^intent:\/\/walletconnect\?uri=wc%3A.*#Intent;scheme=rabby;package=com\.debank\.rabbymobile;end$/)
  assert.match(launches[1],/^intent:\/\/wc\?uri=wc%3A.*#Intent;scheme=jupiter;package=ag\.jup\.jupiter\.android;end$/)
  assert.ok(await api.restoreMobileRabby())
  assert.equal(await api.mobileSolana('Jupiter',false),w)
  await api.wakeRelay()
  await api.disconnectMobile('Rabby')
  assert.equal(await api.restoreMobileRabby(),undefined)
  assert.equal(api.jupiterAccount(w).address,sol)
  await api.disconnectMobile('Jupiter')
  assert.equal(api.registeredSolana(w),false)
  assert.deepEqual(requests,['Rabby','Jupiter'])
  assert.equal(launches.length,2)
})
test('Blocked launch keeps the same pair link, cancellation drops the pending request',async()=>{
  const {api,window,relay,localStorage,requests}=browser()
  window.location.assign=()=>{throw Error('blocked')}
  let release
  relay.delay=new Promise(done=>{release=done})
  const waiting=api.mobileRabby(1)
  await new Promise(resolve=>setImmediate(resolve))
  assert.match(api.mobilePrompt().scheme,/^rabby:\/\/walletconnect\?uri=wc%3A/)
  api.cancelMobilePair()
  await assert.rejects(waiting,/취소/)
  release()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(api.mobilePrompt(),undefined)
  assert.equal(Object.keys(localStorage).length,0)
  assert.deepEqual(requests,['Rabby'])
})
test('No automatic jump on expired gesture, hidden page, non-Samsung browser or chain change',async()=>{
  const {api,navigator,document,launches}=browser()
  navigator.userActivation.isActive=false
  await api.mobileRabby(1)
  navigator.userActivation.isActive=true
  await api.mobileRabby(56,true,evm)
  document.hidden=true
  await api.mobileSolana('Jupiter')
  document.hidden=false
  navigator.userAgent='Android Chrome/132.0'
  await api.mobileRabby(8453)
  assert.equal(launches.length,0)
})
