import records from './issuerRegistry.json'
import wtt from './wormholeTokens.json'
import wttNets from './wormholeChains.json'
import plus from './whPlusRegistry.json'
import { conversions, stEth } from './wrapCatalog'

export type Issuance = 'official' | 'bridge' | 'unknown'
export type Identity = {
  kind: Issuance; issuer: string; symbol?: string; source?: string; origin?: string
}
export type AssetRef = { chain: string; address: string }
export const labels = { official:'공식 발행', bridge:'브릿지 발행', unknown:'미검증' }
export const rank = { official:0, bridge:1, unknown:2 }
export const evmId = (id:number|string) => 'evm:' + id
export function chainKey(n?:{key:string;chainId:number;family?:string}) {
  if(!n)return ''
  return !n.family||n.family==='evm'?evmId(n.chainId):['solana','aptos','sui'].includes(n.key)?n.key:'lz:'+n.key
}
export function plusKey(n:{platform:string;key:string;id:number}) {
  return n.platform==='Evm'?evmId(n.id):n.key.toLowerCase()
}
export function addressKey(chain:string, address:string) {
  if(chain.startsWith('evm:'))return /^0x0{40}$/i.test(address)?'native':address.toLowerCase()
  // Move module and struct names, Solana mints and other opaque IDs are case sensitive.
  if(chain==='aptos'||chain==='sui')return address.replace(/^0x([a-fA-F0-9]{1,64})(?=::|$)/,
    (_,a:string)=>'0x'+a.toLowerCase().padStart(64,'0'))
  return address
}
export const ticker=(s:string)=>s.toUpperCase().replaceAll('₮','T').replace(/\.E$/,'')
const index=new Map<string,Map<string,Identity>>()
export function knownAssets(chain:string):ReadonlyMap<string,Identity>|undefined {return index.get(chain)}
const unknown:Identity={kind:'unknown',issuer:'발행처 미확인'}
const native:Identity={kind:'official',issuer:'네이티브'}
function store(chain:string,address:string,value:Identity) {
  if(!index.has(chain))index.set(chain,new Map())
  index.get(chain)!.set(addressKey(chain,address),value)
}
for(const r of records)for(const [chain,address,symbol] of r.assets)
  store(chain,address,{kind:r.kind as Issuance,issuer:r.issuer,symbol,source:r.source,origin:r.origin})
for(const p of conversions){
  const id='chain' in p?evmId(p.chain.id):'solana'
  store(id,p.address,{kind:'official',issuer:p.wrapped==='wstETH'?'Lido':p.name+' 래핑',symbol:p.wrapped,
    source:p.explorer+'/address/'+p.address})
}
store('evm:1',stEth,{kind:'official',symbol:'stETH',issuer:'Lido',source:'https://docs.lido.fi/deployed-contracts/'})
const wttSource='https://wormhole.com/docs/products/token-transfers/wrapped-token-transfers/overview/'
const networkNames=new Map(wttNets.map(n=>[n.wid,n.name]))
const networkIds=new Map(wttNets.map(n=>[n.id,n.wid]))
export function recordWrapper(chain:string,address:string,symbol:string,origin:string){
  // A WTT receipt is a bridge mint even when the underlying token is unverified.
  if(addressKey(chain,address)!=='native')
    store(chain,address,{kind:'bridge',issuer:'Wormhole',symbol,origin,source:wttSource})
}
for(const row of wtt)for(const [id,address,symbol] of row.tokens){
  const wid=networkIds.get(Number(id))
  if(wid&&wid!==row.wid)recordWrapper(evmId(id),String(address),String(symbol),networkNames.get(row.wid)||row.origin)
}
for(const row of plus.wtt){
  if(row.key.toLowerCase()===row.origin.toLowerCase())continue
  const n=plus.chains.find(c=>c.key===row.key)
  if(n)recordWrapper(plusKey(n),row.address,row.symbol,row.origin)
}
export function identify({chain,address}:AssetRef):Identity {
  if(!chain||!address)return unknown
  const id=addressKey(chain,address)
  if(address==='native'||(id==='native'&&/^0x0{40}$/i.test(address)))return native
  return index.get(chain)?.get(id)??unknown
}
export function officialMatches(chain:string,items:{symbol:string;address:string}[]){
  const seen=new Set(items.map(t=>addressKey(chain,t.address)))
  const symbols=new Set(items.map(t=>ticker(t.symbol)))
  const additional:{address:string;symbol:string}[]=[]
  for(const [address,{symbol,kind}] of index.get(chain)??[]){
    if(kind==='official'&&symbol&&symbols.has(ticker(symbol))&&!seen.has(address))additional.push({address,symbol})
  }
  return additional
}
export const describe=(i:Identity)=>i.origin&&i.origin!==i.issuer?i.issuer+' · '+i.origin:i.issuer
