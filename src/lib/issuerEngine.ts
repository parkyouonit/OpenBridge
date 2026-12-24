import {
  concat, createPublicClient, encodeFunctionData, encodePacked, erc20Abi, fallback, getAddress, http, keccak256,
  pad, parseAbi, toHex, zeroAddress, type Address, type Hex, type PublicClient,
} from 'viem'
import type { ChzRoute } from './chzTransfer'
import { evmStation, oftNetworks, type Station } from './verifiedOft'
import { boundTempo, remoteHop, rpcFee, type FeeAsset } from './bridgeFees'
import { celerRequest } from './celerBridge'
import { projectRequest } from './projectEngine'
import { fireRequest } from './fireBridge'

export type IssuerClient=Pick<PublicClient,'readContract'|'getChainId'|'getStorageAt'|'getCode'|'getBlock'>
export type IssuerTx={to:Address;value:bigint;fee:bigint;expected:bigint;data:Hex}
export type Request={r:ChzRoute;c:IssuerClient;d:IssuerClient;account:Address;recipient:Address;amount:bigint;gas?:FeeAsset;nonce?:number}
export const specialRoute=(s?:Station)=>!!(s?.celer||s?.legacy||s?.hub||s?.fire||s?.gyfi||s?.portal||s?.ferry||s?.hopBridge)
const guard=parseAbi([
  'function tokenId() view returns(bytes32)','function idToOft(bytes32) view returns(address)',
  'function idToToken(bytes32) view returns(address)','function oftToId(address) view returns(bytes32)',
  'function getRateLimitedAmounts(bytes32,address,uint32) view returns(uint256,uint256,uint256,uint256)',
  'function isPaused(uint256) view returns(bool)',
])
export async function inspectIssuer(c:IssuerClient,s:Station,eid:number,amount:bigint,inbound:boolean){
  const adapter=getAddress(s.adapter)
  if(s.chain==='tempo'&&boundTempo(adapter)&&await c.readContract({address:adapter,abi:guard,functionName:'isPaused',args:[BigInt(eid)]}))
    throw Error('Tempo 전송이 일시 중지됐습니다.')
  if(!s.ondo)return
  const msg={address:s.ondo,abi:guard} as const,id=s.stock!,token=getAddress(s.token)
  const [slot,stock,reverse,oft,asset,limit]=await Promise.all([
    c.getStorageAt({address:adapter,slot:toHex(1,{size:32})}),
    c.readContract({...msg,address:adapter,functionName:'tokenId'}),
    c.readContract({...msg,functionName:'oftToId',args:[adapter]}),
    c.readContract({...msg,functionName:'idToOft',args:[id]}),
    c.readContract({...msg,functionName:'idToToken',args:[id]}),
    c.readContract({...msg,functionName:'getRateLimitedAmounts',args:[id,token,eid]}),
  ])
  if(slot?.slice(-40)!==s.ondo.slice(2).toLowerCase()||id!==stock||reverse!==id||oft!==adapter||asset!==token)
    throw Error('Ondo 자산 ID 또는 발행사 메시지 계약이 변경됐습니다.')
  if(limit[inbound?2:0]<amount)throw Error('Ondo의 현재 전송 또는 수령 한도를 초과했습니다.')
}
const legacyAbi=parseAbi([
  'function lzEndpoint() view returns(address)','function getChainId() view returns(uint16)',
  'function getSendLibraryAddress(address) view returns(address)','function getReceiveLibraryAddress(address) view returns(address)',
  'function trustedRemoteLookup(uint16) view returns(bytes)','function useCustomAdapterParams() view returns(bool)',
  'function paused() view returns(bool)','function sharedDecimals() view returns(uint8)',
  'function token() view returns(address)','function canonicalToken() view returns(address)',
  'function isDisabled() view returns(bool)','function prime() view returns(address)',
  'function vault() view returns(address)','function maxWithdraw(address) view returns(uint256)',
  'function getCurrentEpoch() view returns(uint256)','function inflowLimit() view returns(uint256)',
  'function inflow(uint256) view returns(uint256)','function outflow(uint256) view returns(uint256)',
  'function minDstGasLookup(uint16,uint16) view returns(uint256)',
])
const first=parseAbi([
  'function estimateSendFee(uint16,bytes,uint256,bool,bytes) view returns(uint256,uint256)',
  'function sendFrom(address,uint16,bytes,uint256,address,address,bytes) payable',
  'function send(address,uint16,uint256,address,address,bytes) payable',
  'function send(uint16,bytes,uint256,address,address,bytes) payable',
])
const second=parseAbi([
  'function estimateSendFee(uint16,bytes32,uint256,bool,bytes) view returns(uint256,uint256)',
  'function quoteOFTFee(uint16,uint256) view returns(uint256)',
  'function sendFrom(address,uint16,bytes32,uint256,uint256,(address,address,bytes)) payable',
  'function sendFrom(address,uint16,bytes32,uint256,(address,address,bytes)) payable',
])
async function legacyCode(c:IssuerClient,s:Station){
  const address=getAddress(s.adapter),v=s.legacy!
  const [code,slot,implementation]=await Promise.all([
    c.getCode({address}),
    v.impl&&c.getStorageAt({address,slot:'0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'}),
    v.impl&&c.getCode({address:v.impl}),
  ])
  if(!code||keccak256(code)!==v.hash||v.impl&&(slot!==pad(v.impl).toLowerCase()||!implementation||keccak256(implementation)!==v.logic))
    throw Error('LayerZero V1 전송 계약 구현이 변경됐습니다.')
  if(v.prime&&s.chain==='ethereum'){
    const [disabled,token]=await Promise.all([c.readContract({address,abi:legacyAbi,functionName:'isDisabled'}),
      c.readContract({address,abi:legacyAbi,functionName:'prime'})])
    if(disabled||token!==s.token)throw Error('PRIME 전송 상태를 확인하세요.')
  }
}
const angleToken=parseAbi([
  'function bridges(address) view returns(uint256,uint256,uint64,bool,bool)',
  'function usage(address,uint256) view returns(uint256)','function chainTotalUsage(uint256) view returns(uint256)',
  'function chainTotalHourlyLimit() view returns(uint256)',
])
export function angleCapacity(balance:bigint,limit:bigint,hourly:bigint,used:bigint,inbound:boolean){
  const liquidity=inbound?limit-balance:balance
  const remaining=hourly-used
  return remaining<0n||liquidity<0n?0n:remaining<liquidity?remaining:liquidity
}
// A sidechain mints via swapIn, which can cap the output and leave the recipient with intermediate tokens.
async function checkAngle(c:IssuerClient,s:Station,amount:bigint,inbound:boolean){
  const pin=s.legacy?.mint
  if(!pin)return
  const address=getAddress(s.token),adapter=getAddress(s.adapter),call={address,abi:angleToken} as const
  const [proxy,impl,slot,details,balance,block]=await Promise.all([
    c.getCode({address}),c.getCode({address:pin.impl}),
    pin.impl===address?undefined:c.getStorageAt({address,slot:'0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'}),
    c.readContract({...call,functionName:'bridges',args:[adapter]}),
    c.readContract({address:adapter,abi:erc20Abi,functionName:'balanceOf',args:[address]}),c.getBlock(),
  ])
  const [limit,hourly,fee,allowed,paused]=details
  if(!proxy||!impl||keccak256(proxy)!==pin.hash||keccak256(impl)!==pin.logic||
    pin.impl!==address&&slot!==pad(pin.impl).toLowerCase()||fee!==0n||!allowed||paused)
    throw Error('Angle 교환 계약 또는 수수료가 변경됐습니다.')
  const hour=block.timestamp/3600n
  const [cap,used]=inbound?[hourly,await c.readContract({...call,functionName:'usage',args:[adapter,hour]})]:
    await Promise.all([c.readContract({...call,functionName:'chainTotalHourlyLimit'}),c.readContract({...call,functionName:'chainTotalUsage',args:[hour]})])
  if(amount>angleCapacity(balance,limit,cap,used,inbound))throw Error('현재 Angle의 시간당 전송 한도 또는 도착 발행 한도가 부족합니다.')
}
async function legacyReserve(c:IssuerClient,s:Station,amount:bigint){
  if(!amount||!s.approve||s.legacy?.mint)return amount
  const address=getAddress(s.adapter),q={address,abi:legacyAbi} as const
  if(!s.legacy?.aura)return c.readContract({address:getAddress(s.token),abi:erc20Abi,functionName:'balanceOf',args:[address]})
  const [vault,epoch,limit]=await Promise.all([c.readContract({...q,functionName:'vault'}),
    c.readContract({...q,functionName:'getCurrentEpoch'}),c.readContract({...q,functionName:'inflowLimit'})])
  if(vault!=='0xfAA2eD111B4F580fCb85C48E6DC6782Dc5FCD7a6')throw Error('Aura 예치 계약이 변경됐습니다.')
  const [incoming,outgoing,reserve]=await Promise.all([c.readContract({...q,functionName:'inflow',args:[epoch]}),
    c.readContract({...q,functionName:'outflow',args:[epoch]}),c.readContract({...q,address:vault,functionName:'maxWithdraw',args:[address]})])
  if(incoming+amount>outgoing+limit)throw Error('Aura의 현재 수령 한도를 초과합니다.')
  return reserve
}
async function checkV1(c:IssuerClient,s:Station,t:Station,inbound:bigint){
  const v=s.legacy!,dest=t.legacy!.eid,a=getAddress(s.adapter),b=getAddress(t.adapter)
  const endpoint={address:v.ep,abi:legacyAbi} as const,local={...endpoint,address:a}
  const [ep,id,send,receive,peer,custom,paused,dec,token,gas,reserve]=await Promise.all([
    c.readContract({...local,functionName:'lzEndpoint'}),
    c.readContract({...endpoint,functionName:'getChainId'}),
    c.readContract({...endpoint,functionName:'getSendLibraryAddress',args:[a]}),
    c.readContract({...endpoint,functionName:'getReceiveLibraryAddress',args:[a]}),
    c.readContract({...local,functionName:'trustedRemoteLookup',args:[dest]}),
    v.implicit?true:c.readContract({...local,functionName:'useCustomAdapterParams'}),
    v.pause&&c.readContract({...local,functionName:'paused'}),
    v.v===2?c.readContract({...local,functionName:'sharedDecimals'}):s.decimals,
    c.readContract({...local,functionName:v.angle?'canonicalToken':'token'}),
    v.fixed?200000n:v.custom&&!inbound?c.readContract({...local,functionName:'minDstGasLookup',args:[dest,0]}):0n,
    legacyReserve(c,s,inbound),legacyCode(c,s),
  ])
  if(ep!==v.ep||id!==v.local||send!==v.send||receive!==v.receive||peer.toLowerCase()!==concat([b,a]).toLowerCase()||
    custom!==v.custom||paused||dec!==s.shared||token!==s.token||gas>(v.radiant?3200000n:3000000n)||(!inbound&&custom&&!gas&&!v.angle))
    throw Error('LayerZero V1 양쪽 연결, 토큰 또는 전송 설정이 변경됐습니다.')
  if(reserve<inbound)throw Error('도착 브릿지의 지급 잔액이 부족합니다.')
  return custom?encodePacked(['uint16','uint256'],[1,v.mint&&!v.fixed?gas+200000n:gas||200000n]):'0x'
}
async function legacyRequest({r,c,d,account,recipient,amount}:Request):Promise<IssuerTx>{
  const a=r.from.station!,b=r.to.station!,v=a.legacy!,eid=b.legacy!.eid,to=getAddress(a.adapter)
  const [opts]=await Promise.all([checkV1(c,a,b,0n),checkV1(d,b,a,amount),checkAngle(c,a,amount,false),checkAngle(d,b,amount,true)])
  const target=v.v===1?recipient:pad(recipient)
  const [raw,zro]=await c.readContract({account,address:to,abi:v.v===1?first:second,functionName:'estimateSendFee',args:[eid,target,amount,false,opts]})
  if(!raw||zro!==0n)throw Error('LayerZero V1 수수료를 확인할 수 없습니다.')
  const cut=v.fee?await c.readContract({address:to,abi:second,functionName:'quoteOFTFee',args:[eid,amount]}):0n
  const unit=10n**BigInt(a.decimals-a.shared),expected=(amount-cut)/unit*unit
  if(expected<=0n||v.prime&&recipient!==account)throw Error('최소 수령 수량 또는 전송 지갑을 확인하세요.')
  const data=v.prime?encodeFunctionData({abi:first,functionName:'send',args:[account,eid,amount,account,zeroAddress,opts]}):
    v.angle?encodeFunctionData({abi:first,functionName:'send',args:[eid,target,amount,account,zeroAddress,opts]}):
    v.v===1?encodeFunctionData({abi:first,functionName:'sendFrom',args:[account,eid,target,amount,account,zeroAddress,opts]}):
    v.fee?encodeFunctionData({abi:second,functionName:'sendFrom',args:[account,eid,target,amount,expected,[account,zeroAddress,opts]]}):
    encodeFunctionData({abi:second,functionName:'sendFrom',args:[account,eid,target,amount,[account,zeroAddress,opts]]})
  const fee=rpcFee(r.from.evm!,raw)
  return {to,fee,value:fee,expected,data}
}

const central:Address='0x00000000e18aFc20Afe54d4B2C8688bB60c06B36'
const hopAbi=parseAbi([
  'function version() view returns(string)','function localEid() view returns(uint32)','function endpoint() view returns(address)',
  'function paused() view returns(bool)','function remoteHop(uint32) view returns(bytes32)',
  'function approvedOft(address) view returns(bool)','function peers(uint32) view returns(bytes32)',
  'function token() view returns(address)','function sharedDecimals() view returns(uint8)',
  'function decimalConversionRate() view returns(uint256)','function removeDust(address,uint256) view returns(uint256)',
  'function quote(address,uint32,bytes32,uint256,uint128,bytes) view returns(uint256)',
  'function quoteStatic(address,uint32,bytes32,uint256,uint128,bytes,address) view returns(uint256)',
  'function sendOFT(address,uint32,bytes32,uint256) payable',
  'function sendOFT(address,uint32,bytes32,uint256,uint128,bytes,address,uint256) payable',
])
async function checkHop(c:IssuerClient,s:Station,peers:Station[]){
  const net=evmStation(s),main=s.chain==='fraxtal',a=net.adapter
  const h={address:main?central:remoteHop,abi:hopAbi} as const,oft={...h,address:a}
  const [ver,id,ep,paused,approved,oftEP,token,shared,unit]=await Promise.all([
    c.readContract({...h,functionName:'version'}),c.readContract({...h,functionName:'localEid'}),
    c.readContract({...h,functionName:'endpoint'}),c.readContract({...h,functionName:'paused'}),
    c.readContract({...h,functionName:'approvedOft',args:[a]}),c.readContract({...oft,functionName:'endpoint'}),
    c.readContract({...oft,functionName:'token'}),c.readContract({...oft,functionName:'sharedDecimals'}),
    c.readContract({...oft,functionName:'decimalConversionRate'}),
    ...peers.map(async other=>{
      const eid=evmStation(other).eid
      const [router,peer]=await Promise.all([c.readContract({...h,functionName:'remoteHop',args:[eid]}),
        c.readContract({...oft,functionName:'peers',args:[eid]})])
      if(router!==pad(main?remoteHop:central).toLowerCase()||peer!==pad(getAddress(other.adapter)).toLowerCase())
        throw Error('Fraxtal 경유 계약이 일치하지 않습니다.')
    }),
  ])
  if(!['2.0.1','2.0.2'].includes(ver)||id!==net.eid||ep!==net.endpoint||paused||!approved||oftEP!==ep||
    token!==s.token||shared!==s.shared||unit!==10n**BigInt(s.decimals-s.shared))
    throw Error('Frax HopV2 토큰 또는 경유 설정이 변경됐습니다.')
}
async function meshRequest({r,c,d,account,recipient,amount,gas}:Request):Promise<IssuerTx>{
  const a=r.from.station!,b=r.to.station!,net=oftNetworks.find(x=>x.key==='fraxtal')!
  const hub={...a,chain:'fraxtal',adapter:a.hub!,token:a.hubToken!,decimals:18}
  const h=createPublicClient({transport:fallback(net.rpc.map(u=>http(u,{timeout:8500,retryCount:0})),{retryCount:0})})
  const read={address:remoteHop,abi:hopAbi,account} as const
  const base=[getAddress(a.adapter),evmStation(b).eid,pad(recipient),amount] as const,args=[...base,0n,'0x'] as const
  const [chain,exact,fee]=await Promise.all([
    h.getChainId(),c.readContract({...read,functionName:'removeDust',args:[base[0],amount]}),
    c.readContract({...read,functionName:'quote',args}),checkHop(c,a,[hub]),checkHop(h,hub,[a,b]),checkHop(d,b,[hub]),
  ])
  if(chain!==252||exact!==amount||fee<=0n||!!gas!==(a.chain==='tempo'))throw Error('Frax 경유 수량과 비용을 확인할 수 없습니다.')
  if(gas&&await c.readContract({...read,functionName:'quoteStatic',args:[...args,gas.address]})!==fee)
    throw Error('Frax와 Tempo 결제 토큰의 견적이 다릅니다.')
  const data=gas?encodeFunctionData({abi:hopAbi,functionName:'sendOFT',args:[...args,gas.address,fee]}):
    encodeFunctionData({abi:hopAbi,functionName:'sendOFT',args:base})
  return {to:remoteHop,value:gas?0n:fee,fee,expected:amount,data}
}
export function issuerRequest(ctx:Request):Promise<IssuerTx>{
  const a=ctx.r.from.station!
  return a.celer?celerRequest(ctx):a.legacy?legacyRequest(ctx):a.hub?meshRequest(ctx):a.fire?fireRequest(ctx):projectRequest(ctx)
}
