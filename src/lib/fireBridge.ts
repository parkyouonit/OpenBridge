import {
  decodeFunctionResult, encodeFunctionData, getAddress, pad, parseAbi, parseEventLogs, toHex, zeroHash,
  type Address, type Hex, type Log,
} from 'viem'
import type { IssuerClient, Request, IssuerTx } from './issuerEngine'
import type { ChzRoute } from './chzTransfer'
import { evmStation, type Station } from './verifiedOft'

const abi=parseAbi([
  'struct Transfer { uint8 op; uint8 status; uint128 nonce; bytes32 srcChain; bytes srcAddress; bytes32 dstChain; bytes dstAddress; uint256 amount; uint256 fee; bytes extra; }',
  'function fbtc() view returns(address)','function chain() view returns(bytes32)','function getValidDstChains() view returns(bytes32[])',
  'function bridge() view returns(address)','function paused() view returns(bool)','function feeModel() view returns(address)',
  'function minter() view returns(address)','function nonce() view returns(uint128)',
  'function getFee(Transfer r) view returns(uint256)',
  'function addEVMCrosschainRequest(uint256,address,uint256) returns(bytes32,Transfer)',
  'event RequestAdded(bytes32 indexed requestId,uint8 indexed op,Transfer r)',
  'function crosschainRequestConfirmation(bytes32) view returns(bytes32)',
  'function getRequestByHash(bytes32) view returns(Transfer)',
])
const id=(s:Station)=>toHex(evmStation(s).id,{size:32})
async function fireSide(c:IssuerClient,s:Station,t:Station){
  const b={address:getAddress(s.adapter),abi} as const,token={address:getAddress(s.token),abi} as const
  const [asset,chain,destinations,bridge,stop,paused,model,minter]=await Promise.all([
    c.readContract({...b,functionName:'fbtc'}),c.readContract({...b,functionName:'chain'}),
    c.readContract({...b,functionName:'getValidDstChains'}),c.readContract({...token,functionName:'bridge'}),
    c.readContract({...b,functionName:'paused'}),c.readContract({...token,functionName:'paused'}),
    c.readContract({...b,functionName:'feeModel'}),c.readContract({...b,functionName:'minter'}),
  ])
  if(asset!==s.token||bridge!==s.adapter||chain!==id(s)||!destinations.includes(id(t))||stop||paused||
    model!==s.fire||minter!=='0x80b534D4bB3D809FbDA809DCB26D3f220634AED7')
    throw Error('FBTC 발행 계약, 목적지 또는 수수료 설정이 변경됐습니다.')
}
export async function fireRequest({r,c,d,account,recipient,amount}:Request):Promise<IssuerTx>{
  const a=r.from.station!,b=r.to.station!,to=getAddress(a.adapter)
  const [nonce]=await Promise.all([c.readContract({address:to,abi,functionName:'nonce'}),fireSide(c,a,b),fireSide(d,b,a)])
  const fee=await c.readContract({address:a.fire!,abi,functionName:'getFee',args:[{
    op:3,status:0,nonce,srcChain:id(a),srcAddress:pad(account),dstChain:id(b),dstAddress:pad(recipient),amount,fee:0n,extra:'0x',
  }]})
  if(fee>=amount)throw Error('FBTC 수량이 전송 수수료보다 커야 합니다.')
  return {to,value:0n,fee:0n,expected:amount-fee,data:encodeFunctionData({abi,functionName:'addEVMCrosschainRequest',
    args:[BigInt(r.to.evm!),recipient,amount]})}
}
export function verifyFire(r:ChzRoute,account:Address,recipient:Address,amount:bigint,expected:bigint,data?:Hex){
  if(!data)throw Error('FBTC 전송 요청 결과가 없습니다.')
  const [hash,q]=decodeFunctionResult({abi,functionName:'addEVMCrosschainRequest',data})
  if(hash===zeroHash||q.op!==3||q.status!==0||q.srcChain!==id(r.from.station!)||q.dstChain!==id(r.to.station!)||
    q.srcAddress!==pad(account).toLowerCase()||q.dstAddress!==pad(recipient).toLowerCase()||q.amount!==expected||q.fee!==amount-expected)
    throw Error('FBTC 예상 차감량이나 수령인과 전송 요청이 다릅니다.')
}
export function fireEvent(r:ChzRoute,logs:Log[]){
  const found=parseEventLogs({abi,logs,eventName:'RequestAdded',strict:true}).filter(l=>
    getAddress(l.address)===r.from.station!.adapter&&l.args.op===3&&l.args.r.dstChain===id(r.to.station!))
  if(found.length!==1)throw Error('FBTC 출발 요청을 확인하지 못했습니다.')
  return found[0].args
}
export async function fireDelivered(r:ChzRoute,logs:Log[],d:IssuerClient){
  const {requestId,r:sent}=fireEvent(r,logs),q={address:getAddress(r.to.station!.adapter),abi} as const
  if(await d.getChainId()!==r.to.evm)throw Error('FBTC 수령 체인이 다릅니다.')
  const dest=await d.readContract({...q,functionName:'crosschainRequestConfirmation',args:[requestId]})
  if(dest===zeroHash)return false
  const t=await d.readContract({...q,functionName:'getRequestByHash',args:[dest]})
  if(t.extra!==requestId||t.op!==4||t.status!==0||t.srcChain!==sent.srcChain||t.dstChain!==sent.dstChain||
    t.srcAddress!==sent.srcAddress||t.dstAddress!==sent.dstAddress||t.amount!==sent.amount||t.fee!==sent.fee)
    throw Error('도착 체인의 FBTC 발행 내역이 전송 요청과 다릅니다.')
  return true
}
