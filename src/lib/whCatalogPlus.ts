import receipts from './wttReceipts.json'
import registry from './whPlusRegistry.json'
import evm from './wormholeTokens.json'
import native from './wormholeChains.json'
export type PlusChain=typeof registry.chains[number]
export type Leg=typeof registry.ntt[number]['src']
export type Kind='WTT'|'NTT'
export type Item={symbol:string;address:string;origin:string;live?:boolean;src?:Leg;dst?:Leg}
const verifiedReceipts:Record<string,{symbol:string;address:string}>=receipts
export function wttReceipt(from:string,to:string,address:string){
  const token=address.startsWith('0x')?address.toLowerCase():address
  return verifiedReceipts[[from,to,token].join(':')]
}
export const networks=registry.chains
export const registryCount=new Set(registry.ntt.map(r=>r.src.symbol)).size
export function net(key:string) {
  const c=networks.find(n=>n.key===key)
  if(!c)throw Error('현재 지원하지 않는 메인넷입니다.')
  return c
}
export const fromList=(kind:Kind)=>networks.filter(n=>kind==='WTT'?!!n.bridge:registry.ntt.some(t=>t.src.key===n.key))
export const toList=(kind:Kind,from:string)=>networks.filter(n=>n.key!==from&&(kind==='WTT'?
  n.bridge&&(n.platform!=='Evm'||net(from).platform!=='Evm'):
  registry.ntt.some(t=>t.src.key===from&&t.dst.key===n.key)))
export function options(kind:Kind,from:string,to:string):Item[]{
  const a=net(from)
  let rows:Item[]=[]
  if(kind==='NTT')rows=registry.ntt.filter(t=>t.src.key===from&&t.dst.key===to)
    .map(r=>({symbol:r.src.symbol,address:r.src.address,origin:'NTT',...r}))
  else if(a.platform==='Evm'){
    const w=native.find(c=>c.id===a.id)
    if(w&&!/^0x0+$/.test(w.weth))rows.push({symbol:a.symbol,address:'native',origin:a.name})
    for(const t of evm){
      const local=t.tokens.find(e=>e[0]===a.id)
      if(local)rows.push({symbol:String(local[2]),address:String(local[1]),origin:t.origin})
    }
  }else rows=registry.wtt.filter(t=>t.key===from)
  if(kind==='WTT')rows.push(...(newWtt.get(from)||[]))
  const priority=['W','USDC','USDT','SOL','WETH','WSOL','WBTC','WBNB','PYTH','DAI']
  const rank=(t:Item)=>t.live?30:t.address==='native'?-10:priority.includes(t.symbol)?priority.indexOf(t.symbol):20
  return rows.sort((x,y)=>rank(x)-rank(y)||x.symbol.localeCompare(y.symbol))
}
export const idOf=(t:Item)=>[t.address,t.src?.manager,t.dst?.manager].filter(Boolean).join('|')
export function customToken(n:PlusChain,id:string):Item|undefined{
  if(!id.startsWith('custom:'))return
  const s=id.slice(7)
  const valid=n.platform==='Evm'?/^0x[0-9a-fA-F]{40}$/.test(s)&&!/^0x0+$/.test(s):
    n.platform==='Solana'?/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)&&!/^1+$/.test(s):
    n.key==='Near'?/^(?=.{2,64}$)[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(s)&&s!=='native':
    n.key==='Algorand'?/^[1-9]\d{0,15}$/.test(s)&&Number.isSafeInteger(Number(s)):
    n.platform==='Cosmwasm'?s.startsWith(n.key==='Sei'?'sei1':'inj1')&&/^[a-z0-9]{38,70}$/.test(s):
    /^0x[a-fA-F0-9]{1,64}::[a-zA-Z_][a-zA-Z0-9_]*::[a-zA-Z_][a-zA-Z0-9_]*$/.test(s)
  return valid?{address:s,symbol:'직접 입력',origin:'주소 확인 필요'}:undefined
}
export function route(kind:Kind,from:string,to:string,id:string){
  if(!toList(kind,from).some(n=>n.key===to))throw Error('출발과 도착 체인을 다시 선택하세요.')
  const row=kind==='WTT'&&id.startsWith('custom:')?customToken(net(from),id):options(kind,from,to).find(t=>idOf(t)===id)
  if(!row)throw Error('등록된 경로에서 해당 토큰 주소를 찾을 수 없습니다.')
  return row
}
const newWtt=new Map<string,Item[]>()
const equal=(n:PlusChain,a:string,b:string)=>n.platform==='Evm'?a.toLowerCase()===b.toLowerCase():a===b
export function addWtt(n:PlusChain,rows:Item[]){
  const known=options('WTT',n.key,''),extra=newWtt.get(n.key)||[],before=extra.length
  for(const r of rows){
    if(!customToken(n,'custom:'+r.address)||r.src||r.dst||known.some(t=>equal(n,t.address,r.address))||extra.some(t=>equal(n,t.address,r.address)))continue
    extra.push({...r,live:true})
  }
  newWtt.set(n.key,extra)
  return extra.length-before
}
export function knownManager(x:Leg){
  const n=net(x.key)
  return registry.ntt.every(({src})=>src.key!==x.key||(!equal(n,src.address,x.address)&&!equal(n,src.manager,x.manager))||
    equal(n,src.address,x.address)&&equal(n,src.manager,x.manager)&&equal(n,src.xc,x.xc)&&src.decimals===x.decimals)
}
export function addNtt(list:{src:Leg;dst:Leg}[]){
  let added=0
  for(const {src,dst} of list){
    if(src.key===dst.key||!knownManager(src)||!knownManager(dst))continue
    if(registry.ntt.some(x=>x.src.key===src.key&&x.dst.key===dst.key&&equal(net(src.key),src.manager,x.src.manager)))continue
    registry.ntt.push({src,dst},{src:dst,dst:src})
    added++
  }
  return added
}
