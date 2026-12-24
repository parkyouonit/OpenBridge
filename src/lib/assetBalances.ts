import { formatUnits } from 'viem'
import { knownNetwork } from './liCatalog'
import { oftNetworks } from './verifiedOft'
import plus from './whPlusRegistry.json'
import { evmNetwork } from './ccipSupport'
import { addressKey } from './assetIdentity'

type Call = { method:string; params:unknown[] }
type Reply = { id:number; result?:unknown; error?:unknown }
const extra=new Map(plus.chains.filter(n=>n.platform==='Evm').map(n=>[n.id,n]))
const oft = new Map(oftNetworks.map(n=>[n.id,n]))
function network(id:number) {
  const a=knownNetwork(id), b=oft.get(id), c=evmNetwork({chainId:id}), d=extra.get(id)
  const urls=[...new Set([...(a?.rpc??[]),...(b?.rpc??[]),...(c?.rpc??[]),...(d?.rpc??[])])]
  return {decimals:a?.decimals??b?.gasDecimals??c?.decimals??d?.decimals,urls:urls.filter(s=>s.startsWith('https://'))}
}
// Read only. No wallet request, network switch or endpoint supplied by token metadata.
async function rpc(url:string,calls:Call[],signal:AbortSignal) {
  const data=calls.map((c,id)=>({jsonrpc:'2.0',id,...c}))
  const control=new AbortController(), abort=()=>control.abort()
  if(signal.aborted)throw Error('cancelled')
  signal.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(abort,6500)
  try{
    const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',
      body:JSON.stringify(data.length===1?data[0]:data),signal:control.signal})
    if(!res.ok)throw Error('RPC')
    const results=await res.json()
    const rows:Reply[]=Array.isArray(results)?results:[results]
    if(!rows.some(r=>r&&r.result!==undefined))throw Error('RPC')
    const replies=new Map(rows.filter(r=>r&&!r.error).map(r=>[r.id,r.result]))
    return data.map(c=>replies.get(c.id))
  }finally{
    clearTimeout(timer)
    signal.removeEventListener('abort',abort)
  }
}
export type Amounts=Map<string,string>
function uint(v:unknown,word=false){
  if(typeof v!=='string'||!(word?/^0x[0-9a-f]{64}$/i:/^0x[0-9a-f]{1,64}$/i).test(v))return
  return BigInt(v)
}
async function evm(chain:string,owner:string,tokens:string[],signal:AbortSignal) {
  const id=Number(chain.slice(4)),{urls,decimals}=network(id)
  const output:Amounts=new Map()
  if(!/^0x[0-9a-f]{40}$/i.test(owner))return output
  const addresses=[...new Set(tokens.map(t=>addressKey(chain,t)))].filter(t=>t==='native'||/^0x[0-9a-f]{40}$/.test(t))
  const balanceData='0x70a08231'+owner.slice(2).padStart(64,'0')
  const contract=(to:string,data:string)=>({method:'eth_call',params:[{to,data},'latest']})
  for(const url of urls.slice(0,3)){
    if(signal.aborted)break
    try{
      const [chainId]=await rpc(url,[{method:'eth_chainId',params:[]}],signal)
      if(uint(chainId)!==BigInt(id))continue
      const queue=addresses.filter(t=>!output.has(t))
      const worker=async()=>{
        while(queue.length&&!signal.aborted){
          const batch=queue.splice(0,5), calls:Call[]=[]
          for(const t of batch) {
            if(t==='native')calls.push({method:'eth_getBalance',params:[owner,'latest']})
            else calls.push(contract(t,balanceData),contract(t,'0x313ce567'))
          }
          let answers:unknown[]
          try{answers=await rpc(url,calls,signal)}
          catch{
            if(batch.length>1)break
            answers=await Promise.all(calls.map(async c=>(await rpc(url,[c],signal))[0]))
          }
          let i=0
          for(const t of batch){
            const raw=uint(answers[i++],t!=='native')
            const d=t==='native'?decimals:Number(uint(answers[i++],true))
            if(raw!==undefined&&Number.isInteger(d)&&d>=0&&d<=255)output.set(t,formatUnits(raw,d))
          }
        }
      }
      await Promise.allSettled([worker(),worker()])
      if(output.size===addresses.length)break
    }catch{ /* An unavailable node must not turn a read failure into zero. */ }
  }
  const result:Amounts=new Map()
  for(const t of tokens){
    const amount=output.get(addressKey(chain,t))
    if(amount!==undefined)result.set(t,amount)
  }
  return result
}
const solanaRpc=['https://solana-rpc.publicnode.com','https://api.mainnet-beta.solana.com']
const programs=['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']
type Holding={account:{data:{parsed:{info:{mint:string;owner:string;tokenAmount:{amount:string;decimals:number}}}}}}
async function solana(owner:string,tokens:string[],signal:AbortSignal){
  const result:Amounts=new Map()
  if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner))return result
  for(const url of solanaRpc){
    if(signal.aborted)break
    try{
      const get=async(method:string,params:unknown[])=>(await rpc(url,[{method,params}],signal))[0]
      if(await get('getGenesisHash',[])!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')continue
      if(tokens.includes('native')){
        const n=await get('getBalance',[owner,{commitment:'confirmed'}]) as {value:number}
        if(Number.isSafeInteger(n.value)&&n.value>=0)result.set('native',formatUnits(BigInt(n.value),9))
      }
      if(tokens.every(t=>t==='native'))break
      const groups=await Promise.all(programs.map(programId=>get('getTokenAccountsByOwner',
        [owner,{programId},{encoding:'jsonParsed',commitment:'confirmed'}]) as Promise<{value:Holding[]}>))
      const totals=new Map<string,{amount:bigint;decimals:number}>()
      for(const group of groups)for(const row of group.value){
        const info=row.account.data.parsed.info
        if(info.owner!==owner)throw Error('owner')
        const {amount,decimals}=info.tokenAmount
        if(!/^\d+$/.test(amount)||!Number.isInteger(decimals)||decimals<0||decimals>255)throw Error('token amount')
        const prior=totals.get(info.mint)
        if(prior&&prior.decimals!==decimals)throw Error('decimals')
        totals.set(info.mint,{amount:(prior?.amount??0n)+BigInt(amount),decimals})
      }
      for(const token of tokens)if(token!=='native'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(token)){
        const found=totals.get(token)
        result.set(token,found?formatUnits(found.amount,found.decimals):'0')
      }
      break
    }catch{ /* Try the other mainnet endpoint. */ }
  }
  return result
}
export async function readHoldings(chain:string,owner:string,tokens:string[],signal:AbortSignal):Promise<Amounts>{
  if(!owner||!tokens.length)return new Map()
  if(chain==='solana')return solana(owner,tokens,signal)
  if(/^evm:[1-9]\d*$/.test(chain))return evm(chain,owner,tokens,signal)
  return new Map()
}
