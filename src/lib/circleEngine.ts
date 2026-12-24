import {
  createPublicClient, decodeFunctionData, decodeFunctionResult, encodeFunctionData, erc20Abi, fallback, getAddress,
  http, keccak256, pad, parseAbi, parseEventLogs, toHex, zeroAddress, zeroHash, type Address, type Hex,
} from 'viem'
import { circleChain, circleRoute, type Circle } from './circleCatalog'
import type { WalletProvider } from './wallet'
import type { ChzPair } from './chzTransfer'

const api='https://iris-api.circle.com/v2/'
const finality=2000
const abi=parseAbi([
  'function localDomain() view returns(uint32)','function version() view returns(uint32)',
  'function messageBodyVersion() view returns(uint32)','function paused() view returns(bool)',
  'function localMessageTransmitter() view returns(address)','function localMinter() view returns(address)',
  'function remoteTokenMessengers(uint32) view returns(bytes32)','function getLocalToken(uint32,bytes32) view returns(address)',
  'function burnLimitsPerMessage(address) view returns(uint256)','function getMinFeeAmount(uint256) view returns(uint256)',
  'function depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)',
  'function receiveMessage(bytes,bytes) returns(bool)','function usedNonces(bytes32) view returns(uint256)',
  'event MessageSent(bytes message)',
])
const word=(v:Address)=>pad(v,{size:32})
function assert(ok:unknown,reason='Circle 공식 계약과 전송 정보가 다릅니다.'):asserts ok{
  if(!ok)throw Error(reason)
}
function pairOf(p:ChzPair){
  const r=circleRoute(p.from,p.to)
  assert(r&&r.path===p.path&&r.from.circle&&r.to.circle)
  return {a:r.from.circle,b:r.to.circle}
}
const client=(n:Circle)=>createPublicClient({transport:fallback(circleChain(n).rpc.map(
  url=>http(url,{timeout:11000,retryCount:0})),{retryCount:0})})
async function iris(path:string){
  const r=await fetch(api+path,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',
    cache:'no-store',signal:AbortSignal.timeout(14000)})
  if(r.status===404)throw Error('Circle 확인 대기 중입니다. 잠시 후 다시 조회하세요.')
  assert(r.ok,'Circle 응답을 확인할 수 없습니다. 기존 거래의 수령 상태를 다시 조회하세요.')
  return r.json()
}
async function inspect(n:Circle,peer:Circle){
  const c=client(n),m={address:n.messenger,abi},t={address:n.transmitter,abi}
  const [id,[domain,version,body,paused,halt,tx,minter,remote,token,symbol,decimals]]=await Promise.all([
    c.getChainId(),c.multicall({multicallAddress:n.id===50?'0x0B1795ccA8E4eC4df02346a082df54D437F8D9aF':
      '0xcA11bde05977b3631167028862bE2a173976CA11',allowFailure:false,contracts:[
      {...t,functionName:'localDomain'},{...t,functionName:'version'},
      {...m,functionName:'messageBodyVersion'},{...t,functionName:'paused'},
      {address:n.minter,abi,functionName:'paused'},
      {...m,functionName:'localMessageTransmitter'},{...m,functionName:'localMinter'},
      {...m,functionName:'remoteTokenMessengers',args:[peer.domain]},
      {address:n.minter,abi,functionName:'getLocalToken',args:[peer.domain,word(peer.token)]},
      {address:n.token,abi:erc20Abi,functionName:'symbol'},
      {address:n.token,abi:erc20Abi,functionName:'decimals'},
    ]}),
  ])
  assert(id===n.id&&domain===n.domain&&version===1&&body===1&&!paused&&!halt&&tx===n.transmitter&&
    minter===n.minter&&remote.toLowerCase()===word(peer.messenger).toLowerCase()&&token===n.token&&symbol==='USDC'&&decimals===6)
  return c
}
export function burnData(a:Circle,b:Circle,recipient:Address,amount:bigint){
  assert(amount>0n&&amount<1n<<256n&&a.id!==b.id&&recipient!==zeroAddress&&
    ![b.transmitter,b.messenger,b.minter,b.token].includes(getAddress(recipient)))
  return encodeFunctionData({abi,functionName:'depositForBurn',
    args:[amount,b.domain,word(recipient),a.token,zeroHash,0n,finality]})
}
export async function circleRequest(p:ChzPair,recipient:Address,amount:bigint){
  const {a,b}=pairOf(p),c=client(a)
  const data=burnData(a,b,recipient,amount)
  const [,,fees,limit,minFee]=await Promise.all([
    inspect(a,b),inspect(b,a),iris('burn/USDC/fees/'+a.domain+'/'+b.domain),
    c.readContract({address:a.minter,abi,functionName:'burnLimitsPerMessage',args:[a.token]}),
    a.feeSwitch?c.readContract({address:a.messenger,abi,functionName:'getMinFeeAmount',args:[amount]}):0n,
  ])
  assert(amount<=limit,'Circle의 현재 1회 전송 한도를 초과했습니다.')
  assert(Array.isArray(fees)&&fees.some(x=>x?.finalityThreshold===finality&&x.minimumFee===0)&&minFee===0n,
    '수수료가 0인 표준 전송 조건을 확인할 수 없습니다. 현재 경로는 중지됩니다.')
  return {to:a.messenger,value:0n,fee:0n,expected:amount,data}
}

// CCTP v2, no hook. The attestation may only fill the nonce, finality,
// fee and expiry fields. Standard transfers in this app cap the fee at zero.
export function checkMessage(message:Hex,a:Circle,b:Circle,sender:Address,recipient:Address,amount:bigint,signed:boolean){
  assert(/^0x[\da-f]{752}$/i.test(message),'확인되지 않은 Circle 메시지 형식입니다.')
  const hex=(offset:number,len=32)=>('0x'+message.slice(2+2*offset,2+2*(offset+len))) as Hex
  const raw=(offset:number,len=32)=>BigInt(hex(offset,len))
  const matches=(offset:number,addr:Address)=>hex(offset).toLowerCase()===word(addr).toLowerCase()
  assert(raw(0,4)===1n&&raw(4,4)===BigInt(a.domain)&&raw(8,4)===BigInt(b.domain)&&
    matches(44,a.messenger)&&matches(76,b.messenger)&&raw(108)===0n&&raw(140,4)===2000n&&
    raw(148,4)===1n&&matches(152,a.token)&&matches(184,recipient)&&raw(216)===amount&&matches(248,sender)&&
    raw(280)===0n&&raw(312)===0n,'Circle 메시지의 수령 주소, 자산, 수량 또는 수수료가 다릅니다.')
  if(signed)assert(raw(12)!==0n&&raw(144,4)>=2000n)
  else assert(raw(12)===0n&&raw(144,4)===0n)
  return hex(12)
}
export async function circleStatus(p:ChzPair,account:string,hash:string){
  const {a,b}=pairOf(p),source=client(a),owner=getAddress(account)
  assert(/^0x[\da-f]{64}$/i.test(hash),'출발 체인에서 제출한 전송 거래 해시를 입력하세요.')
  const input={hash:hash as Hex}
  const [tx,receipt,id]=await Promise.all([source.getTransaction(input),source.getTransactionReceipt(input),source.getChainId()])
  assert(id===a.id&&receipt.status==='success'&&tx.hash===receipt.transactionHash&&tx.hash.toLowerCase()===hash.toLowerCase()&&
    getAddress(tx.from)===owner&&tx.to&&getAddress(tx.to)===a.messenger&&tx.value===0n,'현재 지갑이 이 경로로 직접 전송한 거래가 아닙니다.')
  const decoded=decodeFunctionData({abi,data:tx.input})
  assert(decoded.functionName==='depositForBurn')
  const [amount,,mint]=decoded.args
  const recipient=getAddress('0x'+mint.slice(-40))
  assert(tx.input.toLowerCase()===burnData(a,b,recipient,amount).toLowerCase())
  const logs=parseEventLogs({abi,eventName:'MessageSent',logs:receipt.logs.filter(l=>getAddress(l.address)===a.transmitter)})
  assert(logs.length===1)
  checkMessage(logs[0].args.message,a,b,owner,recipient,amount,false)
  const result=await iris('messages/'+a.domain+'?transactionHash='+hash)
  assert(Array.isArray(result?.messages)&&result.messages.length===1&&result.messages[0]?.status==='complete',
    'Circle 확인 대기 중입니다. 같은 전송을 다시 보내지 말고 잠시 후 조회하세요.')
  const {message,attestation}=result.messages[0] as {message:Hex;attestation:Hex}
  const nonce=checkMessage(message,a,b,owner,recipient,amount,true)
  assert(/^0x(?:[a-f0-9]{130}){1,20}$/i.test(attestation))
  const d=await inspect(b,a)
  const used=await d.readContract({address:b.transmitter,abi,functionName:'usedNonces',args:[nonce]})
  const data=encodeFunctionData({abi,functionName:'receiveMessage',args:[message,attestation]})
  const txClaim={account:owner,to:b.transmitter,data,value:0n}
  const base={hash,owner,recipient,amount,chain:b.id,digest:keccak256(data),time:Date.now(),tx:txClaim}
  if(used!==0n)return {...base,done:true,gas:0n}
  const [sim,units,price,balance]=await Promise.all([
    d.call(txClaim),d.estimateGas(txClaim),d.getGasPrice(),d.getBalance({address:owner}),
  ])
  assert(sim.data&&decodeFunctionResult({abi,functionName:'receiveMessage',data:sim.data}),
    'Circle 서명과 수령 시뮬레이션을 확인하지 못했습니다.')
  const gas=(units*price*12n+9n)/10n
  assert(gas&&balance>=gas,'도착 체인의 '+circleChain(b).gas+' 가스비 잔액을 확인하세요.')
  return {...base,done:false,gas}
}
export type Claim=Awaited<ReturnType<typeof circleStatus>>
export async function receiveCircle(p:ChzPair,q:Claim,wallet:WalletProvider,before:()=>void){
  const current=await circleStatus(p,q.owner,q.hash)
  const [accounts,id]=await Promise.all([wallet.request({method:'eth_accounts'}),wallet.request({method:'eth_chainId'})])
  assert(!current.done&&!q.done&&current.digest===q.digest&&current.owner===q.owner&&q.chain===current.chain&&
    q.amount===current.amount&&q.recipient===current.recipient&&Date.now()-q.time<=90000&&Date.now()>=q.time&&
    current.gas<=q.gas*110n/100n&&Array.isArray(accounts)&&getAddress(accounts[0])===q.owner&&Number(id)===q.chain,
    '지갑 또는 수령 조건이 달라졌습니다. 다시 확인하세요.')
  before()
  const hash=await wallet.request({method:'eth_sendTransaction',params:[{from:q.owner,to:current.tx.to,
    value:'0x0',data:current.tx.data,chainId:toHex(q.chain)}]})
  assert(typeof hash==='string'&&/^0x[\da-f]{64}$/i.test(hash),'도착 체인의 지갑에서 수령 서명 결과를 확인하세요.')
  return hash
}
