// The current multi-platform SDK does not provide a NearPlatform. Use the
// Wormhole NEAR contract interface and a connected Sender wallet only.
import { UniversalAddress, serialize, toChain, toChainId } from '@wormhole-foundation/sdk-connect'
import { sha256, stringToHex, formatUnits } from 'viem'
import { Buffer } from 'buffer'
import type { Stage } from './whStages'
const bridge='contract.portalbridge.near',core='contract.wormhole_crypto.near'
const rpc='https://free.rpc.fastnear.com'
const zero='0x'+'00'.repeat(32)
const storage=2000000000000000000000n
const asHex=(s:Uint8Array)=>Buffer.from(s).toString('hex')
const digest=(s:string)=>sha256(stringToHex(s))
const account=(s:string)=>{if(!/^(?=.{2,64}$)[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(s))throw Error('NEAR 계정 형식이 올바르지 않습니다.');return s}
export function nearAddr(s:string){
  return {toString:()=>s,toUniversalAddress:()=>new UniversalAddress(s==='native'?zero:digest(account(s)))}
}
async function request(method:string,params:any){
  const res=await fetch(rpc,{method:'POST',headers:{'content-type':'application/json'},credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
    signal:AbortSignal.timeout(14000),body:JSON.stringify({jsonrpc:'2.0',id:'wh',method,params})})
  const v=await res.json()
  if(!res.ok||!v.result||v.result.error)throw Error('NEAR 메인넷 응답을 확인하지 못했습니다.')
  return v.result
}
async function view(id:string,name:string,args:object){
  const response=await request('query',{request_type:'call_function',finality:'final',account_id:account(id),method_name:name,
    args_base64:Buffer.from(JSON.stringify(args)).toString('base64')})
  return JSON.parse(Buffer.from(response.result).toString())
}
const fee=async()=>BigInt(await view(core,'message_fee',{}))
const wrapped=(s:string)=>/^\d+\.contract\.portalbridge\.near$/.test(s)
const original=async(s:string)=>{
  const [addr,wid]=await view(bridge,'get_original_asset',{token:s})
  return {chain:toChain(wid),address:new UniversalAddress('0x'+addr)}
}
const tx=(receiverId:string,methodName:string,args:any,deposit:bigint,description:string)=>({
  network:'Mainnet',chain:'Near',description,transaction:{receiverId,actions:[{methodName,args,deposit:String(deposit),gas:'150000000000000'}]},
})
async function registered(owner:string){
  const [ok,h]=await view(bridge,'hash_account',{account:account(owner)})
  if(h!==digest(owner).slice(2))throw Error('NEAR 수신 계정 해시가 다릅니다.')
  return ok
}
export const nearRegistered=registered
export const registerNear=(s:string)=>tx(bridge,'register_account',{account:account(s)},storage,'NEAR 계정 등록')
const transferStatus=async(v:any)=>view(bridge,'is_transfer_completed',{vaa:asHex(serialize(v))})
const tb={
  getWrappedNative:async()=>nearAddr('native'),
  getTokenUniversalAddress:async(t:any)=>nearAddr(String(t)).toUniversalAddress(),
  isWrappedAsset:async(t:any)=>wrapped(String(t)),
  getOriginalAsset:async(t:any)=>original(String(t)),
  getWrappedAsset:async(t:any)=>{
    const s=await view(bridge,'get_foreign_asset',{chain:toChainId(t.chain),address:t.address.toUniversalAddress().toString().slice(2)})
    if(!s||!wrapped(s))throw Error('NEAR에 등록된 래핑 토큰이 없습니다.')
    return nearAddr(s)
  },
  getTokenNativeAddress:async(_k:string,a:any)=>{
    if(a.toString()===zero)return nearAddr('native')
    const s=await view(bridge,'get_foreign_asset',{chain:15,address:a.toString().slice(2)})
    if(!s||digest(s)!==a.toString())throw Error('NEAR 원본 토큰을 확인할 수 없습니다.')
    return nearAddr(s)
  },
  isTransferCompleted:async(v:any)=>(await transferStatus(v))[1]===true,
  async *transfer(_owner:any,dest:any,token:any,amount:bigint,payload?:Uint8Array){
    const f=await fee(),s=String(token),params={receiver:dest.address.toUniversalAddress().toString().slice(2),
      chain:toChainId(dest.chain),fee:'0',payload:payload?asHex(payload):'',message_fee:Number(f)}
    if(f!==0n)throw Error('NEAR 메시지 수수료 변경으로 다시 확인이 필요합니다.')
    if(s==='native')yield tx(bridge,'send_transfer_near',params,amount,'전송')
    else if(wrapped(s))yield tx(bridge,'send_transfer_wormhole_token',{...params,token:s,amount:String(amount)},1n,'전송')
    else{
      if(!await view(s,'storage_balance_of',{account_id:bridge}))yield tx(s,'storage_deposit',{account_id:bridge,registration_only:true},storage,'NEAR 토큰 등록')
      yield tx(s,'ft_transfer_call',{receiver_id:bridge,amount:String(amount),msg:JSON.stringify(params)},1n,'전송')
    }
  },
  async *redeem(payer:any,v:any){
    const owner=String(payer)
    if(!await registered(owner))throw Error('NEAR 수령 계정을 등록하세요.')
    const token=String(v.payload.token.chain==='Near'?await tb.getTokenNativeAddress('Near',v.payload.token.address):await tb.getWrappedAsset(v.payload.token))
    if(token!=='native'&&!await view(token,'storage_balance_of',{account_id:owner}))
      yield tx(token,'storage_deposit',{account_id:owner,registration_only:true},storage,'NEAR 토큰 등록')
    for(let i=0;i<2;i++){
      const [posted,done]=await transferStatus(v)
      if(done)return
      yield tx(bridge,'submit_vaa',{vaa:asHex(serialize(v))},10n**23n,posted?'수령':'NEAR 증명 등록')
      if(posted)return
    }
  },
}
export function nearContext(){
  return {network:'Mainnet',chain:'Near',config:{contracts:{coreBridge:core}},
    getTokenBridge:async()=>tb,getWormholeCore:async()=>({getMessageFee:fee}),getRpc:async()=>rpc,
    getDecimals:async(t:any)=>String(t)==='native'?24:(await view(String(t),'ft_metadata',{})).decimals,
    getBalance:async(owner:string,t:any)=>String(t)==='native'?BigInt((await request('query',{request_type:'view_account',finality:'final',account_id:account(owner)})).amount):
      BigInt(await view(String(t),'ft_balance_of',{account_id:account(owner)}))}
}
export async function nearMessages(hash:string,owner:string){
  const r=await request('tx',{tx_hash:hash,sender_account_id:account(owner),wait_until:'FINAL'})
  if(r.transaction.hash!==hash||r.transaction.signer_id!==owner||r.status?.Failure)throw Error('NEAR 출발 영수증을 확인하세요.')
  return r.receipts_outcome.filter((x:any)=>x.outcome.executor_id===core).flatMap((x:any)=>x.outcome.logs.flatMap((s:string)=>{
    if(!s.startsWith('EVENT_JSON:'))return []
    const m=JSON.parse(s.slice(11))
    if(m.standard!=='wormhole'||m.event!=='publish'||String(m.emitter).replace(/^0x/,'')!==digest(bridge).slice(2))return []
    return [{chain:'Near',emitter:new UniversalAddress(digest(bridge)),sequence:BigInt(m.seq)}]
  }))
}
export async function nearStage(t:any,owner:string,label:string):Promise<Stage>{
  const action=t.actions[0],cost=BigInt(action.deposit),gas=BigInt((await request('gas_price',[null])).gas_price)*BigInt(action.gas)
  const balance=await nearContext().getBalance(owner,'native')
  if(balance<cost+gas)throw Error('NEAR 잔고 또는 가스비가 부족합니다.')
  return {target:t.receiverId,label,cost:formatUnits(gas,24)+' NEAR 한도 · 전송 포함 예치액 '+formatUnits(cost,24)+' NEAR',
    sign:async(l,active)=>{
      const w=l.wallet
      if(!w.isSender||w.getAccountId()!==owner||w.account().connection.networkId!=='mainnet')throw Error('Sender 메인넷과 계정을 확인하세요.')
      active()
      const result=await w.signAndSendTransaction(t)
      const receipt=result.response?.[0]
      if(!receipt?.transaction?.hash||receipt.status?.Failure||receipt.receipts_outcome?.some((a:any)=>a.outcome.status?.Failure))
        throw Error('NEAR 실행 결과를 지갑에서 확인하세요.')
      return receipt.transaction.hash
    },wait:async()=>{}}
}
