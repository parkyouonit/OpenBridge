import {
  decodeAbiParameters, fromRlp, getAddress, keccak256, pad, parseAbi, parseAbiParameters, parseEventLogs,
  toHex, toRlp, zeroHash, type Hex,
} from 'viem'
import type { Source, Step } from './officialProgress'
import { enc } from './officialBridge'
import { posChild, posManager } from './officialTokenEngine'
import { client } from './liEngine'
import { same } from './liCatalog'

const sender='0x28e4f3a7f651294b9564800b2d01f35189a5bfbe'
const receiver='0x0000000000000000000000000000000000001001'
const abi=parseAbi([
  'event StateSynced(uint256 indexed id,address indexed contractAddress,bytes data)',
  'event StateCommitted(uint256 indexed stateId,bool success)',
  'function lastStateId() view returns(uint256)',
])
const transfer=keccak256(toHex('Transfer(address,address,uint256)'))
function verify(ok:unknown):asserts ok {
  if(!ok)throw Error('Polygon PoS 증명과 원래 전송 내역이 다릅니다.')
}
async function synced(s:Source):Promise<Step>{
  const events=parseEventLogs({abi,eventName:'StateSynced',logs:s.receipt.logs}).filter(l=>
    same(l.address,sender)&&same(l.args.contractAddress,posChild))
  verify(events.length===1)
  const {id,data}=events[0].args
  const [kind,payload]=decodeAbiParameters(parseAbiParameters('bytes32,bytes'),data)
  const [owner,root,amount]=decodeAbiParameters(parseAbiParameters('address,address,bytes'),payload)
  verify(kind===keccak256(toHex('DEPOSIT'))&&owner===s.owner&&root===s.pair.one.address&&amount===toHex(s.amount,{size:32}))
  const c=client(137)
  const state=(blockNumber:bigint)=>c.readContract({address:receiver,abi,functionName:'lastStateId',blockNumber})
  let end=await c.getBlockNumber()
  const pending={note:'Ethereum 입금 확인 · Polygon에서 상태 동기화를 기다리고 있습니다.'}
  if(await state(end)<id)return pending
  // Use the state ID to locate the exact block even for older deposits.
  let start=end-4096n,span=4096n
  while(start>0n&&await state(start)>=id){
    end=start
    span*=2n
    start=end>span?end-span:0n
  }
  while(end-start>4096n){
    const mid=(end+start)/2n
    if(await state(mid)>=id)end=mid
    else start=mid
  }
  const logs=await c.getLogs({address:receiver,event:abi[1],args:{stateId:id},fromBlock:start,toBlock:end,strict:true})
  if(!logs.length)return pending
  verify(logs.length===1)
  if(!logs[0].args.success)return {note:'Polygon 동기화가 실패했습니다. 재입금하지 말고 출발 거래를 확인하세요.'}
  return {note:'도착 완료',arrived:logs[0].transactionHash}
}
const num=(raw:Hex)=>raw==='0x'?0n:BigInt(raw)
export function verifyExit(raw:Hex,s:Source){
  // Bind the proof service's payload to the already verified withdrawal.
  // RootChainManager verifies the checkpoint and Merkle proofs in eth_call and again on chain.
  const args=fromRlp(raw,'hex')
  verify(Array.isArray(args)&&args.length===10&&args.every(t=>typeof t==='string'))
  const [header,,height,,,,receipt,,path,index]=args as Hex[]
  const tx=s.receipt.transactionIndex
  verify(num(header)>0n&&num(height)===s.receipt.blockNumber&&path==='0x00'+toRlp(tx?toHex(tx):'0x').slice(2))
  const offset=Number(num(index)),original=s.receipt.logs[offset]
  const typed=parseInt(receipt.slice(2,4),16)<128
  const value=fromRlp(typed?('0x'+receipt.slice(4)) as Hex:receipt,'hex')
  verify(Array.isArray(value)&&value[0]==='0x01'&&Array.isArray(value[3]))
  const log=value[3][offset]
  verify(Array.isArray(log)&&log.length===3&&Array.isArray(log[1])&&original)
  const [token,topics,data]=log
  verify(same(token,s.pair.two.address)&&same(token,original.address)&&Array.isArray(topics)&&topics.length===3&&
    topics[0]===transfer&&topics[1]===pad(s.owner).toLowerCase()&&topics[2]===zeroHash&&
    topics.every((t,i)=>t===original.topics[i])&&data===toHex(s.amount,{size:32})&&data===original.data)
}
export async function polygonStep(s:Source):Promise<Step>{
  if(s.deposit)return synced(s)
  const waiting={note:'Polygon 출금 확인 · Ethereum 체크포인트 또는 출금 증명을 기다리고 있습니다.'}
  const res=await fetch('https://proof-generator.polygon.technology/api/v1/matic/exit-payload/'+s.hash+'?eventSignature='+transfer,
    {credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)})
  if(!res.ok)return waiting
  const raw=(await res.json())?.result
  if(!raw)return waiting
  verify(typeof raw==='string'&&raw.length<=600000&&/^0x([a-f0-9]{2})+$/i.test(raw))
  verifyExit(raw as Hex,s)
  const call={to:posManager,value:0n,data:enc('exit(bytes)',[raw])}
  try{await client(1).call({account:getAddress(s.owner),...call})}
  catch(e){
    if(e instanceof Error&&/EXIT_ALREADY_PROCESSED/i.test(e.message))return {note:'이미 처리된 출금입니다. Ethereum 지갑에서 수령 기록을 확인하세요.'}
    throw e
  }
  return {note:'출금 증명 확인 · Ethereum에서 같은 주소로 수령합니다.',stage:'claim',call}
}
