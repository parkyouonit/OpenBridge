import {
  createPublicClient, custom, decodeAbiParameters, fallback, http, getAddress, concat, keccak256, parseAbi, parseEventLogs,
  parseUnits, parseAbiParameters, toFunctionSelector, toHex, toRlp, zeroAddress, type Hex, type Address, type TransactionReceipt,
} from 'viem'
import { pairByAddress, type Pair } from './officialAssets'
import { assetCall, ticketFromData, lineaTokens, zkRouter } from './officialTokenEngine'
import { mainnet, linea, abstract, zkSync as networkZk } from 'viem/chains'
import { opChain, opContracts, opIds, proofTarget } from './superchain'
import { buildCanonical, canonicalId, canonicalToken, enc, isOfficial, read, fraxtalOracle, fraxtalPortal, checkFraxtal, routers, scrollMessenger } from './officialBridge'
import { client, fingerprint, type Call } from './liEngine'
import { same, network, type LiRecord } from './liCatalog'

export type Step = { note:string; stage?:'claim'|'prove'; call?:Call; arrived?:Hex; failed?:boolean }
export type Source = {owner:Address; id:number; deposit:boolean; amount:bigint; hash:Hex; receipt:TransactionReceipt; record:LiRecord; pair:Pair}
const waiting:Step={note:'체인 확정 또는 중계 대기 중입니다. 시간이 지난 후 다시 확인하세요.'}
const finished:Step={note:'처리된 메시지입니다. 도착 거래 영수증 확인 중입니다.'}
const proofStep=(to:Address,data:Hex,stage:'claim'|'prove'='claim'):Step=>({stage,call:{to,data,value:0n},
  note:stage==='prove'?'출금 증명 제출 가능 · 증명 후 확정 기간을 기다립니다.':'수령 가능 · 원래 주소로 수령합니다.'})
const check=(value:unknown)=>{if(!value)throw Error('공식 브릿지 메시지와 원래 거래가 일치하지 않습니다.')}
function event(receipt:TransactionReceipt,address:Address,sig:string){
  const matches=parseEventLogs({abi:parseAbi(['event '+sig] as string[]),logs:receipt.logs.filter(l=>same(l.address,address)),strict:true})
  check(matches.length===1)
  return matches[0].args as Record<string,any>
}
async function source(r:LiRecord):Promise<Source> {
  const id=canonicalId(r.fromChain,r.toChain),deposit=r.fromChain===1,c=client(r.fromChain)
  const owner=getAddress(r.sender),hash=r.tx as Hex
  let pair=pairByAddress(r.fromChain,r.toChain,r.token,r.receiveToken)
  check(isOfficial(r)&&r.source==='success'&&r.kind==='eth-send'&&r.arrival==='waiting'&&same(owner,r.recipient)&&
    /^0x[0-9a-f]{64}$/i.test(hash)&&r.receiveToken)
  if(!pair)pair=await (await import('./officialSync')).recoverOfficial(id,deposit?r.token:r.receiveToken,deposit?r.receiveToken:r.token)
  const amount=parseUnits(r.amount,pair.one.decimals)
  const [chain,other,tx,receipt]=await Promise.all([c.getChainId(),client(r.toChain).getChainId(),c.getTransaction({hash}),c.getTransactionReceipt({hash})])
  const fee=tx.value-(same(r.token,zeroAddress)?amount:0n)
  const call=pair.mode==='eth'?buildCanonical({account:owner,from:canonicalToken(r.fromChain),to:canonicalToken(r.toChain),amount:r.amount,order:'RECOMMENDED'},fee):
    assetCall(pair,deposit,owner,amount,fee,pair.mode==='arb'&&deposit?ticketFromData(tx.input):undefined)
  check(chain===r.fromChain&&other===r.toChain&&same(tx.from,owner)&&same(tx.to,call.to)&&same(tx.input,call.data)&&
    same(tx.hash,hash)&&tx.blockHash===receipt.blockHash&&receipt.status==='success'&&fingerprint(call)===r.digest)
  return {owner,id,deposit,amount,hash,receipt,record:r,pair}
}
async function arrival(id:number,hash:Hex,validate?:(r:TransactionReceipt)=>boolean):Promise<Step> {
  const receipt=await client(id).getTransactionReceipt({hash})
  if(!same(hash,receipt.transactionHash))throw Error('도착 해시가 다릅니다.')
  if(receipt.status!=='success'||(validate&&!validate(receipt)))return {note:'중계 거래의 수령 성공을 확인하지 못했습니다. 새 전송을 하지 마세요.'}
  return {arrived:hash,note:'도착 완료'}
}
const typed=(id:number)=>createPublicClient({chain:id===1?mainnet:id===59144?linea:opChain(id),
  transport:fallback(network(id).rpc.map(url=>http(url,{timeout:12500,retryCount:0})),{retryCount:0})})
async function lineaClaimed(id:number,address:Address,hash:Hex,sourceTime:number):Promise<Step>{
  const c=client(id)
  const tip=await c.getBlock()
  const interval=id===1?12:2
  const age=Math.max(0,Number(tip.timestamp)-Math.floor(sourceTime/1000))
  const approx=tip.number-BigInt(Math.ceil(age/interval))
  // Scan only a bounded range, using a message-specific topic.
  const span=1800n,start=approx>300n?approx-300n:0n
  const first=tip.number>span?tip.number-span:0n
  for(const fromBlock of new Set([first,start,start+span,start+span*2n])){
    if(fromBlock>tip.number)continue
    const hits=await c.getLogs({address,fromBlock,toBlock:fromBlock+span<tip.number?fromBlock+span:tip.number,
      event:parseAbi(['event MessageClaimed(bytes32 indexed messageHash)'])[0],args:{messageHash:hash}})
    if(hits.length===1&&hits[0].transactionHash)return arrival(id,hits[0].transactionHash)
  }
  return finished
}
async function lineaStep(s:Source):Promise<Step>{
  const sdk=await import('@lfdt-lineth/sdk-viem')
  const [l1,l2]=routers[s.id],c1=typed(1),c2=typed(59144)
  const [m]=await sdk.getMessagesByTransactionHash(s.deposit?c1:c2,{transactionHash:s.hash,messageServiceAddress:s.deposit?l1:l2})
  check(m)
  if(s.pair.mode==='eth')check(same(m.from,s.owner)&&same(m.to,s.owner)&&m.value===s.amount&&m.calldata==='0x')
  else {
    check(same(m.from,lineaTokens[s.deposit?0:1])&&same(m.to,lineaTokens[s.deposit?1:0])&&m.value===0n&&
      m.calldata.startsWith(toFunctionSelector('completeBridging(address,uint256,address,uint256,bytes)')))
    const [token,amount,owner,origin]=decodeAbiParameters(parseAbiParameters('address,uint256,address,uint256,bytes'),('0x'+m.calldata.slice(10)) as Hex)
    const native=s.pair.mode==='lineaNative'
    check(same(token,native?s.pair.two.address:s.pair.one.address)&&amount===s.amount&&same(owner,s.owner)&&origin===(native?59144n:1n))
  }
  if(s.deposit) {
    const status=await sdk.getL1ToL2MessageStatus(c2,{messageHash:m.messageHash,l2MessageServiceAddress:l2})
    if(status==='CLAIMED')return lineaClaimed(59144,l2,m.messageHash,s.record.time)
    if(status!=='CLAIMABLE')return waiting
    return proofStep(l2,enc('claimMessage(address,address,uint256,uint256,address,bytes,uint256)',
      [m.from,m.to,m.fee,m.value,s.owner,m.calldata,m.nonce]))
  }
  if(await read(1,l1,'isMessageClaimed(uint256) view returns(bool)',[m.nonce]))return finished
  if(BigInt(await read(1,l1,'currentL2BlockNumber() view returns(uint256)') as bigint)<s.receipt.blockNumber)return waiting
  const proof=await sdk.getMessageProof(c1,{messageHash:m.messageHash,l2Client:c2,lineaRollupAddress:l1,l2MessageServiceAddress:l2,
    l2LogsBlockRange:{fromBlock:s.receipt.blockNumber,toBlock:s.receipt.blockNumber}})
  return proofStep(l1,enc('claimMessageWithProof((bytes32[],uint256,uint32,address,address,uint256,uint256,address,bytes32,bytes))',
    [[proof.proof,m.nonce,proof.leafIndex,m.from,m.to,m.fee,m.value,s.owner,proof.root,m.calldata]]))
}
const arbRollups:Record<number,Address[]>={
  42161:['0x8315177aB297bA92A06054cE80a67Ed4DBd7ed3a','0x0B9857ae2D4A3DBe74ffE1d7DF045bb7F96E4840'],
  42170:['0xC1Ebd02f738644983b6C4B2d440b8e77DdE276Bd','0xD4B80C3D7240325D18E645B49e6535A3Bf95cc58'],
}
export function ticketHash(id:number,msg:{messageIndex:bigint;sender:Address;baseFeeL1:bigint},data:Hex,child:Address){
  const [dest,value,paid,sub,refund,callRefund,units,price,size]=decodeAbiParameters(
    parseAbiParameters('address,uint256,uint256,uint256,address,address,uint256,uint256,uint256'),data)
  check(same(dest,child)&&size>0n&&BigInt((data.length-2)/2)===288n+size)
  const n=(x:bigint)=>x===0n?'0x' as const:toHex(x)
  return keccak256(concat(['0x69',toRlp([toHex(id),toHex(msg.messageIndex,{size:32}),msg.sender,n(msg.baseFeeL1),
    n(paid),n(price),n(units),dest,n(value),callRefund,n(sub),refund,('0x'+data.slice(578)) as Hex])]))
}
async function arbDeposit(s:Source,msg:Record<string,any>){
  const box=routers[s.id][0],c=client(s.id)
  check(msg.kind===9&&same(msg.inbox,box))
  const m=event(s.receipt,box,'InboxMessageDelivered(uint256 indexed messageNum,bytes data)')
  check(m.messageNum===msg.messageIndex&&same(keccak256(m.data),msg.messageDataHash))
  const id=ticketHash(s.id,{messageIndex:msg.messageIndex,sender:msg.sender,baseFeeL1:msg.baseFeeL1},m.data,s.pair.child!)
  const retry='0x000000000000000000000000000000000000006e'
  const creation=await c.getTransactionReceipt({hash:id})
  if(creation.status!=='success')return waiting
  const scheduled=keccak256(toHex('RedeemScheduled(bytes32,bytes32,uint64,uint64,address,uint256,uint256)'))
  const redemption=creation.logs.find(l=>same(l.address,retry)&&same(l.topics[0],scheduled)&&same(l.topics[1],id))?.topics[2]
  if(redemption){
    const receipt=await c.getTransactionReceipt({hash:redemption})
    if(receipt.status==='success')return arrival(s.id,redemption)
  }
  return {note:'Arbitrum 중계 수령 확인이 필요합니다. 원래 거래를 확인하세요. 새 전송을 시작하지 마세요.'}
}

async function arbStep(s:Source):Promise<Step>{
  const [bridge,outbox]=arbRollups[s.id]
  if(s.deposit){
    const msg=event(s.receipt,bridge,'MessageDelivered(uint256 indexed messageIndex,bytes32 indexed beforeInboxAcc,address inbox,uint8 kind,address sender,bytes32 messageDataHash,uint256 baseFeeL1,uint64 timestamp)')
    if(s.pair.mode==='arb')return arbDeposit(s,msg)
    check(msg.kind===12&&same(msg.inbox,routers[s.id][0]))
    const id=keccak256(concat(['0x64',toRlp([toHex(s.id),toHex(msg.messageIndex,{size:32}),msg.sender,s.owner,toHex(s.amount)])]))
    return arrival(s.id,id)
  }
  const m=event(s.receipt,routers[s.id][1],'L2ToL1Tx(address caller,address indexed destination,uint256 indexed hash,uint256 indexed position,uint256 arbBlockNum,uint256 ethBlockNum,uint256 timestamp,uint256 callvalue,bytes data)')
  check(s.pair.mode==='eth'?same(m.caller,s.owner)&&same(m.destination,s.owner)&&m.callvalue===s.amount&&m.data==='0x':
    same(m.caller,s.pair.child)&&same(m.destination,s.pair.parent)&&m.data!=='0x'&&(m.callvalue===0n||m.callvalue===s.amount))
  if(await read(1,outbox,'isSpent(uint256) view returns(bool)',[m.position]))return finished
  const c=client(1),height=await c.getBlockNumber()
  const roots=await c.getLogs({address:outbox,fromBlock:height-1800n,toBlock:height,
    event:parseAbi(['event SendRootUpdated(bytes32 indexed outputRoot,bytes32 indexed l2BlockHash)'])[0]})
  const last=roots.at(-1)?.args
  if(!last?.l2BlockHash)return waiting
  const b=await client(s.id).request({method:'eth_getBlockByHash',params:[last.l2BlockHash,false]}) as unknown as {sendCount:Hex;sendRoot:Hex}
  if(BigInt(b.sendCount)<=m.position)return waiting
  check(same(b.sendRoot,last.outputRoot))
  const [,root,proof]=await read(s.id,'0x00000000000000000000000000000000000000c8',
    'constructOutboxProof(uint64,uint64) view returns(bytes32,bytes32,bytes32[])',[BigInt(b.sendCount),m.position]) as [Hex,Hex,Hex[]]
  check(same(root,last.outputRoot))
  return proofStep(outbox,enc('executeTransaction(bytes32[],uint256,address,address,uint256,uint256,uint256,uint256,bytes)',
    [proof,m.position,m.caller,m.destination,m.arbBlockNum,m.ethBlockNum,m.timestamp,m.callvalue,m.data]))
}

async function scrollStep(s:Source):Promise<Step>{
  const m=event(s.receipt,scrollMessenger[s.deposit?0:1],'SentMessage(address indexed sender,address indexed target,uint256 value,uint256 messageNonce,uint256 gasLimit,bytes message)')
  check(s.pair.mode==='eth'?m.value===s.amount:
    same(m.sender,s.deposit?s.pair.parent:s.pair.child)&&same(m.target,s.deposit?s.pair.child:s.pair.parent)&&(m.value===0n||m.value===s.amount))
  const id=keccak256(enc('relayMessage(address,address,uint256,uint256,bytes)',[m.sender,m.target,m.value,m.messageNonce,m.message]))
  const res=await fetch('https://mainnet-api-bridge-v2.scroll.io/api/txsbyhashes',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({txs:[s.hash]}),credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(12000)})
  if(!res.ok)throw Error('Scroll 증명 조회 실패')
  const item=(await res.json()).data?.results?.find((x:{hash:string})=>same(x.hash,s.hash))
  if(!item)return waiting
  check(same(item.message_hash,id))
  const dest=scrollMessenger[s.deposit?1:0]
  if(item.counterpart_chain_tx?.hash&&item.tx_status===2)
    return arrival(s.record.toChain,item.counterpart_chain_tx.hash,r=>r.logs.some(l=>same(l.address,dest)&&
      same(l.topics[0],keccak256(toHex('RelayedMessage(bytes32)')))&&same(l.topics[1],id)))
  if(s.deposit||!item.claim_info?.claimable)return waiting
  const p=item.claim_info.proof
  check(/^0x([a-f0-9]{64}){1,64}$/i.test(p.merkle_proof)&&/^\d+$/.test(p.batch_index))
  return proofStep(dest,enc('relayMessageWithProof(address,address,uint256,uint256,bytes,(uint256,bytes))',
    [m.sender,m.target,m.value,m.messageNonce,m.message,[BigInt(p.batch_index),p.merkle_proof]]))
}
async function zkStep(s:Source):Promise<Step>{
  const zk=await import('viem/zksync')
  const era='0x32400084C286CF3E17e7B677ea9583e60a000324'
  if(s.deposit)return arrival(324,zk.getL2HashFromPriorityOp(s.receipt,era))
  const chainId=BigInt(s.id)
  check(s.id===324||s.id===2741&&s.pair.mode==='eth')
  const l2=createPublicClient({chain:s.id===2741?abstract:networkZk,transport:http(network(s.id).rpc[0])})
  check(await l2.getChainId()===s.id)
  const {log,l1BatchTxId}=await zk.getWithdrawalLog(l2,{hash:s.hash,index:0})
  const {l2ToL1LogIndex}=await zk.getWithdrawalL2ToL1Log(l2,{hash:s.hash,index:0})
  if(log.l1BatchNumber==null||l1BatchTxId==null||l2ToL1LogIndex==null)return waiting
  const p=await zk.getLogProof(l2,{txHash:s.hash,index:l2ToL1LogIndex})
  if(!p)return waiting
  const sender='0x'+log.topics[1]!.slice(-40)
  const [message]=decodeAbiParameters([{type:'bytes'}],log.data)
  const dest='0xd7f9f54194c633f36ccd5f3da84ad4a1c38cb2cb'
  check(same(sender,s.pair.mode==='eth'?routers[s.id][1]:zkRouter)&&same(await read(1,'0x8829ad80e425c646dab305381ff105169feece56','L1_NULLIFIER() view returns(address)'),dest))
  if(await read(1,dest,'isWithdrawalFinalized(uint256,uint256,uint256) view returns(bool)',[chainId,BigInt(log.l1BatchNumber),BigInt(p.id)]))return finished
  return proofStep(dest,enc('finalizeDeposit((uint256,uint256,uint256,address,uint16,bytes,bytes32[]))',
    [[chainId,BigInt(log.l1BatchNumber),BigInt(p.id),sender,Number(l1BatchTxId),message,p.proof]]))
}
const portal:Record<number,Address>={...Object.fromEntries(opIds.map(id=>[id,opContracts(id).portal])),
  252:fraxtalPortal,
  5000:'0xc54cb22944f2be476e02decfcd7e3e7d3e15a8fb'}
function bridgeEvent(r:TransactionReceipt,s:Source) {
  const token=s.deposit?s.pair.two.address:s.pair.one.address
  if(s.pair.mode!=='eth'&&token!==zeroAddress)return deliveredToken(r,token,s.owner,s.amount)
  const addr=routers[s.id][s.deposit?1:0]
  const events=parseEventLogs({abi:parseAbi([
    'event ETHBridgeFinalized(address indexed from,address indexed to,uint256 amount,bytes extraData)',
    'event MNTBridgeFinalized(address indexed from,address indexed to,uint256 amount,bytes extraData)']),
    logs:r.logs.filter(l=>same(l.address,addr))})
  return events.some(l=>l.eventName===(s.pair.mode==='mnt'?'MNTBridgeFinalized':'ETHBridgeFinalized')&&same(l.args.to,s.owner)&&same(l.args.from,s.owner)&&l.args.amount===s.amount)
}
// MegaETH's game type 1337 reports a block number and serves withdrawal
// proofs on its own RPC method. The output must match the L1 game root.
const megaProofClient=()=>createPublicClient({chain:opChain(4326),transport:custom({
  request:({method,params}:{method:string;params?:unknown[]})=>{
    if(method==='eth_getProof'&&String(params?.[0]).toLowerCase()!=='0x4200000000000000000000000000000000000016')
      throw Error('출금 메시지 계약을 확인하세요.')
    return client(4326).transport.request({method:method==='eth_getProof'?'eth_getWithdrawalProof':method,params})
  },
},{retryCount:0})})
async function megaOutput(){
  const {portal,game}=opContracts(4326)
  const [type,current,count]=await Promise.all([
    read(1,portal,'respectedGameType() view returns(uint32)'),
    read(1,portal,'disputeGameFactory() view returns(address)'),
    read(1,game,'gameCount() view returns(uint256)') as Promise<bigint>,
  ])
  check(type===1337&&same(game,current)&&count>0n)
  const [g]=await read(1,game,
    'findLatestGames(uint32,uint256,uint256) view returns((uint256 index,bytes32 metadata,uint64 timestamp,bytes32 rootClaim,bytes extraData)[])',
    [1337,count-1n,1n]) as [{index:bigint;metadata:Hex;timestamp:bigint;rootClaim:Hex}]
  check(g&&g.index<count)
  const proxy=getAddress('0x'+g.metadata.slice(26))
  const [block,claim,status]=await Promise.all([
    read(1,proxy,'l2BlockNumber() view returns(uint256)') as Promise<bigint>,
    read(1,proxy,'rootClaim() view returns(bytes32)'),
    read(1,proxy,'status() view returns(uint8)'),
  ])
  check(block>0n&&same(claim,g.rootClaim)&&(status===0||status===2))
  return {outputRoot:g.rootClaim,outputIndex:g.index,l2BlockNumber:block,timestamp:g.timestamp}
}
async function opStep(s:Source):Promise<Step>{
  const op=await import('viem/op-stack'),dest=portal[s.id],mantle=s.id===5000
  if(s.deposit){
    const logs=s.receipt.logs.filter(l=>same(l.address,dest))
    if(!mantle){
      const hash=op.getL2TransactionHashes({logs})[0]
      if(s.pair.mode==='fraxGas'){
        const tx=await client(252).getTransaction({hash})
        check(s.id===252&&same(tx.to,s.owner)&&tx.value===s.amount&&tx.input==='0x')
        return arrival(252,hash)
      }
      return arrival(s.id,hash,r=>bridgeEvent(r,s))
    }
    // Mantle's deposit envelope also carries an MNT mint and a separate ETH value.
    const [l]=parseEventLogs({abi:parseAbi(['event TransactionDeposited(address indexed from,address indexed to,uint256 indexed version,bytes opaqueData)']),logs})
    const data=l.args.opaqueData
    const num=(start:number,len=32):Hex=>{const n=BigInt('0x'+data.slice(2+2*start,2+2*(start+len)));return n?toHex(n):'0x'}
    const sourceHash=op.getSourceHash({domain:'userDeposit',l1BlockHash:s.receipt.blockHash,l1LogIndex:l.logIndex})
    const hash=keccak256(concat(['0x7e',toRlp([sourceHash,l.args.from,l.args.to,num(0),num(32),num(128,8),'0x',num(64),('0x'+data.slice(276)) as Hex,num(96)])]))
    return arrival(s.id,hash,r=>bridgeEvent(r,s))
  }
  const frax=s.id===252
  const l1=typed(1),l2=frax?createPublicClient({transport:fallback(['https://rpc.frax.com','https://fraxtal.drpc.org'].map(u=>http(u,{timeout:18000,retryCount:0})),{retryCount:0})}):mantle?client(s.id):typed(s.id)
  const logs=s.receipt.logs.filter(l=>same(l.address,'0x4200000000000000000000000000000000000016'))
  const m=mantle?event(s.receipt,'0x4200000000000000000000000000000000000016',
    'MessagePassed(uint256 indexed nonce,address indexed sender,address indexed target,uint256 mntValue,uint256 ethValue,uint256 gasLimit,bytes data,bytes32 withdrawalHash)'):null
  const w=m?{nonce:m.nonce,sender:m.sender,target:m.target,value:m.ethValue,gasLimit:m.gasLimit,data:m.data,withdrawalHash:m.withdrawalHash}:op.getWithdrawals({logs})[0]
  check(w&&w.value===((s.pair.mode==='eth'||s.pair.mode==='fraxGas')?s.amount:0n)&&(!m||m.mntValue===(s.pair.mode==='mnt'?s.amount:0n)))
  if(s.pair.mode==='fraxGas')check(frax&&same(w.sender,s.owner)&&same(w.target,s.owner)&&w.data==='0x')
  const values=[w.nonce,w.sender,w.target,...(m?[m.mntValue]:[]),w.value,w.gasLimit,w.data]
  const tuple=mantle?'(uint256,address,address,uint256,uint256,uint256,bytes)':'(uint256,address,address,uint256,uint256,bytes)'
  const prove=(p:{outputRootProof:{version:Hex;stateRoot:Hex;messagePasserStorageRoot:Hex;latestBlockhash:Hex};l2OutputIndex:bigint;withdrawalProof:readonly Hex[]})=>{
    const o=p.outputRootProof
    return proofStep(dest,enc('proveWithdrawalTransaction('+tuple+',uint256,(bytes32,bytes32,bytes32,bytes32),bytes[])',
      [values,p.l2OutputIndex,[o.version,o.stateRoot,o.messagePasserStorageRoot,o.latestBlockhash],p.withdrawalProof]),'prove')
  }
  if(frax){
    await checkFraxtal()
    check(await l2.getChainId()===252)
    if(await read(1,dest,'finalizedWithdrawals(bytes32) view returns(bool)',[w.withdrawalHash]))return finished
    const [previous,time,priorIndex]=await read(1,dest,'provenWithdrawals(bytes32) view returns(bytes32,uint128,uint128)',[w.withdrawalHash]) as [Hex,bigint,bigint]
    const output=async(index:bigint)=>await read(1,fraxtalOracle,'getL2Output(uint256) view returns(bytes32,uint128,uint128)',[index]) as [Hex,bigint,bigint]
    if(time){
      const [root,posted,block]=await output(priorIndex)
      check(root===previous&&block>=s.receipt.blockNumber)
      const wait=await read(1,fraxtalOracle,'finalizationPeriodSeconds() view returns(uint256)') as bigint
      check(wait>0n)
      if((time>posted?time:posted)+wait>=(await l1.getBlock()).timestamp)return {note:'Fraxtal 증명 완료 · 출금 확정 대기 중'}
    }else{
      // The latest published state includes older withdrawals. It also keeps the proof within the RPC's history window.
      const index=await read(1,fraxtalOracle,'latestOutputIndex() view returns(uint256)') as bigint
      const [root,timestamp,block]=await output(index)
      if(block<s.receipt.blockNumber)return waiting
      const proof=await op.buildProveWithdrawal(l2,{chain:null,account:s.owner,withdrawal:w,output:{outputRoot:root,outputIndex:index,l2BlockNumber:block,timestamp}})
      const p=proof.outputRootProof
      check(keccak256(concat([p.version,p.stateRoot,p.messagePasserStorageRoot,p.latestBlockhash]))===root)
      return prove(proof)
    }
  }else if(mantle){
    const oracle='0x31d543e7be1da6efdc2206ef7822879045b9f481'
    if(await read(1,dest,'finalizedWithdrawals(bytes32) view returns(bool)',[w.withdrawalHash]))return finished
    const [,time]=await read(1,dest,'provenWithdrawals(bytes32) view returns(bytes32,uint128,uint128)',[w.withdrawalHash]) as [Hex,bigint,bigint]
    if(!time){
      const index=await read(1,oracle,'getL2OutputIndexAfter(uint256) view returns(uint256)',[s.receipt.blockNumber]) as bigint
      const [root,timestamp,block]=await read(1,oracle,'getL2Output(uint256) view returns(bytes32,uint128,uint128)',[index]) as [Hex,bigint,bigint]
      return prove(await op.buildProveWithdrawal(l2,{chain:null,account:s.owner,withdrawal:w,output:{outputRoot:root,outputIndex:index,l2BlockNumber:block,timestamp}}))
    }
    const period=await read(1,oracle,'FINALIZATION_PERIOD_SECONDS() view returns(uint256)') as bigint
    if(time+period>=(await l1.getBlock()).timestamp)return {note:'증명 제출 완료 · 출금 확정 대기 중'}
  }else if(s.id===4326){
    if(await read(1,dest,'finalizedWithdrawals(bytes32) view returns(bool)',[w.withdrawalHash]))return finished
    const [previous,time]=await read(1,dest,'provenWithdrawals(bytes32,address) view returns(address,uint64)',
      [w.withdrawalHash,s.owner]) as [Address,bigint]
    if(time&&await read(1,previous,'status() view returns(uint8)')!==1){
      try{await read(1,dest,'checkWithdrawal(bytes32,address) view',[w.withdrawalHash,s.owner])}
      catch{return {note:'출금 증명 제출 완료 · 최종 수령 가능 여부 확인 중'}}
    }else{
      const output=await megaOutput()
      if(output.l2BlockNumber<s.receipt.blockNumber)return waiting
      const proof=await op.buildProveWithdrawal(megaProofClient(),{chain:null,account:s.owner,withdrawal:w,output})
      const p=proof.outputRootProof
      check(keccak256(concat([p.version,p.stateRoot,p.messagePasserStorageRoot,p.latestBlockhash]))===output.outputRoot)
      return prove(proof)
    }
  }else{
    const targetChain=proofTarget(s.id)
    const [factory,kind]=await Promise.all([
      read(1,dest,'disputeGameFactory() view returns(address)'),
      read(1,dest,'respectedGameType() view returns(uint32)'),
    ])
    check(same(factory,opContracts(s.id).game))
    // Super-root games anchor by L2 timestamp. Other games use the block number.
    const superRoot=op.isSuperGameType(Number(kind))
    const block=superRoot?await client(s.id).getBlock({blockNumber:s.receipt.blockNumber}):undefined
    if(block)check(same(block.hash,s.receipt.blockHash))
    const status=await op.getWithdrawalStatus(l1,{receipt:s.receipt,targetChain,l2Timestamp:block?.timestamp})
    if(status==='finalized')return finished
    if(status==='ready-to-prove'){
      const game=await op.getGame(l1,{targetChain,l2BlockNumber:block?.timestamp??s.receipt.blockNumber})
      check(game.usesSuperRoots===superRoot)
      return prove(await op.buildProveWithdrawal(l2,{chain:null,account:s.owner,withdrawal:w,game}))
    }
    if(status!=='ready-to-finalize')return status==='waiting-to-finalize'?{note:'증명 제출 완료 · 출금 확정 대기 중'}:waiting
  }
  return proofStep(dest,enc('finalizeWithdrawalTransaction('+tuple+')',[values]))
}
export function deliveredToken(receipt:Pick<TransactionReceipt,'logs'>,token:Address,recipient:Address,amount:bigint) {
  const rows=parseEventLogs({abi:parseAbi(['event Transfer(address indexed from,address indexed to,uint256 value)']),
    logs:receipt.logs.filter(l=>same(l.address,token))})
  return rows.some(l=>same(l.args.to,recipient)&&l.args.value===amount)
}
export async function officialProgress(r:LiRecord,claim?:LiRecord):Promise<Step>{
  const s=await source(r)
  const step=await progress(s,r,claim)
  const token=s.deposit?s.pair.two.address:s.pair.one.address
  if(step.arrived&&s.pair.mode!=='eth'&&token!==zeroAddress){
    const receipt=await client(r.toChain).getTransactionReceipt({hash:step.arrived})
    if(receipt.status!=='success'||!deliveredToken(receipt,token,s.owner,s.amount))
      return {note:'도착 토큰·수신 주소·수량을 모두 확인하지 못했습니다. 원래 거래를 확인하세요.'}
  }
  return step
}
async function progress(s:Source,r:LiRecord,claim?:LiRecord):Promise<Step>{
  if(claim?.source==='success'&&claim.tx&&claim.tool==='native_claim_'+r.id&&claim.fromChain===r.toChain&&same(claim.sender,s.owner)){
    const c=client(r.toChain),hash=claim.tx as Hex
    const tx=await c.getTransaction({hash})
    check(tx.to&&same(tx.from,s.owner)&&fingerprint({to:tx.to!,data:tx.input,value:tx.value})===claim.digest)
    if(s.id===137&&same(tx.to,s.pair.mode==='pos'?'0xA0c68C638235ee32657e8f720a23ceC1bFc77C77':''))return arrival(r.toChain,hash)
    if(s.id===252){
      const receipt=await c.getTransactionReceipt({hash})
      const logs=parseEventLogs({logs:receipt.logs.filter(l=>same(l.address,fraxtalPortal)),
        abi:parseAbi(['event WithdrawalFinalized(bytes32 indexed withdrawalHash,bool success)'])})
      const w=event(s.receipt,'0x4200000000000000000000000000000000000016','MessagePassed(uint256 indexed nonce,address indexed sender,address indexed target,uint256 value,uint256 gasLimit,bytes data,bytes32 withdrawalHash)')
      if(logs.some(l=>l.args.withdrawalHash===w.withdrawalHash&&!l.args.success))
        return {note:'Fraxtal 출금 실행이 실패했습니다. 원래 출금 내역을 확인하세요.',failed:true}
      check(logs.some(l=>l.args.withdrawalHash===w.withdrawalHash&&l.args.success))
    }
    if(portal[s.id])return arrival(r.toChain,hash,receipt=>bridgeEvent(receipt,s))
    if(s.id===534352)return scrollStep(s)
    const state=await dispatch(s)
    if(state===finished||state.arrived===hash)return arrival(r.toChain,hash)
    return state
  }
  return dispatch(s)
}
function dispatch(s:Source){
  if(s.id===137)return import('./polygonPos').then(m=>m.polygonStep(s))
  if(s.id===59144)return lineaStep(s)
  if(s.id===42161||s.id===42170)return arbStep(s)
  if(s.id===534352)return scrollStep(s)
  if(s.id===324||s.id===2741)return zkStep(s)
  return opStep(s)
}
