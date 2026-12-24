import { useEffect, useState, useSyncExternalStore } from 'react'
import { describe, identify, labels, type AssetRef, type Identity } from '../lib/assetIdentity'
import { readHoldings, type Amounts } from '../lib/assetBalances'
import { useBridgeWallet } from './BridgeWallet'
import type { Shortcut } from '../lib/recentRoutes'
import { oftNetworks } from '../lib/verifiedOft'
import './AssetStatus.css'

export function recentIdentity(r:Shortcut) {
  const id=r.protocol==='layerzero'?oftNetworks.find(n=>n.key===r.from)?.id:Number(r.from)
  const chain=r.protocol==='ccip'?r.sourceChainKey:id?'evm:'+id:''
  return identify({chain:chain||'',address:r.token||''})
}

// Explicit opt-in applies to all pickers on this page, never to the next visit.
let visible=false
const listeners=new Set<()=>void>()
function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}}
const current=()=>visible
export const useUnverified=()=>useSyncExternalStore(subscribe,current,()=>false)
export function Visibility({count,disabled}:{count?:number;disabled?:boolean}) {
  const checked=useUnverified()
  return <button type="button" className="asset-toggle" role="switch" aria-checked={checked}
    disabled={disabled} onClick={()=>{visible=!visible;listeners.forEach(fn=>fn())}}>
    미검증 포함{count!==undefined?' ('+count.toLocaleString('ko-KR')+')':''}<i aria-hidden="true"/></button>
}
export function Badge({info}:{info:Identity}) {
  return <span className={'issue-badge '+info.kind} title={describe(info)}>{labels[info.kind]}</span>
}
export function Provenance({asset,prefix}:{asset?:AssetRef;prefix?:string}){
  const info=asset&&identify(asset)
  return <span className="asset-info">
    {prefix&&<span>{prefix}</span>}
    {!asset?.address||!info?<span>토큰 주소 미확정</span>:<>
      <Badge info={info}/>
      {info.source?<a href={info.source} rel="noopener noreferrer" target="_blank"
        aria-label={describe(info)+' 발행 근거 보기'}>{describe(info)} ↗</a>:<span>{info.issuer}</span>}
    </>}
  </span>
}

export function useHoldings(assets:AssetRef[]) {
  const {evm,jupiter}=useBridgeWallet()
  const owner=(chain:string)=>chain==='solana'?jupiter:chain.startsWith('evm:')?evm?.address:undefined
  const groups=new Map<string,Set<string>>()
  for(const {chain,address} of assets){
    if(!owner(chain))continue
    if(!groups.has(chain))groups.set(chain,new Set())
    groups.get(chain)!.add(address)
  }
  const key=JSON.stringify([...groups].map(([chain,ids])=>[chain,owner(chain),[...ids]]))
  const [data,setData]=useState<{key:string;values:Map<string,Amounts>}>()
  const [nonce,refresh]=useState(0)
  useEffect(()=>{
    if(key==='[]'){setData(undefined);return}
    const controller=new AbortController()
    let next:ReturnType<typeof setTimeout>
    const run=async()=>{
      if(!document.hidden){
        // Batch contracts per network and bound concurrency when a symbol spans many networks.
        const queue:[string,string,string[]][]=JSON.parse(key)
        const worker=async()=>{
          while(queue.length&&!controller.signal.aborted){
            const [chain,account,tokens]=queue.shift()!
            const amounts=await readHoldings(chain,account,tokens,controller.signal).catch(()=>new Map<string,string>())
            if(!controller.signal.aborted)setData(previous=>({
              key,values:new Map(previous?.key===key?previous.values:[]).set(chain,amounts),
            }))
          }
        }
        await Promise.all(Array.from({length:Math.min(3,queue.length)},worker))
      }
      if(!controller.signal.aborted)next=setTimeout(run,45000)
    }
    const start=setTimeout(run,200)
    return ()=>{clearTimeout(start);clearTimeout(next);controller.abort()}
  },[key,nonce])
  function label(ref:AssetRef,full=false){
    const values=data?.key===key?data.values.get(ref.chain):undefined
    if(!owner(ref.chain))return full?(ref.chain==='solana'||ref.chain.startsWith('evm:')?'지갑 연결 후 잔액 표시':'해당 체인의 전송 화면에서 잔액 확인'):''
    if(!values)return '잔액 조회 중'
    const amount=values.get(ref.address)
    if(amount===undefined)return '잔액 조회 불가'
    if(full||amount.length<=12)return '보유 '+amount
    const [integer,fraction]=amount.split('.')
    return '보유 '+(integer==='0'&&fraction?.startsWith('000000')?'<0.000001':fraction&&fraction.length>6?integer+'.'+fraction.slice(0,6)+'…':amount)
  }
  return {label,refresh:()=>{setData(undefined);refresh(x=>x+1)},connected:groups.size>0}
}
