import {
  bytesToHex, encodeFunctionData, encodePacked, formatUnits, getAddress, keccak256, parseEventLogs,
  zeroAddress, type Hex,
} from 'viem'
import { client, fingerprint, type Call, type Intent } from './liEngine'
import { same, type LiRecord } from './liCatalog'
import { deliveredToken, type Step } from './officialProgress'
import { isWtt, threshold, whChain, whPair } from './wormholeCatalog'
import { checkThreshold, whAbi, whCall, whIntent, universal } from './wormhole'

type Message={chain:number;emitter:Hex;sequence:bigint;consistency:number;payload:Hex}
export function whProof(vaa:Uint8Array,m:Message) {
  // VAA v1 has a 6-byte header and 66 bytes per guardian signature.
  // Only the timestamp precedes the body fields observed on the source chain.
  const body=vaa.subarray(6+66*vaa[5])
  const expected=encodePacked(['uint32','uint16','bytes32','uint64','uint8','bytes'],
    [0,m.chain,m.emitter,m.sequence,m.consistency,m.payload])
  if(vaa[0]!==1||!vaa[5]||!same(bytesToHex(body.subarray(4)),expected))
    throw Error('Wormhole 증명과 출발 메시지가 다릅니다. 수령을 중단했습니다.')
  return keccak256(keccak256(bytesToHex(body)))
}
async function signedMessage(m:Message) {
  const path=[m.chain,m.emitter.slice(2),m.sequence].join('/')
  const res=await fetch('https://api.wormholescan.io/api/v1/vaas/'+path,{
    signal:AbortSignal.timeout(15000),credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
  })
  if(res.status===404)return
  if(!res.ok)throw Error('Wormholescan에서 증명을 조회하지 못했습니다. 잠시 후 다시 확인하세요.')
  const raw=(await res.json())?.data?.vaa
  if(typeof raw!=='string'||!raw||raw.length>24000)throw Error('Wormhole 증명 형식을 확인할 수 없습니다.')
  return Uint8Array.from(atob(raw),ch=>ch.charCodeAt(0))
}
export async function whProgress(r:LiRecord,claim?:LiRecord):Promise<Step> {
  if(!isWtt(r)||r.source!=='success'||r.arrival!=='waiting'||r.kind!=='eth-send'||!same(r.sender,r.recipient)||
    !r.tx||!/^0x[0-9a-f]{64}$/i.test(r.tx))throw Error('Wormhole 출발 거래 기록을 확인하세요.')
  const a=whChain(r.fromChain), b=whChain(r.toChain), src=client(a.id), dst=client(b.id)
  let p
  try{p=whPair(a.id,b.id,r.token,r.receiveToken)}
  catch{p=await (await import('./whEvmSync')).recoverWh(a.id,b.id,r.token,r.receiveToken)}
  const i:Intent={from:p.from,to:p.to,account:getAddress(r.sender),amount:r.amount,order:'RECOMMENDED'}
  const {account,amount,normalized}=whIntent(i), hash=r.tx as Hex
  const [chain,other,tx,receipt]=await Promise.all([src.getChainId(),dst.getChainId(),
    src.getTransaction({hash}),src.getTransactionReceipt({hash})])
  if(chain!==a.id||other!==b.id||receipt.status!=='success'||!same(tx.hash,r.tx)||!same(receipt.transactionHash,r.tx)||
    tx.blockHash!==receipt.blockHash||!same(tx.from,account)||!tx.to||!same(tx.to,p.threshold?threshold[a.id]?.gateway??a.bridge:a.bridge)||
    fingerprint({to:tx.to,data:tx.input,value:tx.value})!==r.digest||
    fingerprint(whCall(i,tx.value-(p.from.address===zeroAddress?amount:0n)))!==r.digest)
    throw Error('출발 지갑 또는 실제 제출된 Wormhole 거래가 다릅니다.')
  const events=parseEventLogs({abi:whAbi,eventName:'LogMessagePublished',logs:receipt.logs})
    .filter(l=>same(l.address,a.core)&&same(l.args.sender,a.bridge))
  if(events.length!==1)throw Error('출발 Wormhole 메시지를 식별할 수 없습니다.')
  const {sequence,nonce,consistencyLevel,payload}=events[0].args
  // For fee-on-transfer originals WTT publishes the amount actually deposited.
  const sent=BigInt('0x'+payload.slice(4,68))
  const gateway=p.threshold&&threshold[b.id]
  const expected=gateway?encodePacked(['uint8','uint256','bytes32','uint16','bytes32','uint16','bytes32','bytes32'],
    [3,normalized,p.asset,p.wid,universal(gateway.gateway),b.wid,universal(threshold[a.id]?.gateway??account),universal(account)]):
    encodePacked(['uint8','uint256','bytes32','uint16','bytes32','uint16','uint256'],[1,sent,p.asset,p.wid,universal(account),b.wid,0n])
  if(nonce!==0 || sent<=0n || sent>normalized || (sent!==normalized && (a.wid!==p.wid||p.from.address===zeroAddress)) ||
    !same(payload,expected))
    throw Error('메시지에 기록된 토큰·수량·도착 주소가 다릅니다.')
  const actual=sent*(amount/normalized)
  const m={chain:a.wid,emitter:universal(a.bridge),sequence,consistency:consistencyLevel,payload}
  const address=getAddress(b.bridge)
  if(claim?.tx && claim.source==='success' && claim.tool==='wh_claim_'+r.id && claim.fromChain===b.id && same(claim.sender,account)) {
    const result=await dst.getTransactionReceipt({hash:claim.tx as Hex})
    const redeemed=parseEventLogs({abi:whAbi,eventName:'TransferRedeemed',logs:result.logs}).some(l=>
      same(l.address,address)&&l.args.emitterChainId===a.wid&&same(l.args.emitterAddress,m.emitter)&&l.args.sequence===sequence)
    if(result.status==='success'&&same(result.transactionHash,claim.tx)&&redeemed&&deliveredToken(result,p.to.address,account,actual))
      return {note:'도착 완료',arrived:result.transactionHash}
    return {note:'수령 거래가 있으나 메시지·토큰 입금을 확인할 수 없습니다. 도착 거래를 확인하세요.'}
  }
  const vaa=await signedMessage(m)
  if(!vaa)return {note:'출발 성공 · Guardian 서명 대기 중입니다. 잠시 후 다시 확인하세요.'}
  const digest=whProof(vaa,m)
  if(await dst.readContract({address,abi:whAbi,functionName:'isTransferCompleted',args:[digest]}))
    return {note:'이미 처리된 메시지입니다. 도착 지갑의 거래와 토큰 입금을 확인하세요.'}
  // The pinned destination contract verifies the guardian signatures. Simulate
  // this exact call before offering a review and once again before signing.
  if(gateway)await checkThreshold(p,false,actual)
  const call:Call={to:gateway?gateway.gateway:address,value:0n,
    data:encodeFunctionData({abi:whAbi,functionName:gateway?'receiveTbtc':'completeTransfer',args:[bytesToHex(vaa)]})}
  await dst.call({account,...call})
  return {note:'메시지 '+sequence+' · 수령 예정 '+formatUnits(actual,p.to.decimals)+' '+p.to.symbol+
    (actual===amount?'':' · 토큰 자체 수수료가 차감됐습니다.'),stage:'claim',call}
}
