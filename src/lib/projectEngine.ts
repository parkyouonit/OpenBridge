import { encodeFunctionData, erc20Abi, getAddress, pad, parseAbi, parseEventLogs, zeroAddress, zeroHash, type Address, type Log } from 'viem'
import type { IssuerClient, Request, IssuerTx } from './issuerEngine'
import { evmStation, type Station } from './verifiedOft'

const bridge=parseAbi([
  'function gyfi() view returns(address)','function totalBridgedGYFI() view returns(uint256)',
  'function chainsMetadata(uint64) view returns(address,uint256)','function router() view returns(address)',
  'function getRouter() view returns(address)','function getOnRamp(uint64) view returns(address)',
  'function getFee(uint64,address,uint256) view returns(uint256)','function bridgeToken(uint64,address,uint256) payable',
])
async function gyroSide(c:IssuerClient,s:Station,t:Station,inbound:bigint){
  const address=getAddress(s.adapter),{router}=s.gyfi!,selector=BigInt(t.gyfi!.selector),read={address,abi:bridge} as const
  const [[peer,gas],route,ccip,ramp]=await Promise.all([
    c.readContract({...read,functionName:'chainsMetadata',args:[selector]}),c.readContract({...read,functionName:'router'}),
    c.readContract({...read,functionName:'getRouter'}),
    !inbound&&c.readContract({...read,address:router,functionName:'getOnRamp',args:[selector]}),
  ])
  if(peer!==t.adapter||gas<=0n||gas>3000000n||route!==router||ccip!==router||ramp===zeroAddress)
    throw Error('GYFI 전용 CCIP 경로가 변경됐습니다.')
  if(s.chain!=='ethereum'){
    if(address!==s.token||s.approve)throw Error('GYFI 토큰이 다릅니다.')
    return
  }
  const [token,total,reserve]=await Promise.all([
    c.readContract({...read,functionName:'gyfi'}),c.readContract({...read,functionName:'totalBridgedGYFI'}),
    c.readContract({address:getAddress(s.token),abi:erc20Abi,functionName:'balanceOf',args:[address]}),
  ])
  if(token!==s.token||!s.approve||reserve<total||total<inbound)throw Error('Ethereum GYFI 예치 자산 또는 잔액을 확인하세요.')
}
async function gyroRequest({r,c,d,account,recipient,amount}:Request):Promise<IssuerTx>{
  const s=r.from.station!,t=r.to.station!,to=getAddress(s.adapter)
  const args=[BigInt(t.gyfi!.selector),recipient,amount] as const
  const [fee]=await Promise.all([c.readContract({account,address:to,abi:bridge,functionName:'getFee',args}),
    gyroSide(c,s,t,0n),gyroSide(d,t,s,amount)])
  if(!fee)throw Error('GYFI CCIP 수수료를 확인하지 못했습니다.')
  return {to,fee,value:fee,expected:amount,data:encodeFunctionData({abi:bridge,functionName:'bridgeToken',args})}
}
const portal=parseAbi([
  'function currentChainId() view returns(uint32)','function sendPaused() view returns(bool)',
  'function receivePaused() view returns(bool)','function mToken() view returns(address)','function paused() view returns(bool)',
  'function supportedBridgingPath(address,uint32,bytes32) view returns(bool)',
  'function defaultBridgeAdapter(uint32) view returns(address)','function supportedBridgeAdapter(uint32,address) view returns(bool)',
  'function getPeer(uint32) view returns(bytes32)','function getBridgeChainId(uint32) view returns(uint256)',
  'function portal() view returns(address)','function quote(uint32,uint8) view returns(uint256)',
  'function sendToken(uint256,address,uint32,bytes32,bytes32,bytes32,bytes) payable returns(bytes32)',
])
async function portalSide(c:IssuerClient,s:Station,t:Station,inbound:boolean){
  const id=evmStation(t).id,address=getAddress(s.adapter),token=getAddress(s.token)
  const p={address,abi:portal} as const,adapter={...p,address:s.portal!}
  const [chain,paused,halted,asset,base,path,route,ok,peer,remote,owner]=await Promise.all([
    c.readContract({...p,functionName:'currentChainId'}),c.readContract({...p,functionName:inbound?'receivePaused':'sendPaused'}),
    c.readContract({...p,address:token,functionName:'paused'}),c.readContract({...p,address:token,functionName:'mToken'}),
    c.readContract({...p,functionName:'mToken'}),
    c.readContract({...p,functionName:'supportedBridgingPath',args:[token,id,pad(getAddress(t.token))]}),
    c.readContract({...p,functionName:'defaultBridgeAdapter',args:[id]}),
    c.readContract({...p,functionName:'supportedBridgeAdapter',args:[id,s.portal!]}),
    c.readContract({...adapter,functionName:'getPeer',args:[id]}),
    c.readContract({...adapter,functionName:'getBridgeChainId',args:[id]}),
    c.readContract({...adapter,functionName:'portal'}),
  ])
  if(chain!==evmStation(s).id||paused||halted||asset!==base||base!=='0x866A2BF4E572CbcF37D5071A7a58503Bfb36be1b'||
    !path||!ok||route!==s.portal||peer!==pad(t.portal!).toLowerCase()||remote!==BigInt(id)||owner!==address)
    throw Error('M0 Portal 토큰 또는 양쪽 전송 설정을 확인하지 못했습니다.')
}
async function mRequest({r,c,d,account,recipient,amount}:Request):Promise<IssuerTx>{
  const s=r.from.station!,t=r.to.station!,to=getAddress(s.adapter),id=r.to.evm!
  const [fee]=await Promise.all([c.readContract({account,address:to,abi:portal,functionName:'quote',args:[id,0]}),
    portalSide(c,s,t,false),portalSide(d,t,s,true)])
  if(!fee)throw Error('M0 메시지 수수료를 확인하지 못했습니다.')
  return {to,fee,value:fee,expected:amount,data:encodeFunctionData({abi:portal,functionName:'sendToken',
    args:[amount,getAddress(s.token),id,pad(getAddress(t.token)),pad(recipient),pad(account),'0x']})}
}

// PYUSDx has its own portal ABI and a base token shared by four deployments.
const pyToken=getAddress('0xebdb0942ce16386ab90718c7bd10c91cdb66b14d')
const pyPortal=getAddress('0xaad1466fe33d373189fb9dcc47270e608feee8a7')
const pyAdapter=getAddress('0xeff09b0c726789f4c123397c04f5ed4a9a20070d')
const pyAbi=parseAbi([
  'function pyusdx() view returns(address)','function endpoint() view returns(address)',
  'function isFrozen(address) view returns(bool)','function getRemainingAmount(address) view returns(uint128)',
  'function hasRole(bytes32,address) view returns(bool)',
  'function quote(uint32) view returns(uint256)',
  'function sendToken(uint256,address,uint32,bytes32,bytes32,bytes32) payable returns(bytes32)',
  'event TokenSent(address indexed sourceToken,uint32 destinationChainId,bytes32 destinationToken,address indexed sender,bytes32 indexed recipient,uint256 amount,address bridgeAdapter,bytes32 messageId)',
])
async function pySide(c:IssuerClient,s:Station,t:Station,holder:Address,inbound:boolean,amount:bigint){
  if(!s.pyusd||s.adapter!==pyPortal||s.token!==pyToken||s.portal!==pyAdapter||s.decimals!==6||!s.approve)
    throw Error('PYUSDx 발행 계약이 변경됐습니다.')
  const network=evmStation(s),dest=evmStation(t),id=dest.id
  const p={address:pyPortal,abi:portal} as const,adapter={...p,address:pyAdapter}
  const token={address:pyToken,abi:pyAbi} as const
  const issuer='0x114e74f6ea3bd819998f78687bfcb11b140da08e9b7d222fa9c1f1ba1f2aa122'
  const [chain,asset,paused,halted,def,enabled,owner,endpoint,eid,peer,role,frozen,blocked,max]=await Promise.all([
    c.readContract({...p,functionName:'currentChainId'}),
    c.readContract({...p,abi:pyAbi,functionName:'pyusdx'}),
    c.readContract({...p,functionName:inbound?'receivePaused':'sendPaused'}),
    c.readContract({...p,address:pyToken,functionName:'paused'}),
    c.readContract({...p,functionName:'defaultBridgeAdapter',args:[id]}),
    c.readContract({...p,functionName:'supportedBridgeAdapter',args:[id,pyAdapter]}),
    c.readContract({...adapter,functionName:'portal'}),
    c.readContract({...adapter,abi:pyAbi,functionName:'endpoint'}),
    c.readContract({...adapter,functionName:'getBridgeChainId',args:[id]}),
    c.readContract({...adapter,functionName:'getPeer',args:[id]}),
    c.readContract({...token,functionName:'hasRole',args:[issuer,pyPortal]}),
    c.readContract({...token,functionName:'isFrozen',args:[holder]}),
    c.readContract({...token,functionName:'isFrozen',args:[pyPortal]}),
    inbound?c.readContract({...token,functionName:'getRemainingAmount',args:[pyPortal]}):undefined,
  ])
  if(chain!==network.id||asset!==pyToken||paused||halted||def!==pyAdapter||!enabled||owner!==pyPortal||
    endpoint!==network.endpoint||eid!==BigInt(dest.eid)||peer!==pad(pyAdapter).toLowerCase()||!role)
    throw Error('PYUSDx 포털 또는 양쪽 전달 설정을 확인하지 못했습니다.')
  if(frozen||blocked)throw Error('발행사가 동결한 주소에는 PYUSDx를 전송할 수 없습니다.')
  if(inbound&&(max===undefined||max<amount))throw Error('도착 체인의 PYUSDx 발행 한도가 부족합니다.')
}
async function pyRequest({r,c,d,account,recipient,amount}:Request):Promise<IssuerTx>{
  const a=r.from.station!,b=r.to.station!,id=evmStation(b).id
  const [fee]=await Promise.all([
    c.readContract({address:pyPortal,abi:pyAbi,functionName:'quote',args:[id]}),
    pySide(c,a,b,account,false,amount),pySide(d,b,a,recipient,true,amount),
  ])
  if(!fee||amount<=0n)throw Error('PYUSDx 수수료나 전송 수량을 확인하세요.')
  return {to:pyPortal,fee,value:fee,expected:amount,data:encodeFunctionData({abi:pyAbi,functionName:'sendToken',
    args:[amount,pyToken,id,pad(pyToken),pad(recipient),pad(account)]})}
}
export function checkPySent(logs:Log[],id:number,sender:Address,recipient:Address,amount:bigint){
  const sent=parseEventLogs({abi:pyAbi,eventName:'TokenSent',logs:logs.filter(l=>getAddress(l.address)===pyPortal),strict:true})
  const x=sent[0]?.args
  if(sent.length!==1||!x||x.sourceToken!==pyToken||x.destinationToken!==pad(pyToken).toLowerCase()||
    x.destinationChainId!==id||x.sender!==sender||x.recipient!==pad(recipient).toLowerCase()||
    x.amount!==amount||x.bridgeAdapter!==pyAdapter||x.messageId===zeroHash)
    throw Error('PYUSDx 출발 이벤트의 전송 내용이 일치하지 않습니다.')
}

const ferry=parseAbi([
  'function token() view returns(address)','function targetToken() view returns(address)','function chainid() view returns(uint256)',
  'function targetChain() view returns(uint256)','function paused() view returns(bool)',
  'function REDUCED_DECIMALS() view returns(uint256)','function FEE() view returns(uint256)',
  'function FEE_MIN() view returns(uint256)','function FEE_MAX() view returns(uint256)','function FEE_RATE() view returns(uint256)',
  'function embarkWithRecipient(uint256,address)','function fee_exempt_addrs(address) view returns(bool)',
])
async function ferrySide(c:IssuerClient,s:Station,t:Station){
  const f={address:getAddress(s.adapter),abi:ferry} as const
  const [token,other,chain,target,paused,unit]=await Promise.all([
    c.readContract({...f,functionName:'token'}),c.readContract({...f,functionName:'targetToken'}),
    c.readContract({...f,functionName:'chainid'}),c.readContract({...f,functionName:'targetChain'}),
    c.readContract({...f,functionName:'paused'}),c.readContract({...f,functionName:'REDUCED_DECIMALS'}),
  ])
  if(token!==s.token||other!==t.token||chain!==BigInt(evmStation(s).id)||target!==BigInt(evmStation(t).id)||paused||unit!==10n**10n)
    throw Error('Fraxferry의 토큰, 체인 또는 일괄 전송 상태가 변경됐습니다.')
  return unit
}
export function ferryNet(amount:bigint,unit:bigint,min:bigint,max:bigint,rate:bigint){
  const raw=amount*rate/10000n,fee=raw<min?min:raw>max?max:raw
  if(min>max||unit<=0n||amount%unit||amount/unit>=1n<<64n||amount<fee+unit)
    throw Error('Fraxferry 전송 단위와 수수료를 확인하고 금액을 늘려주세요.')
  return (amount-fee)/unit*unit
}
async function ferryRequest({r,c,d,recipient,amount,account}:Request):Promise<IssuerTx>{
  const a=r.from.station!,b=r.to.station!,to=getAddress(a.adapter),read={address:to,abi:ferry} as const
  const [unit,reserve,fees,exempt]=await Promise.all([
    ferrySide(c,a,b),d.readContract({address:getAddress(b.token),abi:erc20Abi,functionName:'balanceOf',args:[getAddress(b.adapter)]}),
    a.ferry===1?c.readContract({...read,functionName:'FEE'}).then(f=>[f,f,0n]):
      Promise.all((['FEE_MIN','FEE_MAX','FEE_RATE'] as const).map(functionName=>c.readContract({...read,functionName}))),
    a.ferry===2&&c.readContract({...read,functionName:'fee_exempt_addrs',args:[account]}).catch(()=>false),
    ferrySide(d,b,a),
  ])
  const expected=exempt?ferryNet(amount,unit,0n,0n,0n):ferryNet(amount,unit,fees[0],fees[1],fees[2])
  if(reserve<expected)throw Error('Fraxferry 도착 체인의 잔액이 부족합니다.')
  return {to,fee:0n,value:0n,expected,data:encodeFunctionData({abi:ferry,functionName:'embarkWithRecipient',args:[amount,recipient]})}
}
const hop=parseAbi([
  'function l1CanonicalToken() view returns(address)','function isChainIdPaused(uint256) view returns(bool)',
  'function crossDomainMessengerWrappers(uint256) view returns(address)','function l1BridgeCaller() view returns(address)',
  'function l1BridgeAddress() view returns(address)','function l2BridgeAddress() view returns(address)',
  'function hToken() view returns(address)','function owner() view returns(address)',
  'function sendToL2(uint256,address,uint256,uint256,uint256,address,uint256) payable',
])
async function hopRequest({r,c,d,recipient,amount}:Request):Promise<IssuerTx>{
  const a=r.from.station!,b=r.to.station!,id=BigInt(r.to.evm!),to=getAddress(a.adapter)
  const src={address:to,abi:hop} as const,dst={...src,address:getAddress(b.adapter)},w={...src,address:b.wrapper!}
  const [asset,halted,wrapper,parent,child,caller,bridge,token,minter]=await Promise.all([
    c.readContract({...src,functionName:'l1CanonicalToken'}),c.readContract({...src,functionName:'isChainIdPaused',args:[id]}),
    c.readContract({...src,functionName:'crossDomainMessengerWrappers',args:[id]}),
    c.readContract({...w,functionName:'l1BridgeAddress'}),c.readContract({...w,functionName:'l2BridgeAddress'}),
    d.readContract({...dst,functionName:'l1BridgeCaller'}),d.readContract({...dst,functionName:'l1BridgeAddress'}),
    d.readContract({...dst,functionName:'hToken'}),d.readContract({...dst,address:getAddress(b.token),functionName:'owner'}),
  ])
  if(r.from.evm!==1||asset!==a.token||halted||wrapper!==b.wrapper||parent!==to||child!==b.adapter||
    caller!==wrapper||bridge!==to||token!==b.token||minter!==b.adapter)throw Error('Hop의 메신저 또는 발행 계약이 달라졌습니다.')
  return {to,fee:0n,value:0n,expected:amount,data:encodeFunctionData({abi:hop,functionName:'sendToL2',
    args:[id,recipient,amount,0n,0n,zeroAddress,0n]})}
}
export function projectRequest(ctx:Request){
  const a=ctx.r.from.station!
  if(a.gyfi)return gyroRequest(ctx)
  if(a.pyusd)return pyRequest(ctx)
  if(a.portal)return mRequest(ctx)
  if(a.hopBridge)return hopRequest(ctx)
  if(a.ferry)return ferryRequest(ctx)
  throw Error('지원하지 않는 전송 방식입니다.')
}
