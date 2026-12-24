// Registry reads never include wallet details. Decode only data, never remote code.
import {getAddress,isAddress,zeroAddress,type Address} from 'viem'
export const addr=(v:unknown):Address|undefined=>typeof v==='string'&&isAddress(v,{strict:false})&&v!==zeroAddress?getAddress(v.toLowerCase()):undefined
export const symbolOK=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9$+_.%-]{1,32}$/.test(v)
export const decimalsOK=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=36
export class MissingFeedEntry extends Error {}
export async function download(url:string,signal:AbortSignal){
  const ctrl=new AbortController(),abort=()=>ctrl.abort()
  if(signal.aborted)throw Error('취소됨')
  signal.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(abort,18000)
  try{
    const r=await fetch(url,{signal:ctrl.signal,cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'})
    if(r.status===404)throw new MissingFeedEntry('공식 등록 정보 없음')
    if(!r.ok||Number(r.headers.get('content-length'))>5000000)throw Error('목록 조회 실패')
    const s=await r.text()
    if(!s||s.length>5000000)throw Error('목록 크기 확인 실패')
    return s
  }finally{clearTimeout(timer);signal.removeEventListener('abort',abort)}
}
export const json=async(url:string,signal:AbortSignal)=>JSON.parse(await download(url,signal))
export async function bounded<T,U>(values:T[],size:number,signal:AbortSignal,fn:(v:T)=>Promise<U>){
  let i=0
  const result:U[]=[]
  async function run(){
    while(i<values.length&&!signal.aborted){
      const index=i++
      result[index]=await fn(values[index])
    }
  }
  await Promise.all(Array.from({length:Math.min(size,values.length)},run))
  if(signal.aborted)throw Error('취소됨')
  return result
}
// Only normal JSON literals with the five known unquoted fields in the SDK
// data array. No dynamic imports, evaluated expressions or network settings.
export function parseSdk(text:string){
  const raw=text.match(/const mainnetTokenEntries\s*=\s*(\[[\s\S]+?\])\s+as const/)?.[1]
  if(!raw)throw Error('Wormhole 목록 형식이 달라졌습니다.')
  const rows=JSON.parse(raw.replace(/([{,]\s*)(symbol|decimals|address|wrappedKey|original)\s*:/g,'$1"$2":').replace(/,\s*([}\]])/g,'$1'))
  if(!Array.isArray(rows)||!rows.length||rows.length>250)throw Error('Wormhole 목록을 확인하세요.')
  return new Map<string,[string,{symbol:string;address:string;decimals:number;original?:string;wrappedKey?:string}][]>(rows)
}
export const sdkTokens=async(signal:AbortSignal)=>parseSdk(await download('https://raw.githubusercontent.com/wormhole-foundation/wormhole-sdk-ts/main/core/base/src/constants/tokens/mainnet.ts',signal))

/** Hints only. Stored IDs affect order, never contracts, RPCs or signing. */
export function batch<T>(scope:string,values:T[],size:number,id:(value:T)=>string){
  const key='bridge:token-order:v1:'+scope
  let previous:string[]=[]
  try{
    const data=JSON.parse(localStorage.getItem(key)||'[]')
    if(Array.isArray(data)&&data.every(t=>typeof t==='string'))previous=data.slice(-5000)
  }catch{}
  const order=new Map(previous.map((k,i)=>[k,i]))
  const selected=[...values].sort((a,b)=>(order.get(id(a))??-1)-(order.get(id(b))??-1)).slice(0,size)
  return {selected,advance:(retry:string[]=[])=>{
    const checked=new Set(selected.map(id).filter(k=>!retry.includes(k)))
    try{localStorage.setItem(key,JSON.stringify([...previous.filter(k=>!checked.has(k)&&!retry.includes(k)),...checked].slice(-5000)))}catch{}
  }}
}
