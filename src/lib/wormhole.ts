import {
  getAddress, zeroAddress, erc20Abi, encodeFunctionData, formatUnits, parseAbi, padHex, type Hex, type Address,
} from 'viem'
import { client, rawAmount, fingerprint, type Call, type Quote, type Intent } from './liEngine'
import { network, same } from './liCatalog'
import { threshold, whChain, whPair, wtt, type WhPair } from './wormholeCatalog'

export const whAbi = parseAbi([
  'function chainId() view returns (uint16)',
  'function evmChainId() view returns (uint256)',
  'function isFork() view returns (bool)',
  'function wormhole() view returns (address)',
  'function WETH() view returns (address)',
  'function bridgeContracts(uint16) view returns (bytes32)',
  'function isWrappedAsset(address) view returns (bool)',
  'function wrappedAsset(uint16,bytes32) view returns (address)',
  'function outstandingBridged(address) view returns (uint256)',
  'function nativeContract() view returns (bytes32)',
  'function messageFee() view returns (uint256)',
  'function wrapAndTransferETH(uint16,bytes32,uint256,uint32) payable returns (uint64)',
  'function transferTokens(address,uint256,uint16,bytes32,uint256,uint32) payable returns (uint64)',
  'function isTransferCompleted(bytes32) view returns (bool)',
  'function completeTransfer(bytes)',
  'function transferTokensWithPayload(address,uint256,uint16,bytes32,uint32,bytes) payable returns(uint64)',
  'function sendTbtc(uint256,uint16,bytes32,uint256,uint32) payable returns(uint64)','function receiveTbtc(bytes)',
  'function bridge() view returns(address)','function bridgeToken() view returns(address)','function tbtc() view returns(address)',
  'function gateways(uint16) view returns(bytes32)','function isMinter(address) view returns(bool)','function paused() view returns(bool)',
  'function mintingLimit() view returns(uint256)','function mintedAmount() view returns(uint256)',
  'event LogMessagePublished(address indexed sender,uint64 sequence,uint32 nonce,bytes payload,uint8 consistencyLevel)',
  'event TransferRedeemed(uint16 indexed emitterChainId,bytes32 indexed emitterAddress,uint64 indexed sequence)',
])
export const universal = (address:string) => padHex(getAddress(address),{size:32}).toLowerCase() as Hex
const max = (1n<<64n)-1n
export function whIntent(i:Intent) {
  const p=whPair(i.from.chainId,i.to.chainId,i.from.address,i.to.address)
  const account=i.account && getAddress(i.account)
  if (!account || account===zeroAddress || i.from.decimals!==p.from.decimals || i.to.decimals!==p.to.decimals ||
      i.from.symbol!==p.from.symbol || i.to.symbol!==p.to.symbol)
    throw Error('수신 지갑과 양쪽 토큰 정보를 다시 확인하세요.')
  const amount=rawAmount(i.amount,p.from), unit=10n**BigInt(p.from.decimals-p.precision)
  if(amount%unit!==0n)throw Error('Wormhole은 이 토큰의 소수 '+p.precision+'자리까지만 전송합니다.')
  const normalized=amount/unit
  if(normalized>max)throw Error('Wormhole 전송 한도를 초과합니다.')
  return {p,account,amount,normalized}
}

export async function checkThreshold(p:WhPair,source:boolean,amount:bigint){
  const t=source?p.from:p.to,peer=source?p.to:p.from,x=threshold[t.chainId]
  if(!p.threshold||!x)return
  const c=client(t.chainId),q={address:x.gateway,abi:whAbi} as const
  const [bridge,asset,tbtc,remote,minter,paused,cap,minted,reserve,decimals]=await Promise.all([
    c.readContract({...q,functionName:'bridge'}),c.readContract({...q,functionName:'bridgeToken'}),c.readContract({...q,functionName:'tbtc'}),
    c.readContract({...q,functionName:'gateways',args:[whChain(peer.chainId).wid]}),
    c.readContract({...q,address:x.token,functionName:'isMinter',args:[x.gateway]}),
    c.readContract({...q,address:x.token,functionName:'paused'}),
    c.readContract({...q,functionName:'mintingLimit'}),c.readContract({...q,functionName:'mintedAmount'}),
    c.readContract({address:x.wrapper,abi:erc20Abi,functionName:'balanceOf',args:[x.gateway]}),
    c.readContract({address:x.token,abi:erc20Abi,functionName:'decimals'}),
  ])
  if(!same(bridge,whChain(t.chainId).bridge)||asset!==x.wrapper||tbtc!==t.address||!minter||paused||decimals!==18||
    remote!==universal(threshold[peer.chainId]?.gateway??zeroAddress)||reserve<minted||(source?minted<amount:minted+amount>cap))
    throw Error('Threshold 게이트웨이의 원본, 발행 한도 또는 반환 잔액을 확인하세요.')
}
async function checkSide(p:WhPair,source:boolean,amount:bigint,normalized:bigint) {
  const t=source?p.from:p.to, n=whChain(t.chainId), peer=whChain(source?p.to.chainId:p.from.chainId)
  const c=client(n.id), bridge={address:getAddress(n.bridge),abi:whAbi}, core={address:getAddress(n.core),abi:whAbi}
  const native=t.address===zeroAddress, token=native?getAddress(n.weth):p.threshold&&threshold[n.id]?threshold[n.id].wrapper:t.address
  const local=n.wid===p.wid
  const [id,wid,evm,fork,origin,coreId,other,decimals,wrapped,weth,fee]=await Promise.all([
    c.getChainId(),c.readContract({...bridge,functionName:'chainId'}),
    c.readContract({...bridge,functionName:'evmChainId'}),c.readContract({...bridge,functionName:'isFork'}),
    c.readContract({...bridge,functionName:'wormhole'}),c.readContract({...core,functionName:'chainId'}),
    c.readContract({...bridge,functionName:'bridgeContracts',args:[peer.wid]}),
    c.readContract({address:token,abi:erc20Abi,functionName:'decimals'}),
    c.readContract({...bridge,functionName:'isWrappedAsset',args:[token]}),
    native?c.readContract({...bridge,functionName:'WETH'}):token,
    source?c.readContract({...core,functionName:'messageFee'}):0n,
  ])
  if(id!==n.id || evm!==BigInt(id) || fork || wid!==n.wid || coreId!==wid || !same(origin,n.core) ||
    !same(other,universal(peer.bridge)) || decimals!==t.decimals || wrapped===local || !same(weth,token))
    throw Error(n.name+'의 Wormhole 계약, 상대 체인 또는 토큰 단위가 다릅니다.')
  if(local) {
    if(!same(universal(token),p.asset))throw Error('원본 토큰 주소가 다릅니다.')
    const outstanding=await c.readContract({...bridge,functionName:'outstandingBridged',args:[token]})
    if(source && outstanding+normalized>max)throw Error('Wormhole 원본 토큰의 총 전송 한도를 초과합니다.')
    if(!source && (outstanding<normalized || await c.readContract({address:token,abi:erc20Abi,functionName:'balanceOf',args:[bridge.address]})<amount))
      throw Error('도착 브릿지의 원본 토큰 보유량 또는 반환 가능 잔액이 부족합니다.')
  } else {
    const [mapped,chain,asset]=await Promise.all([
      c.readContract({...bridge,functionName:'wrappedAsset',args:[p.wid,p.asset]}),
      c.readContract({address:token,abi:whAbi,functionName:'chainId'}),
      c.readContract({address:token,abi:whAbi,functionName:'nativeContract'}),
    ])
    if(!same(mapped,token)||chain!==p.wid||!same(asset,p.asset))throw Error(n.name+'의 래핑 토큰 원본을 확인할 수 없습니다.')
  }
  return fee
}

// The nonce is application metadata. The Core sequence uniquely identifies each message.
export function whCall(i:Intent,fee:bigint):Call {
  const {p,account,amount}=whIntent(i)
  if(fee<0n)throw Error('메시지 수수료가 올바르지 않습니다.')
  if(p.threshold){
    const a=threshold[p.from.chainId],b=threshold[p.to.chainId],wid=whChain(p.to.chainId).wid
    const data=a?encodeFunctionData({abi:whAbi,functionName:'sendTbtc',args:[amount,wid,universal(account),0n,0]}):
      encodeFunctionData({abi:whAbi,functionName:'transferTokensWithPayload',args:[p.from.address,amount,wid,universal(b.gateway),0,universal(account)]})
    return {to:a?.gateway??getAddress(whChain(p.from.chainId).bridge),value:fee,data}
  }
  const args=[whChain(p.to.chainId).wid,universal(account),0n,0] as const
  const native=p.from.address===zeroAddress
  const data=native ? encodeFunctionData({abi:whAbi,functionName:'wrapAndTransferETH',args}) :
    encodeFunctionData({abi:whAbi,functionName:'transferTokens',args:[p.from.address,amount,...args]})
  return {to:getAddress(whChain(p.from.chainId).bridge),value:fee+(native?amount:0n),data}
}
function messageCost(id:number,fee:bigint) {
  const n=network(id)
  return formatUnits(fee,n.decimals)+' '+n.symbol
}
export async function whQuote(i:Intent):Promise<Quote> {
  const {p,amount,normalized}=whIntent(i)
  const [fee]=await Promise.all([checkSide(p,true,amount,normalized),checkSide(p,false,amount,normalized),
    checkThreshold(p,true,amount),checkThreshold(p,false,amount)])
  const expected=formatUnits(amount,p.to.decimals)
  return {i,amount,call:whCall(i,fee),time:Date.now(),tool:wtt,label:p.threshold?'Threshold · tBTC':'Wormhole · WTT',seconds:0,expected,minimum:expected,
    fees:[{name:'메시지',cost:messageCost(p.from.chainId,fee),included:false}],gas:[]}
}
export function verifyWh(q:Quote) {
  const {p,amount}=whIntent(q.i),fee=q.call.value-(p.from.address===zeroAddress?amount:0n)
  if(q.tool!==wtt||q.amount!==amount||q.spender!==undefined||q.ticket!==undefined||
    q.expected!==formatUnits(amount,p.to.decimals)||q.minimum!==q.expected||
    q.fees.length!==1||q.fees[0].cost!==messageCost(p.from.chainId,fee)||
    fingerprint(whCall(q.i,fee))!==fingerprint(q.call))throw Error('Wormhole 전송 내용과 검토한 경로가 다릅니다.')
}
export async function recheckWh(q:Quote) {
  verifyWh(q)
  const fresh=await whQuote(q.i)
  if(fingerprint(q.call)!==fingerprint(fresh.call))throw Error('Wormhole 수수료가 바뀌었습니다. 다시 확인하세요.')
}
