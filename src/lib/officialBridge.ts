import {
  encodeFunctionData, encodeAbiParameters, keccak256, toHex, getAddress, parseAbi, zeroAddress, formatEther, type Address, type Hex,
} from 'viem'
import { requirePair, officialDirection } from './officialAssets'
import { opIds, opContracts } from './superchain'
export { officialIds } from './officialAssets'
import { quoteAsset,verifyAsset } from './officialTokenEngine'
import { native, network, same, type Token, type LiRecord } from './liCatalog'
import { client, rawAmount, fingerprint, type Call, type Intent, type Quote } from './liEngine'

// Ethereum pairs only. L1 & L2 endpoints from the network projects, never from a quote.
// Linea SDK, Arbitrum SDK networks, OP Superchain registry, Scroll deployments,
// ZKsync Bridgehub and Mantle v2 contracts-bedrock deployments/mantle-mainnet.
const addr=(s:string)=>getAddress(s.toLowerCase())
export const standard=addr('0x4200000000000000000000000000000000000010')
const arbSys=addr('0x0000000000000000000000000000000000000064')
export const mantleETH=addr('0xdEAddEaDdeadDEadDEADDEAddEADDEAddead1111')
export const scrollQueue=addr('0x56971da63A3C0205184FEF096E9ddFc7A8C2D18a')
export const scrollMessenger=[addr('0x6774Bcbd5ceCeF1336b5300fb5186a12DDD8b367'),addr('0x781e90f1c8Fc4611c9b7497C3B47F99Ef6969CbC')]
export const routers:Record<number,readonly [Address,Address]>={
  59144:[addr('0xd19d4B5d358258f05D7B411E21A1460D11B0876F'),addr('0x508Ca82Df566dCD1B0DE8296e70a96332cD644ec')],
  42161:[addr('0x4Dbd4fc535Ac27206064B68FfCf827b0A60BAB3f'),arbSys],
  42170:[addr('0xc4448b71118c9071Bcb9734A0EAc55D18A153949'),arbSys],
  ...Object.fromEntries(opIds.map(id=>[id,[opContracts(id).l1,standard] as const])),
  252:[addr('0x34C0bD5877A5Ee7099D0f5688D65F4bB9158BDE2'),standard],
  5000:[addr('0x95fC37A27a2f68e3A647CDc081F0A89bb47c3012'),standard],
  534352:[addr('0xF8B1378579659D8F7EE5f3C929c2f3E332E41Fd6'),addr('0x4C0926FF5252A435FD19e10ED15e5a249Ba19d79')],
  2741:[addr('0x303a465B659cBB0ab36eE643eA362c509EEb5213'),addr('0x000000000000000000000000000000000000800a')],
  324:[addr('0x303a465B659cBB0ab36eE643eA362c509EEb5213'),addr('0x000000000000000000000000000000000000800a')],
}
export const fraxtalPortal=addr('0x36cb65c1967A0Fb0EEE11569C51C2f2aA1Ca6f6D')
export const fraxtalOracle=addr('0x66CC916Ed5C6C2FA97014f7D1cD141528Ae171e4')
export const canonicalTool='native_bridge'
export const isOfficial=(r:{tool:string})=>r.tool===canonicalTool
export function canonicalId(from:number,to:number) {
  const id=from===1?to:to===1?from:0
  if(!officialDirection(from,to))throw Error('공식 경로는 이더리움과 지원 L2 사이에서만 이용할 수 있습니다.')
  return id
}
export function canonicalToken(chainId:number):Token {
  return chainId===5000 ? {chainId,address:mantleETH,decimals:18,name:'Mantle Bridged ETH',symbol:'ETH'} : native(network(chainId))
}
export function canonicalInfo(from:number,to:number) {
  const id=canonicalId(from,to)
  if(id===2741)return 'Abstract는 ETH 출금만 지원합니다. 출금한 뒤 증명이 준비되면 Ethereum에서 직접 수령하고 가스비를 냅니다.'
  if(id===252)return from===1?'도착한 뒤 Fraxtal에서 쓸 가스 토큰 FRAX를 확인하세요.':'출금 후 Ethereum에서 증명과 수령에 각각 서명이 필요합니다. 증명 후 약 7일 이상 걸립니다.'
  if(id===137)return from===1?'Polygon PoS의 상태 동기화 후 같은 지갑으로 토큰이 들어옵니다.':'출금 후 체크포인트를 기다린 뒤 Ethereum에서 수령 서명과 ETH 가스비가 필요합니다.'
  if(from===1)return id===59144?'중계 수수료에 자동 수령 비용이 포함됩니다. 중계가 늦어지면 Linea에서 직접 수령할 수 있습니다.':
    id===5000?'Mantle에서는 ETH 토큰으로 수령합니다. 이후 가스비는 MNT로 냅니다.':'공식 브릿지로 입금합니다. 출발 성공 후 도착까지 시간이 걸립니다.'
  if(opIds.includes(id)||id===5000)return '출금 후 이더리움에서 증명과 최종 수령에 각각 서명합니다. 대기 기간은 여러 날 걸릴 수 있습니다.'
  return '출금 후 확정까지 '+([42161,42170].includes(id)?'약 7일 이상':'수 시간에서 수일')+' 걸릴 수 있습니다. 이더리움에서 수령 서명과 ETH 가스비가 추가로 필요합니다.'
}
export const enc=(fn:string,args:readonly unknown[]=[]):Hex=>encodeFunctionData({
  abi:parseAbi(['function '+fn] as string[]),functionName:fn.split('(')[0],args,
})
export const read=async(chain:number,address:Address,fn:string,args:readonly unknown[]=[])=>
  client(chain).readContract({abi:parseAbi(['function '+fn]),address,functionName:fn.split('(')[0],args})
export function officialIntent(i:Intent) {
  const a=i.from.chainId,b=i.to.chainId,id=canonicalId(a,b)
  if(id===252)throw Error('Fraxtal은 등록된 토큰을 선택하세요.')
  if(id===137)throw Error('Polygon PoS는 등록된 토큰을 선택하세요.')
  for(const t of [i.from,i.to]){
    const known=canonicalToken(t.chainId)
    if(!same(known.address,t.address)||t.decimals!==known.decimals||t.symbol!==known.symbol)throw Error('공식 토큰 정보가 다릅니다.')
  }
  return {id,deposit:a===1,amount:rawAmount(i.amount,i.from),router:routers[id][a===1?0:1]}
}
export function buildCanonical(i:Intent,fee:bigint):Call {
  const {id,deposit,amount,router:to}=officialIntent(i)
  const account=i.account
  if(!account||same(account,zeroAddress))throw Error('출발 EVM 계정을 연결하세요.')
  if(fee<0n || (fee!==0n && !(id===59144 || (id===534352||id===324)&&deposit)))throw Error('경로 수수료가 올바르지 않습니다.')
  let data:Hex
  if(id===59144)data=enc('sendMessage(address,uint256,bytes)',[account,fee,'0x'])
  else if(id===42161||id===42170)data=deposit?enc('depositEth()'):enc('withdrawEth(address)',[account])
  else if(id===534352)data=enc((deposit?'depositETH':'withdrawETH')+'(address,uint256,uint256)',[account,amount,deposit?200000n:0n])
  else if(id===2741)data=enc('withdraw(address)',[account])
  else if(id===324)data=deposit?enc('requestL2TransactionDirect((uint256,uint256,address,uint256,bytes,uint256,uint256,bytes[],address))',
    [[324n,amount+fee,account,amount,'0x',500000n,800n,[],account]]):enc('withdraw(address)',[account])
  else if(id===5000)data=deposit?enc('depositETHTo(address,uint32,bytes)',[account,200000,'0x']):
    enc('withdrawTo(address,address,uint256,uint32,bytes)',[mantleETH,account,amount,200000,'0x'])
  else data=enc('bridgeETHTo(address,uint32,bytes)',[account,200000,'0x'])
  return {to,data,value:i.from.address===zeroAddress?amount+fee:fee}
}
async function lineaDepositFee(i:Intent,amount:bigint) {
  // Same claim simulation as Lineth SDK 1.1.0 ETH deposit. Only eth_estimateGas
  // sees the hypothetical incoming message. There is no state override on sends.
  const {computeMessageHash}=await import('@lfdt-lineth/sdk-viem')
  const account=i.account!,c=client(59144),[l1,l2]=routers[59144]
  const [nonce,block,priority]=await Promise.all([read(1,l1,'nextMessageNumber() view returns(uint256)') as Promise<bigint>,
    c.getBlock(),c.estimateMaxPriorityFeePerGas()])
  if(block.baseFeePerGas==null||priority<=0n)throw Error('Linea 중계 비용을 확인할 수 없습니다.')
  const hash=computeMessageHash({from:account,to:account,fee:0n,value:amount,nonce,calldata:'0x'})
  const slot=keccak256(encodeAbiParameters([{type:'bytes32'},{type:'uint256'}],[hash,176n]))
  const gas=await c.estimateGas({account,to:l2,data:enc('claimMessage(address,address,uint256,uint256,address,bytes,uint256)',
    [account,account,0n,amount,zeroAddress,'0x',nonce]),stateOverride:[{address:l2,stateDiff:[{slot,value:toHex(1n,{size:32})}]}]})
  return (gas+6000n)*(block.baseFeePerGas+priority)
}
async function feeFor(i:Intent) {
  const {id,deposit,router}=officialIntent(i)
  if(id===59144&&deposit)return lineaDepositFee(i,rawAmount(i.amount,i.from))
  if(id===59144&&!deposit)return BigInt(await read(id,router,'minimumFeeInWei() view returns(uint256)') as bigint)
  if(id===534352&&deposit) {
    const queue=await read(1,scrollMessenger[0],'messageQueueV2() view returns(address)')
    if(!same(queue,scrollQueue))throw Error('Scroll 수수료 계약이 변경되었습니다.')
    return BigInt(await read(1,scrollQueue,'estimateCrossDomainMessageFee(uint256) view returns(uint256)',[200000n]) as bigint)
  }
  if(id===324&&deposit){
    const base=await read(1,router,'baseToken(uint256) view returns(address)',[324n])
    if(!same(base,'0x0000000000000000000000000000000000000001'))throw Error('ZKsync 기본 토큰 확인 실패')
    // Reserve for L1 gas price movement. The refund recipient is always the sender.
    const price=(await client(1).getGasPrice())*2n
    return BigInt(await read(1,router,'l2TransactionBaseCost(uint256,uint256,uint256,uint256) view returns(uint256)',[324n,price,500000n,800n]) as bigint)
  }
  return 0n
}
export async function checkFraxtal(){
  const [l1,l2]=routers[252]
  const [remote,local,messenger,oracle,halted,haltedL2,token]=await Promise.all([
    read(1,l1,'otherBridge() view returns(address)'),read(252,l2,'otherBridge() view returns(address)'),
    read(1,l1,'messenger() view returns(address)'),read(1,fraxtalPortal,'l2Oracle() view returns(address)'),
    read(1,fraxtalPortal,'paused() view returns(bool)'),read(252,l2,'paused() view returns(bool)'),
    read(1,fraxtalPortal,'gasPayingToken() view returns(address,uint8)') as Promise<[Address,number]>,
  ])
  if(!same(remote,l2)||!same(local,l1)||!same(oracle,fraxtalOracle)||halted!==false||haltedL2!==false||
    token[1]!==18||!same(token[0],'0x3432B6A60D23Ca0dFCa7761B7ab56459D9C964D0')||
    !same(await read(1,getAddress(String(messenger)),'portal() view returns(address)'),fraxtalPortal))
    throw Error('Fraxtal의 공식 브릿지, 가스 토큰 또는 출금 증명 계약을 확인할 수 없습니다.')
}
export async function checkOpChain(id:number){
  const {l1,l2,portal,game}=opContracts(id)
  const [one,two,messenger,paused,current]=await Promise.all([
    read(1,l1,'otherBridge() view returns(address)'),
    read(id,l2,'otherBridge() view returns(address)'),
    read(1,l1,'messenger() view returns(address)'),
    read(1,portal,'paused() view returns(bool)'),
    read(1,portal,'disputeGameFactory() view returns(address)'),
  ])
  if(!same(one,l2)||!same(two,l1)||paused!==false||!same(current,game)||
    !same(await read(1,getAddress(String(messenger)),'portal() view returns(address)'),portal))
    throw Error('공식 브릿지 또는 출금 증명 계약이 변경되었거나 일시 중단되었습니다.')
}
export async function checkAbstractExit(){
  const [hub]=routers[2741]
  const [chain,layer,token,bridge]=await Promise.all([
    read(1,hub,'getZKChain(uint256) view returns(address)',[2741n]),
    read(1,hub,'settlementLayer(uint256) view returns(uint256)',[2741n]),
    read(1,hub,'baseToken(uint256) view returns(address)',[2741n]),
    read(1,hub,'sharedBridge() view returns(address)',[]),
  ])
  if(!same(chain,'0x2EDc71E9991A962c7FE172212d1aA9E50480fBb9')||layer!==1n||
    !same(token,'0x0000000000000000000000000000000000000001')||!same(bridge,'0x8829AD80E425C646DAB305381ff105169FeEcE56'))
    throw Error('Abstract 공식 출금 계약 또는 정산 체인이 변경됐습니다.')
}
export async function officialQuote(i:Intent):Promise<Quote>{
  const pair=requirePair(i.from,i.to)
  if(pair.id===2741)await checkAbstractExit()
  if(pair.id===252)await checkFraxtal()
  if(opIds.includes(pair.id))await checkOpChain(pair.id)
  if(pair.mode!=='eth')return quoteAsset(i)
  const {id,deposit,amount}=officialIntent(i)
  const account=i.account
  if(!account)throw Error('공식 브릿지 수수료와 수신 주소 확인을 위해 EVM 지갑을 먼저 연결하세요.')
  const [fee,l1,l2,fromCode,toCode,l1Id,l2Id]=await Promise.all([
    feeFor(i),client(1).getCode({address:routers[id][0]}),client(id).getCode({address:routers[id][1]}),
    client(i.from.chainId).getCode({address:account}),client(i.to.chainId).getCode({address:account}),
    client(1).getChainId(),client(id).getChainId(),
  ])
  if(l1Id!==1||l2Id!==id||!l1||l1==='0x'||!l2||l2==='0x')throw Error('체인 또는 공식 브릿지 계약을 확인할 수 없습니다.')
  if((fromCode&&fromCode!=='0x')||(toCode&&toCode!=='0x'))throw Error('주소 변환과 수신 실패 방지를 위해 양쪽 모두 일반 EVM 계정만 지원합니다.')
  if(fee<0n||((id===324||id===534352)&&deposit&&fee===0n))throw Error('공식 브릿지 수수료 확인 실패')
  const call=buildCanonical(i,fee)
  return {i,amount,call,time:Date.now(),tool:canonicalTool,label:network(id).name+' 공식 브릿지',
    seconds:0,expected:formatEther(amount),minimum:formatEther(amount),gas:[],
    fees:[{name:id===324&&deposit?'L2 실행 예치금':id===59144&&deposit?'Linea 중계 수수료':'공식 경로 비용',cost:formatEther(fee)+' ETH',included:false}]}
}
// Reconstruct every byte locally before a signature, even for a token approval.
export function verifyCanonical(q:Quote) {
  if(requirePair(q.i.from,q.i.to).mode!=='eth')return verifyAsset(q)
  if(q.spender!==undefined||q.ticket!==undefined)throw Error('ETH 승인 대상을 확인하세요.')
  const {amount}=officialIntent(q.i)
  const fee=q.call.value-(q.i.from.address===zeroAddress?amount:0n)
  if(!isOfficial(q)||amount!==q.amount||fingerprint(buildCanonical(q.i,fee))!==fingerprint(q.call)||
    q.fees.length!==1||q.fees[0].cost!==formatEther(fee)+' ETH')throw Error('공식 브릿지 거래가 변경되었습니다.')
}
export async function recheckCanonical(q:Quote) {
  verifyCanonical(q)
  const fresh=await officialQuote(q.i)
  if(fresh.spender!==q.spender||!same(fresh.call.to,q.call.to)||fresh.call.value>q.call.value||
    (!q.ticket&&![324,59144].includes(q.i.to.chainId)&&fingerprint(fresh.call)!==fingerprint(q.call)))throw Error('공식 수수료가 변경되었습니다. 다시 조회하세요.')
}
