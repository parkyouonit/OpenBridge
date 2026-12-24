import {
  concat, createPublicClient, defineChain, decodeFunctionResult, encodeAbiParameters, encodePacked, encodeFunctionData, erc20Abi, fallback, formatEther, formatUnits,
  getAddress, http, isAddress, keccak256, pad, parseAbi, parseUnits, toHex, zeroAddress,
  type Address, type Hex,
} from 'viem'
import { PublicKey } from '@solana/web3.js'
import { oftAbi } from '../abi'
import { chilizBridge, type ChzNetwork } from './issuerBridges'
import { issuerRequest, inspectIssuer, specialRoute } from './issuerEngine'
import { checkPySent } from './projectEngine'
import { verifyFire, fireDelivered, fireEvent } from './fireBridge'
import { remoteHop, unavailableLane } from './bridgeFees'
import { abstractWithdrawal, evmStation, registeredRoute, solStation } from './verifiedOft'
import { circleChain, circleRoute } from './circleCatalog'
import { circleRequest } from './circleEngine'
import { altEndpoint, altPayment, checkFeeCombination, dinariAccess, checkTempoGas, rpcFee, tempoGas, tokenFeeApproval, type FeeAsset } from './bridgeFees'
import type { WalletProvider } from './wallet'
import type { Jupiter } from './zetaWallets'

export type ChzPair = { from:string; to:string; path?:string }
export type ChzRoute = NonNullable<ReturnType<typeof chilizBridge>>
type Chain = { rpc:string[]; gas:string; explorer:string; eid?:number; adapter?:Address; endpoint?:Address }
export const chainFor=(n:ChzNetwork):Chain=>n.circle?circleChain(n.circle):n.station&&n.evm ? evmStation(n.station) : chzChains[n.key]
const endpoint = '0x6F475642a6e85809B1c36Fa62763669b1b48DD5B'
export const chzChains: Record<string,Chain> = {
  ethereum:{rpc:['https://ethereum-rpc.publicnode.com','https://eth.drpc.org'],gas:'ETH',explorer:'https://etherscan.io'},
  chiliz:{rpc:['https://rpc.chiliz.com','https://rpc.ankr.com/chiliz','https://chiliz-mainnet.gateway.tatum.io'],
    gas:'CHZ',explorer:'https://chiliscan.com',eid:30409,endpoint,adapter:'0xcdE3D1879b81b45c3aA35779C6ceB7E8B6526b4f'},
  base:{rpc:['https://base-rpc.publicnode.com','https://mainnet.base.org'],gas:'ETH',explorer:'https://basescan.org',
    eid:30184,endpoint:'0x1a44076050125825900e736c501f859c50fE728c',adapter:'0xe0EE5a81cfc83299961510860dA9B1F5B488766e'},
  robinhood:{rpc:['https://rpc.mainnet.chain.robinhood.com'],gas:'ETH',explorer:'https://robin.etherscan.io',
    eid:30416,endpoint,adapter:'0xc1a81188c9f95359de3c8d4cf93ad680691a3298'},
  solana:{rpc:[],gas:'SOL',explorer:'https://solscan.io',eid:30168},
}
export const solStore='9SBbd5mXvCimWXpggkE8PJpXMjBddDhWWZY1eW1BhvUF'
export const solProgram='BcRpUE1jvLvgchaYntfi2weReWVG8THCRLFy73CmxjHo'
export const chainBridge={
  ethereum:{domain:0,bridge:'0xC94c4Ec62a59fCF4964873cC6529559Cc7717388',handler:'0x2F1d2754393356AEA6334180DA04BAB84412D580',
    handlerCode:'0x85246f40bd5a109f24e20f9344f9ffea5766efbd8bdaeb23781d5edf3dfa078a'},
  chiliz:{domain:1,bridge:'0xd5242992fC9cdAcde09a2B9F40B0Ec6a9a19F72e',handler:'0xC94c4Ec62a59fCF4964873cC6529559Cc7717388',
    handlerCode:'0x80736ac1856e6227b2c64c8fee6813ea9eb20dac67ca7a9d554ff68a23f3c8da'},
} as const
const bridgeCode='0xc921d2914a26a7b629dbecf6c28c0155ce97c77845a014eae0611036b678cfd7'
export const resource='0x0188888888888888888888888888888888888888888888888888888888888888'
export const depositAbi=parseAbi([
  'function deposit(uint8 destinationChainID,bytes32 resourceID,bytes data) payable',
  'function _fee() view returns(uint256)','function _chainID() view returns(uint8)',
  'function paused() view returns(bool)','function _resourceIDToHandlerAddress(bytes32) view returns(address)',
  'function _bridgeAddress() view returns(address)','function _resourceIDToTokenContractAddress(bytes32) view returns(address)',
  'event Deposit(uint8 indexed destinationChainID,bytes32 indexed resourceID,uint64 indexed depositNonce)',
])
const quoteAbi=parseAbi([
  'function localEid() view returns(uint32)',
  'function assetIds(address) view returns(uint16)',
  'function stargateImpls(uint16) view returns(address)',
  'function getAddressConfig() view returns ((address feeLib,address planner,address treasurer,address tokenMessaging,address creditMessaging,address lzToken))',
  'function quoteOFT((uint32 dstEid,bytes32 to,uint256 amountLD,uint256 minAmountLD,bytes extraOptions,bytes composeMsg,bytes oftCmd) sendParam) view returns ((uint256 minAmountLD,uint256 maxAmountLD),(int256 feeAmountLD,string description)[],(uint256 amountSentLD,uint256 amountReceivedLD))',
  'function enforcedOptions(uint32,uint16) view returns(bytes)',
])
export function chzRoute(p:ChzPair) {
  if(p.path?.startsWith('cctp:')){
    const r=circleRoute(p.from,p.to)
    if(!r||r.path!==p.path)throw Error('등록된 Circle 전송 경로를 다시 선택하세요.')
    return r
  }
  if(p.path!==undefined)return registeredRoute(p.from,p.to,p.path)
  const r=chilizBridge(p.from,p.to)
  if(!r)throw Error('CHZ 출발·도착 체인을 다시 선택하세요.')
  return r
}
const legacy=(n:ChzNetwork)=>n.evm===1 ? chainBridge.ethereum : chainBridge.chiliz
const token=(n:ChzNetwork)=>n.address==='native' ? zeroAddress : getAddress(n.address)
const asU256=(n:bigint)=>toHex(n,{size:32})
const max64=(1n<<64n)-1n
export const decimals=(n:ChzNetwork)=>n.circle?6:n.station?.decimals??(n.evm?18:8)
export const precision=(r:ChzRoute)=>r.from.circle?6:r.ethereum?18:r.from.station?.shared??8
export const quantum=(r:ChzRoute)=>10n**BigInt(decimals(r.from)-precision(r))
const limited64=(r:ChzRoute)=>!r.ethereum&&(!specialRoute(r.from.station)||!!r.from.station?.hub||r.from.station?.legacy?.v===2||!!r.from.station?.ferry)
export function chzAmount(r:ChzRoute,text:string){
  const s=text.trim().replace(',','.')
  if(s.length>80 || !/^\d+(?:\.\d+)?$/.test(s) || (s.split('.')[1]?.length||0)>precision(r))
    throw Error(r.send.symbol+' 수량을 소수점 '+precision(r)+'자리 이내로 입력하세요.')
  const raw=parseUnits(s,decimals(r.from))
  if(raw<=0n || raw>=(1n<<256n) || (limited64(r) && raw/quantum(r)>max64) || (!r.from.evm && raw>max64))throw Error('전송 수량을 확인하세요.')
  return raw
}
export function recipientAddress(r:ChzRoute,input:string){
  const s=input.trim()
  if (r.to.evm) {
    if (!isAddress(s) || s===zeroAddress)throw Error('유효한 도착 지갑 주소를 입력하세요.')
    const a=getAddress(s)
    const banned=[r.to.address,chainFor(r.to).adapter,chainFor(r.to).endpoint,r.to.station?.msg,r.to.station?.ondo,
      r.to.station?.portal,r.to.station?.wrapper,r.to.station?.hub&&remoteHop,legacy(r.to).bridge,legacy(r.to).handler]
    if(banned.some(x=>x?.toLowerCase()===a.toLowerCase()))throw Error('토큰 또는 브릿지 계약을 수령인으로 사용할 수 없습니다.')
    return a
  }
  try {
    const key=new PublicKey(s)
    if (key.toBase58()===s && PublicKey.isOnCurve(key.toBytes()) && !key.equals(PublicKey.default) &&
      ![r.to.address,solStation(r.to)?.adapter??solStore,solProgram].includes(s))return s
  } catch {}
  throw Error('Solana 수령 지갑 주소를 확인하세요.')
}
// Orderly has no Multicall3 and throttles bursts of parallel eth_calls.
let orderlyNext=0
async function spaceOrderlyReads(){
  const now=Date.now()
  const start=Math.max(now,orderlyNext)
  orderlyNext=start+360
  if(start>now)await new Promise(resolve=>setTimeout(resolve,start-now))
}
function reader(n:ChzNetwork) {
  const {rpc}=chainFor(n)
  if (!n.evm || !rpc.length)throw Error('EVM 네트워크를 확인하세요.')
  const transport=fallback(rpc.map(u=>http(u,{timeout:8500,retryCount:0,onFetchRequest:n.evm===291?spaceOrderlyReads:undefined})),{retryCount:0})
  if(n.evm===10088||n.evm===4217){
    // Group metadata calls on public RPCs with low concurrency limits. Sender-specific quotes remain separate.
    const chain=defineChain({id:n.evm,name:n.name,nativeCurrency:{name:chainFor(n).gas,symbol:chainFor(n).gas,decimals:n.evm===4217?6:18},
      rpcUrls:{default:{http:rpc}},contracts:{multicall3:{address:'0xcA11bde05977b3631167028862bE2a173976CA11'}}})
    return createPublicClient({chain,transport,batch:{multicall:{wait:20,batchSize:2400}}})
  }
  return createPublicClient({transport})
}
type Reader = ReturnType<typeof reader>
async function checkNetwork(n:ChzNetwork,c:Reader) {
  if(await c.getChainId()!==n.evm)throw Error('체인 ID가 다릅니다.')
  if(n.address!=='native'){
    const address=token(n)
    const [symbol,dec]=await Promise.all([c.readContract({address,abi:erc20Abi,functionName:'symbol'}),
      c.readContract({address,abi:erc20Abi,functionName:'decimals'})])
    if (symbol!==(n.circle?'USDC':n.station?.symbol??'CHZ')||dec!==decimals(n))throw Error('선택한 계약과 토큰 단위가 다릅니다.')
  }
}
// Only the minimum uses an off-chain policy. Never substitute cached fees, quotes or transaction data.
export const minimumSnapshot=3790n*10n**18n
export async function chzMinimum(){
  try{
    const r=await fetch('https://staking-api.chiliz.com/conversion-limits',
      {cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(4500)})
    const chz=r.ok && (await r.json())?.limits?.chz
    if(typeof chz==='number' && chz>0 && /^\d+(\.\d{1,18})?$/.test(String(chz)))
      return {minimum:parseUnits(String(chz),18),live:true}
  }catch{}
  return {minimum:minimumSnapshot,live:false}
}
async function inspectBridge(n:ChzNetwork,c:Reader){
  const {bridge,handler,domain,handlerCode}=legacy(n)
  const read={address:bridge,abi:depositAbi} as const
  const [,fee,paused,id,h,b,t,code,hcode]=await Promise.all([
    checkNetwork(n,c),c.readContract({...read,functionName:'_fee'}),
    c.readContract({...read,functionName:'paused'}),c.readContract({...read,functionName:'_chainID'}),
    c.readContract({...read,functionName:'_resourceIDToHandlerAddress',args:[resource]}),
    c.readContract({...read,address:handler,functionName:'_bridgeAddress'}),
    c.readContract({...read,address:handler,functionName:'_resourceIDToTokenContractAddress',args:[resource]}),
    c.getCode({address:bridge}),c.getCode({address:handler}),
  ])
  if(paused)throw Error(n.name+' 공식 브릿지가 일시 중단되었습니다.')
  if(domain!==id||h!==handler||b!==bridge||t!==token(n)||!code||keccak256(code)!==bridgeCode||!hcode||keccak256(hcode)!==handlerCode)
    throw Error(n.name+' 입금 계약과 CHZ 처리 계약을 확인하지 못했습니다.')
  return fee
}
export function depositRequest(r:ChzRoute,recipient:string,amount:bigint,fee:bigint){
  if(!r.ethereum || !r.to.evm || amount<=0n || fee<0n)throw Error('CHZ 공식 입금 경로를 확인하세요.')
  const native=r.from.address==='native'
  const expected=native?amount-fee:amount
  if(expected<=0n)throw Error('수량이 브릿지 수수료보다 커야 합니다.')
  const dest=getAddress(recipientAddress(r,recipient))
  const payload=concat([asU256(expected),asU256(20n),dest])
  return {to:legacy(r.from).bridge,value:native?amount:fee,expected,
    data:encodeFunctionData({abi:depositAbi,functionName:'deposit',args:[legacy(r.to).domain,resource,payload]})}
}
export async function readLegacy(r:ChzRoute){
  if(!r.ethereum)throw Error('입금 경로를 확인하세요.')
  const [fee,,limit]=await Promise.all([inspectBridge(r.from,reader(r.from)),inspectBridge(r.to,reader(r.to)),chzMinimum()])
  return {fee,...limit}
}
export function oftPeer(n:ChzNetwork){
  return n.evm ? pad(n.station?.msg??n.station?.ondo??chainFor(n).adapter!,{size:32}) : toHex(new PublicKey(solStation(n)?.adapter??solStore).toBytes())
}
async function checkPool(c:Reader,n:ChzNetwork,adapter:Address){
  const msg=n.station?.msg,id=n.station?.asset
  if(!msg||!id)throw Error('등록된 Stargate 풀이 아닙니다.')
  const [config,eid,asset,impl]=await Promise.all([
    c.readContract({address:adapter,abi:quoteAbi,functionName:'getAddressConfig'}),
    c.readContract({address:adapter,abi:quoteAbi,functionName:'localEid'}),
    c.readContract({address:msg,abi:quoteAbi,functionName:'assetIds',args:[adapter]}),
    c.readContract({address:msg,abi:quoteAbi,functionName:'stargateImpls',args:[id]}),
  ])
  if(config.tokenMessaging!==msg||eid!==chainFor(n).eid||asset!==id||impl!==adapter)
    throw Error(n.name+' Stargate 풀과 토큰 연결이 변경됐습니다.')
}
export async function inspectOft(n:ChzNetwork,to:ChzNetwork,amount=0n,inbound=false){
  if(!n.evm)return (await import('./chzSolana')).checkSol(to)
  const c=reader(n),a=chainFor(n),b=chainFor(to)
  if (!a.adapter||!b.eid)throw Error('OFT 연결을 찾을 수 없습니다.')
  const read={address:a.adapter,abi:oftAbi} as const
  const messaging={...read,address:n.station?.msg??n.station?.ondo??a.adapter}
  const [,ep,asset,approve,dec,peer,options]=await Promise.all([checkNetwork(n,c),
    c.readContract({...messaging,functionName:'endpoint'}),c.readContract({...read,functionName:'token'}),
    c.readContract({...read,functionName:'approvalRequired'}),c.readContract({...read,functionName:'sharedDecimals'}),
    c.readContract({...messaging,functionName:'peers',args:[b.eid]}),
    n.station ? undefined : c.readContract({address:a.adapter,abi:quoteAbi,functionName:'enforcedOptions',args:[b.eid,1]}),
    n.station && inspectIssuer(c,n.station,b.eid,amount,inbound),
    n.station?.msg && checkPool(c,n,a.adapter),
  ])
  if(ep!==a.endpoint||asset!==token(n)||approve!==(n.station?.approve??(asset!==zeroAddress))||dec!==(n.station?.shared??8)||
    peer.toLowerCase()!==oftPeer(to).toLowerCase()||(!n.station&&!options?.startsWith('0x0003')))
    throw Error(n.name+'의 토큰 또는 LayerZero 상대 계약이 변경됐습니다.')
}
export function sendParam(r:ChzRoute,recipient:string,amount:bigint){
  const dest=recipientAddress(r,recipient)
  if(r.ethereum||r.from.circle||!r.from.evm||amount<=0n||amount%quantum(r)||amount/quantum(r)>max64)throw Error('OFT 전송 수량이나 체인이 올바르지 않습니다.')
  const to=r.to.evm ? pad(getAddress(dest),{size:32}) : toHex(new PublicKey(dest).toBytes())
  return {dstEid:chainFor(r.to).eid!,to,amountLD:amount,minAmountLD:amount,
    extraOptions:(r.from.station?.msg||r.from.station?.ondo)?'0x':'0x00030100110100000000000000000000000000030d40',composeMsg:'0x',oftCmd:'0x'} as const
}
const composer:Address='0xEBB1998d94fe21889A28c65226556bBaac843172'
const incoming:Address='0x713441E6e7865ad91C3A89620dff1CdAd49900A6'
const outgoing:Address='0x0555E30da8f98308EdB960aa94C0Db47230d2B9c'
const wbtc:Address='0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599'
const middle=parseAbi([
  'function routes(address) view returns(address,address,bool)','function allowedDestinations(address,uint32) view returns(bool)',
  'function endpoint() view returns(address)',
])
async function composedRequest(r:ChzRoute,account:Address,recipient:string,amount:bigint){
  if(r.from.key!=='anubis'||account!==recipientAddress(r,recipient))throw Error('경유 전송은 같은 본인 지갑으로만 가능합니다.')
  const a=r.from.station!,b=r.to.station!
  const left=registeredRoute('evm:6714','evm:1',[a.adapter,a.token,incoming,wbtc].join(':'))
  const right=registeredRoute('evm:1','evm:'+r.to.evm,[outgoing,wbtc,b.adapter,b.token].join(':'))
  const c=reader(left.from),h=reader(left.to),dest=chainFor(r.to).eid!,address=getAddress(a.adapter)
  const next=sendParam(right,account,amount),m={address:composer,abi:middle} as const
  const [code,owner,ep,[asset,bridge,enabled],allowed,balance,opts,[cap,,receipt],cost]=await Promise.all([
    h.getCode({address:composer}),h.getCode({address:account}),h.readContract({...m,functionName:'endpoint'}),
    h.readContract({...m,functionName:'routes',args:[incoming]}),
    h.readContract({...m,functionName:'allowedDestinations',args:[outgoing,dest]}),
    h.readContract({address:wbtc,abi:erc20Abi,functionName:'balanceOf',args:[incoming]}),
    c.readContract({address,abi:quoteAbi,functionName:'enforcedOptions',args:[chainFor(left.to).eid!,2]}),
    h.readContract({address:outgoing,abi:quoteAbi,functionName:'quoteOFT',args:[next],account:composer}),
    h.readContract({address:outgoing,abi:oftAbi,functionName:'quoteSend',args:[next,false],account:composer}),
    inspectOft(left.from,left.to),inspectOft(left.to,left.from),inspectOft(right.from,right.to),inspectOft(right.to,right.from),
  ])
  if(!code||keccak256(code)!=='0xa2b770ef703e36828b8ac9b707cfaf30d3660156cf89a49a364d753b786b3141'||
    owner&&owner!=='0x'||ep!==chainFor(left.to).endpoint||!enabled||!allowed||asset!==wbtc||bridge!==outgoing||
    opts!=='0x0003010011010000000000000000000000000001d4c00100130300000000000000000000000000000007a120'||
    balance<amount||amount>cap.maxAmountLD||amount<cap.minAmountLD||receipt.amountSentLD!==amount||
    receipt.amountReceivedLD!==amount||!cost.nativeFee||cost.lzTokenFee)
    throw Error('Ethereum의 Anubis 중계 설정, 일반 지갑 또는 WBTC 지급 한도를 확인하세요.')
  const composeMsg=encodeAbiParameters([quoteAbi[4].inputs[0]],[next])
  const extraOptions=encodePacked(['uint16','uint8','uint16','uint8','uint16','uint128','uint128'],
    [3,1,35,3,0,1000000n,(cost.nativeFee*120n+99n)/100n])
  const param={...sendParam(left,composer,amount),composeMsg,extraOptions}
  const [[limit,,result],fee]=await Promise.all([
    c.readContract({account,address,abi:quoteAbi,functionName:'quoteOFT',args:[param]}),
    c.readContract({account,address,abi:oftAbi,functionName:'quoteSend',args:[param,false]}),
  ])
  if(limit.minAmountLD>amount||limit.maxAmountLD<amount||result.amountReceivedLD!==amount||result.amountSentLD!==amount||
    !fee.nativeFee||fee.lzTokenFee)throw Error('Anubis의 두 구간 견적을 확인하지 못했습니다.')
  return {to:address,fee:fee.nativeFee,value:0n,expected:amount,
    data:encodeFunctionData({abi:oftAbi,functionName:'send',args:[param,fee,account]})}
}
const channelAbi=parseAbi([
  'function getSendLibrary(address,uint32) view returns(address)',
  'function getReceiveLibrary(address,uint32) view returns(address,bool)',
  'function blockedLibrary() view returns(address)',
])
async function activeChannel(n:ChzNetwork,dest:ChzNetwork,send:boolean){
  const c=reader(n),a=chainFor(n),b=chainFor(dest)
  if(!a.adapter||!a.endpoint||!b.eid)throw Error('연결 정보가 변경되었습니다.')
  const contract={abi:channelAbi,address:a.endpoint} as const
  const args=[n.station?.msg??a.adapter,b.eid] as const
  const [blocked,lib]=await Promise.all([
    c.readContract({...contract,functionName:'blockedLibrary'}),
    send?c.readContract({...contract,functionName:'getSendLibrary',args}):
      c.readContract({...contract,functionName:'getReceiveLibrary',args}).then(v=>v[0]),
  ])
  if(!lib||lib===zeroAddress||lib===blocked)throw Error('이 구간의 메시지 전송이 중단되었습니다.')
}
export async function probeConditional(pair:ChzPair){
  const r=chzRoute(pair)
  if(!r.from.station?.conditional?.includes(r.to.key)||!r.from.evm||!r.to.evm)throw Error('재확인할 경로가 아닙니다.')
  const viewer='0x1111111111111111111111111111111111111111'
  await oftRequest(r,viewer,viewer,quantum(r))
}
// The pinned native adapters require msg.value during debit. Their view-only
// quoteOFT reverts. Verify the complete MessagingReceipt and OFTReceipt from send.
export function checkNativeReceipt(data:Hex|undefined,amount:bigint,fee:bigint){
  if(data?.length!==386||!BigInt(data.slice(0,66))||BigInt('0x'+data.slice(130,194))!==fee||
      BigInt('0x'+data.slice(194,258))!==0n||BigInt('0x'+data.slice(258,322))!==amount||
      BigInt('0x'+data.slice(322))!==amount)throw Error('네이티브 브릿지의 전송 수량이나 수수료가 일치하지 않습니다.')
}
export async function oftRequest(r:ChzRoute,account:Address,recipient:string,amount:bigint){
  if(unavailableLane(r.from.evm,r.to.evm)&&!abstractWithdrawal(r.from.station,r.to.evm))throw Error('지원이 중단된 LayerZero 경로입니다.')
  if(r.from.station?.conditional?.includes(r.to.key)){
    const n=r.from
    const [supply]=await Promise.all([
      reader(n).readContract({address:token(n),abi:erc20Abi,functionName:'totalSupply'}),
      activeChannel(n,r.to,true),activeChannel(r.to,n,false),
    ])
    if(!supply)throw Error('출발 체인의 발행량이 0입니다. 발행이 재개된 뒤 다시 확인하세요.')
  }
  if(r.from.station?.compose)return composedRequest(r,account,recipient,amount)
  const param=sendParam(r,recipient,amount)
  const c=reader(r.from),address=chainFor(r.from).adapter!
  if(!r.to.evm)await (await import('./chzSolana')).checkRecipient(recipient,r.to)
  if(r.from.station?.verifyChannel||abstractWithdrawal(r.from.station,r.to.evm))await Promise.all([activeChannel(r.from,r.to,true),activeChannel(r.to,r.from,false)])
  if(r.from.station?.nativeSendHash){
    if(r.from.address!=='native'||r.from.station.approve||![30,1329].includes(r.from.evm!))
      throw Error('네이티브 전송 계약을 다시 확인하세요.')
    const [code,,,msg]=await Promise.all([
      c.getCode({address}),inspectOft(r.from,r.to,amount),inspectOft(r.to,r.from,amount,true),
      c.readContract({account,address,abi:oftAbi,functionName:'quoteSend',args:[param,false]}),
    ])
    if(!code||keccak256(code)!==r.from.station.nativeSendHash||!msg.nativeFee||msg.lzTokenFee)
      throw Error('네이티브 브릿지 계약 또는 수수료가 변경됐습니다.')
    const data=encodeFunctionData({abi:oftAbi,functionName:'send',args:[param,msg,account]})
    return {to:address,fee:msg.nativeFee,value:amount+msg.nativeFee,expected:amount,data}
  }
  const [, , [limit,,result]]=await Promise.all([
    inspectOft(r.from,r.to,amount),inspectOft(r.to,r.from,amount,true),
    c.readContract({account,address,abi:quoteAbi,functionName:'quoteOFT',args:[{...param,minAmountLD:0n}]}),
  ])
  const expected=result.amountReceivedLD
  const max=limit.maxAmountLD-limit.maxAmountLD%quantum(r)
  if(amount>max){
    if(max===0n||max<limit.minAmountLD)throw Error('현재 이 경로의 전송 한도가 소진됐습니다. 다른 경로를 선택하거나 잠시 후 다시 확인하세요.')
    throw Error('현재 이 경로에서는 최대 '+formatUnits(max,decimals(r.from))+' '+r.send.symbol+'까지 보낼 수 있습니다. 수수료도 함께 확인하세요.')
  }
  if(amount<limit.minAmountLD||result.amountSentLD!==amount||expected<=0n||expected%quantum(r)||
    (!r.from.station&&expected!==amount))throw Error('현재 전송 한도와 예상 수령량을 확인할 수 없습니다.')
  // A zero minimum is used only for the read-only quote. Pin the entire quoted receipt in the transaction.
  const exact={...param,minAmountLD:expected}
  const msg=await c.readContract({account,address,abi:oftAbi,functionName:'quoteSend',args:[exact,false]})
  if(!msg.nativeFee||msg.lzTokenFee!==0n)throw Error('현재 전송 수수료를 확인할 수 없습니다.')
  const id=r.from.evm!
  const fee=rpcFee(id,msg.nativeFee)
  const value=altEndpoint(id)?0n:fee+(r.from.address==='native'?amount:0n)
  return {to:address,value,fee,expected,
    data:encodeFunctionData({abi:oftAbi,functionName:'send',args:[exact,msg,account]})}
}

export type ChzReview = ChzPair & {
  account:string; recipient:string; amount:bigint; expected:bigint; action:'approve'|'send'
  fee:bigint; gas:bigint; checked:number; target:string; spender?:string; minimum?:bigint; live?:boolean
  feeAsset?:FeeAsset; gasAsset?:FeeAsset; feeApproval?:boolean; transferNonce?:number
}
export async function chzFunds(r:ChzRoute,sender:string){
  if(!r.from.evm)return (await import('./chzSolana')).solFunds(sender,r.from)
  const n=r.from, c=reader(n),account=getAddress(sender)
  await checkNetwork(n,c)
  const raw=n.address==='native'?await c.getBalance({address:account}):await c.readContract({
    address:token(n),abi:erc20Abi,functionName:'balanceOf',args:[account]})
  return {raw,decimals:decimals(n),precision:precision(r)}
}

async function prepare(pair:ChzPair,sender:string,to:string,amount:bigint,nonce=Date.now()) {
  const r=chzRoute(pair),recipient=recipientAddress(r,to)
  if(r.from.station&&unavailableLane(r.from.evm,r.to.evm)&&!abstractWithdrawal(r.from.station,r.to.evm))throw Error('지원이 중단된 LayerZero 경로입니다.')
  if (!r.from.evm||amount<=0n||sender===zeroAddress)throw Error('출발 지갑과 수량을 확인하세요.')
  const account=getAddress(sender),c=reader(r.from),native=r.from.address==='native'
  if(amount>=1n<<256n||amount%quantum(r)||limited64(r)&&amount/quantum(r)>max64)throw Error('전송 단위를 다시 확인하세요.')
  if((r.from.station?.ondo||r.from.station?.compose||r.from.station?.legacy?.prime)&&account!==recipient)throw Error('이 경로는 연결한 본인 지갑으로만 가능합니다.')
  const assetSpender=native||r.from.station?.approve===false?undefined:r.ethereum?legacy(r.from).handler:
    r.from.station?.hub?remoteHop:chainFor(r.from).adapter!
  if(r.from.evm===202110)await dinariAccess(c,account)
  const gasToken=r.from.evm===4217?await tempoGas(c,account):undefined
  const special=specialRoute(r.from.station)
  const request=async()=>{
    if(!special)return oftRequest(r,account,recipient,amount)
    const d=reader(r.to)
    await Promise.all([checkNetwork(r.from,c),checkNetwork(r.to,d)])
    return issuerRequest({r,c,d,account,recipient:getAddress(recipient),amount,gas:gasToken,nonce})
  }
  const [limit,oft,funds,gasBalance,allowance]=await Promise.all([
    r.ethereum?readLegacy(r):undefined,r.ethereum?undefined:r.from.circle?
      circleRequest(pair,getAddress(recipient),amount):request(),
    chzFunds(r,account),r.from.evm===4217?0n:c.getBalance({address:account}),assetSpender?c.readContract({
      address:token(r.from),abi:erc20Abi,functionName:'allowance',args:[account,assetSpender]}):0n,
  ])
  if(limit && amount<limit.minimum)throw Error('공식 브릿지 최소 수량은 '+formatEther(limit.minimum)+' CHZ입니다.')
  if(amount>funds.raw)throw Error('출발 지갑의 '+r.send.symbol+' 잔액이 부족합니다.')
  const send=oft ?? depositRequest(r,recipient,amount,limit!.fee)
  const fee=oft?.fee??limit!.fee
  if(r.ethereum) {
    const remote=reader(r.to),handler=legacy(r.to).handler
    const reserves=r.to.evm===1 ? await remote.readContract({address:token(r.to),abi:erc20Abi,functionName:'balanceOf',args:[handler]})
      : await remote.getBalance({address:handler})
    if (reserves<send.expected)throw Error('도착 체인의 브릿지 지급 잔액이 부족합니다.')
  }
  const gasAsset=gasToken
  const feeAsset=altEndpoint(r.from.evm)?await altPayment(c,r.from.evm,chainFor(r.from).endpoint!,send.to,gasAsset,fee):undefined
  if(feeAsset)checkFeeCombination(r.from.evm,feeAsset,token(r.from),assetSpender,send.value,funds.raw,amount,fee)
  const feeApproval=feeAsset&&await tokenFeeApproval(c,account,feeAsset,send.to,fee)
  const spender=feeApproval?send.to:assetSpender
  const approve=!!feeApproval||!!assetSpender&&allowance<amount
  const tx=approve?{
    to:feeApproval?feeAsset!.address:token(r.from),value:0n,
    data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[spender!,feeApproval?fee:amount]}),
  }:{to:send.to,value:send.value,data:send.data}
  const [sim,units,price]=await Promise.all([c.call({account,...tx}),c.estimateGas({account,...tx}),c.getGasPrice()])
  const noReturnUsdt=r.from.evm===1&&token(r.from).toLowerCase()==='0xdac17f958d2ee523a2206206994597c13d831ec7'
  if (approve && (sim.data&&sim.data!=='0x' ? !decodeFunctionResult({abi:erc20Abi,functionName:'approve',data:sim.data}) : !noReturnUsdt))
    throw Error('토큰 사용 승인 시뮬레이션에 실패했습니다.')
  if(!approve&&r.from.station?.nativeSendHash)checkNativeReceipt(sim.data,amount,fee)
  if(!approve&&r.from.station?.fire)verifyFire(r,account,getAddress(recipient),amount,send.expected,sim.data)
  if (!approve && !r.ethereum && !r.from.circle && (!special||r.from.station?.portal||r.from.station?.celer) && (!sim.data||sim.data.length<66 || BigInt(sim.data.slice(0,66))===0n))
    throw Error('LayerZero 전송 시뮬레이션에 실패했습니다.')
  const gas=(units*price*12n+9n)/10n
  if(!gas||!gasAsset&&gasBalance<send.value+gas)throw Error('출발 체인의 '+chainFor(r.from).gas+' 수수료 잔액이 부족합니다.')
  if(gasAsset)await checkTempoGas(c,account,gasAsset,gas,token(r.from),amount,feeAsset!.address,fee)
  const review:ChzReview={from:pair.from,to:pair.to,path:pair.path,account,recipient,amount,fee,gas,expected:send.expected,
    feeAsset,gasAsset,feeApproval,transferNonce:r.from.station?.celer?nonce:undefined,
    action:approve?'approve':'send',target:tx.to,spender,checked:Date.now(),minimum:limit?.minimum,live:limit?.live}
  return {review,tx}
}
export async function reviewChz(pair:ChzPair,account:string,to:string,amount:bigint){
  const r=chzRoute(pair)
  if(!r.from.evm)return (await (await import('./chzSolana')).prepareSol(pair,account,to,amount)).review
  return (await prepare(pair,account,to,amount)).review
}
export function checkReview(old:ChzReview,now:ChzReview){
  if(Date.now()-old.checked>90000||old.checked>Date.now()||old.from!==now.from||old.to!==now.to||old.path!==now.path||
    old.account!==now.account||old.recipient!==now.recipient||old.amount!==now.amount||(old.transferNonce?now.expected<old.expected:old.expected!==now.expected)||old.transferNonce!==now.transferNonce||
    old.action!==now.action||old.target!==now.target||old.spender!==now.spender||now.fee>old.fee||now.gas>old.gas*110n/100n||
    now.minimum!==old.minimum|| (old.live&&!now.live)||old.feeApproval!==now.feeApproval||
    old.feeAsset?.address!==now.feeAsset?.address||old.gasAsset?.address!==now.gasAsset?.address||
    (old.feeApproval&&old.fee!==now.fee))
    throw Error('견적이 만료되었거나 승인, 수량, 수수료 또는 지갑이 달라졌습니다. 다시 확인하세요.')
}
export async function submitChz(q:ChzReview,wallet:WalletProvider|undefined,solana:Jupiter|undefined,beforeSend:()=>void){
  const r=chzRoute(q)
  if (!r.from.evm) {
    if (!solana) throw Error('Solana 지갑을 연결하세요.')
    return (await import('./chzSolana')).submitSol(q,solana,beforeSend)
  }
  if(!wallet)throw Error('EVM 지갑을 연결하세요.')
  const {tx,review}=await prepare(q,q.account,q.recipient,q.amount,q.transferNonce)
  const [accounts,id]=await Promise.all([wallet.request({method:'eth_accounts'}),wallet.request({method:'eth_chainId'})])
  if (!Array.isArray(accounts)||!accounts[0]||getAddress(accounts[0])!==review.account||Number(id)!==r.from.evm)
    throw Error('계정이나 출발 체인이 바뀌었습니다.')
  checkReview(q,review)
  beforeSend()
  const hash=await wallet.request({method:'eth_sendTransaction',
    params:[{from:review.account,to:tx.to,data:tx.data,value:toHex(tx.value),chainId:toHex(r.from.evm)}]})
  if(typeof hash!=='string'||!/^0x[\da-f]{64}$/i.test(hash))throw Error('지갑에서 거래 번호를 확인하세요.')
  return {hash,fingerprint:keccak256(concat([tx.to,asU256(tx.value),tx.data]))}
}
export type ChzRecord = ChzPair & {
  approvedFee?:string
  sender:string;recipient:string;action:ChzReview['action'];amount:string;time:number;hash:string;fingerprint:string
  status:'pending'|'confirmed'|'failed'
}
export async function receiptChz(entry:ChzRecord){
  const r=chzRoute(entry)
  if(!r.from.evm)return (await import('./chzSolana')).receiptSol(entry)
  const c=reader(r.from),hash=entry.hash as Hex
  if(await c.getChainId()!==r.from.evm)throw Error('출발 네트워크 불일치')
  const [tx,receipt]=await Promise.all([c.getTransaction({hash}),c.getTransactionReceipt({hash})])
  if(getAddress(tx.from)!==getAddress(entry.sender)||!tx.to||keccak256(concat([tx.to,asU256(tx.value),tx.input]))!==entry.fingerprint)
    throw Error('실제 제출된 거래가 검토한 내용과 다릅니다. 지갑에서 확인하세요.')
  if(receipt.status!=='success')return 'failed' as const
  if(entry.action==='send'&&r.from.station?.pyusd)
    checkPySent(receipt.logs,r.to.evm!,getAddress(entry.sender),getAddress(entry.recipient),chzAmount(r,entry.amount))
  if(entry.action==='send'&&r.from.station?.fire)fireEvent(r,receipt.logs)
  if(entry.action==='send'&&r.from.station?.hub&&!receipt.logs.some(l=>getAddress(l.address)===remoteHop&&
    l.topics[0]===keccak256(toHex('SendOFT(address,address,uint32,bytes32,uint256)'))&&
    l.topics[1]===pad(getAddress(entry.sender)).toLowerCase()&&l.topics[2]===asU256(BigInt(chainFor(r.to).eid!))&&
    l.topics[3]===pad(getAddress(entry.recipient)).toLowerCase()))throw Error('Frax 전달 이벤트를 확인할 수 없습니다.')
  if(entry.action==='send' && r.ethereum &&
    !receipt.logs.some(l=>getAddress(l.address)===legacy(r.from).bridge&&l.topics[2]===resource&&
      l.topics[1]===asU256(BigInt(legacy(r.to).domain))))throw Error('공식 CHZ 입금 이벤트가 없습니다.')
  return 'confirmed' as const
}
export async function fbtcStatus(e:ChzRecord){
  const r=chzRoute(e)
  if(!r.from.station?.fire||e.action!=='send'||await receiptChz(e)!=='confirmed')throw Error('FBTC 출발 거래를 확인하세요.')
  const {logs}=await reader(r.from).getTransactionReceipt({hash:e.hash as Hex})
  return fireDelivered(r,logs,reader(r.to))
}
