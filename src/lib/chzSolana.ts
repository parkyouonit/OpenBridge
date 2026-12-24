import { Buffer } from 'buffer'
import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction,
  TransactionMessage, VersionedTransaction, type Connection } from '@solana/web3.js'
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, unpackAccount, unpackMint } from '@solana/spl-token'
import { getAddress, hexToBytes, keccak256, pad, toHex } from 'viem'
import bs58 from 'bs58'
import { solRead } from './zetaSolana'
import { solMainnet, registeredSolana, jupiterAccount, type Jupiter } from './zetaWallets'
import { checkReview, chainFor, chzRoute, inspectOft, oftPeer, recipientAddress, solProgram, solStore, quantum,
  type ChzPair, type ChzRecord, type ChzReview } from './chzTransfer'
import type { ChzNetwork } from './issuerBridges'
import metas from './chzSolAccounts.json'
import fans from './fanAccounts.json'
import { solStation } from './verifiedOft'

// Pinned account order generated with OFT 302 SDK 3.0.168. Only payer and
// its canonical token account vary at runtime. '*' marks writable and '!' signer.
const program=new PublicKey(solProgram)
type Overrides={send:[number,string][];quote:[number,string][]}
const contracts=fans as unknown as Record<string,{escrow:string;peers:Record<string,Overrides>}>
function solAsset(n:ChzNetwork){
  const s=solStation(n)
  const fan=s?.fan?contracts[s.fan]:undefined
  if(s&&!fan)throw Error('Solana 토큰 연결을 찾을 수 없습니다.')
  const store=new PublicKey(s?.adapter??solStore)
  const mint=new PublicKey(s?.token??'6eftxVbSAunVEoxUWdGhPdxg5UdsJ8Wkwy5w5YFuxouw')
  const escrow=new PublicKey(fan?.escrow??'CspnDWSegPaDb2yxoaEdiveobc9fgMH2ngWkyP1qxi6u')
  const decimals=s?.decimals??8,shared=s?.shared??8
  return {store,mint,escrow,fan,decimals,shared,scale:10n**BigInt(decimals-shared)}
}
const lut=new PublicKey('AokBxha6VMLLgf97B5VYHEtqztamWmYERBmmFvjuTzJB')
const endpoint=new PublicKey('76y77prsiCMvXMjuoZ5VRrhG5qYBrUMYTE5WgHqgjEn6')
const mainnet='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
const accounts=(n:ChzNetwork)=>{
  const eid=chainFor(n).eid!,asset=solAsset(n)
  const template=metas[String(eid) as keyof typeof metas]
  const update=asset.fan?.peers[eid]
  if(!template||asset.fan&&!update)throw Error('Solana OFT 경로를 확인할 수 없습니다.')
  const row={send:[...template.send],quote:[...template.quote]}
  if(update)for(const kind of ['send','quote'] as const)
    for(const [i,key] of update[kind])row[kind][i]=key
  if(row.send[2]!=='*'+asset.store.toBase58())throw Error('Solana OFT 주소가 다릅니다.')
  return {...asset,eid,row,peer:new PublicKey(row.send[1].slice(1))}
}
async function check(c:Connection,n:ChzNetwork){
  const {peer,store,mint,escrow,decimals,scale}=accounts(n)
  const [genesis,[a,b,m]]=await Promise.all([c.getGenesisHash(),c.getMultipleAccountsInfo([store,peer,mint])])
  if(genesis!==mainnet||!a?.owner.equals(program)||!b?.owner.equals(program)||!m?.owner.equals(TOKEN_PROGRAM_ID)||
     !a.data.subarray(0,8).equals(Buffer.from([195,215,104,134,185,195,240,114]))||
     !b.data.subarray(0,8).equals(Buffer.from([181,157,86,198,33,193,94,203]))||
     a.data.readBigUInt64LE(9)!==scale||!mint.equals(new PublicKey(a.data.subarray(17,49)))||
     !escrow.equals(new PublicKey(a.data.subarray(49,81)))||!endpoint.equals(new PublicKey(a.data.subarray(81,113)))||
     a.data[156]!==0||toHex(b.data.subarray(8,40)).toLowerCase()!==oftPeer(n).toLowerCase()||
     unpackMint(mint,m).decimals!==decimals)throw Error('Solana 민트, OFT 또는 상대 계약이 변경되었거나 일시 중단되었습니다.')
}
export const checkSol=(n:ChzNetwork)=>solRead(c=>check(c,n))
export async function checkRecipient(value:string,n:ChzNetwork){
  const {mint}=solAsset(n)
  const owner=new PublicKey(value)
  if(!PublicKey.isOnCurve(owner.toBytes()))throw Error('Solana 지갑 주소를 입력하세요. 프로그램 주소는 지원하지 않습니다.')
  const ata=getAssociatedTokenAddressSync(mint,owner)
  const [w,t]=await solRead(c=>c.getMultipleAccountsInfo([owner,ata]))
  if(w&&(!w.owner.equals(SystemProgram.programId)||w.executable))throw Error('토큰 계정 대신 수령 지갑 주소를 입력하세요.')
  if(t){
    const a=unpackAccount(ata,t)
    if(a.isFrozen||!a.owner.equals(owner)||!a.mint.equals(mint))throw Error('수령 토큰 계정을 확인하세요.')
  }
}
async function funds(c:Connection,owner:PublicKey,n:ChzNetwork){
  const {mint,decimals,shared}=solAsset(n)
  const ata=getAssociatedTokenAddressSync(mint,owner)
  const [info,gas]=await Promise.all([c.getAccountInfo(ata),c.getBalance(owner)])
  const a=info && unpackAccount(ata,info)
  if(a&&(!a.isInitialized||a.isFrozen||!a.owner.equals(owner)||!a.mint.equals(mint)))throw Error('토큰 계정을 확인하세요.')
  return {raw:a?.amount??0n,decimals,precision:shared,gas:BigInt(gas)}
}
export const solFunds=(account:string,n:ChzNetwork)=>solRead(c=>funds(c,new PublicKey(account),n))

export function instructions(n:ChzNetwork,owner:PublicKey,recipient:string,amount:bigint){
  const {eid,peer,row,store,mint,escrow,scale}=accounts(n)
  if(amount<=0n||amount%scale||amount>=1n<<64n)throw Error('Solana OFT 전송 단위를 확인하세요.')
  const ata=getAssociatedTokenAddressSync(mint,owner)
  const meta=(v:string)=>{
    const addr=v.replace(/^[*!]+/,'')
    const pubkey=addr==='payer'?owner:addr==='ata'?ata:new PublicKey(addr)
    return {pubkey,isSigner:v.startsWith('!'),isWritable:v.startsWith('*')}
  }
  const base=[store,peer,mint].map(pubkey=>({pubkey,isSigner:false,isWritable:false}))
  // Borsh: dst_eid, to, amount_ld, min_amount_ld, empty options, no composed call.
  const args=Buffer.alloc(57)
  args.writeUInt32LE(eid,0)
  args.set(hexToBytes(pad(getAddress(recipient),{size:32})),4)
  args.writeBigUInt64LE(amount,36)
  args.writeBigUInt64LE(amount,44)
  const ix=(discriminator:number[],keys:typeof base,tail:Buffer)=>new TransactionInstruction({
    programId:program,keys,data:Buffer.concat([Buffer.from(discriminator),args,tail]),
  })
  return {
    oft:ix([179,255,92,202,251,82,82,118],base,Buffer.alloc(1)),
    quote:ix([207,0,49,214,160,211,76,211],[...base,...row.quote.map(meta)],Buffer.alloc(1)),
    send:(fee:bigint)=>{
      const tail=Buffer.alloc(16)
      tail.writeBigUInt64LE(fee)
      const keys=row.send.map(meta)
      if(!keys[0].pubkey.equals(owner)||keys.slice(1).some(k=>k.isSigner)||!keys[3].pubkey.equals(ata)||
        !keys[4].pubkey.equals(escrow)||!keys[5].pubkey.equals(mint)||!keys[6].pubkey.equals(TOKEN_PROGRAM_ID))
        throw Error('OFT 전송 계정 구성이 일치하지 않습니다.')
      return ix([102,251,20,187,65,75,12,69],keys,tail)
    },
  }
}
export function solMessage(owner:PublicKey,blockhash:string,table:AddressLookupTableAccount,ix:TransactionInstruction){
  if(!table.key.equals(lut)||!table.isActive())throw Error('LayerZero 주소 목록을 확인할 수 없습니다.')
  const msg=new TransactionMessage({payerKey:owner,recentBlockhash:blockhash,instructions:[
    ComputeBudgetProgram.setComputeUnitLimit({units:1_000_000}),
    ComputeBudgetProgram.setComputeUnitPrice({microLamports:10_000}),ix,
  ]}).compileToV0Message([table])
  if(msg.header.numRequiredSignatures!==1||new VersionedTransaction(msg).serialize().length>1232)
    throw Error('Solana 전송 메시지의 길이나 서명 계정을 확인하세요.')
  return msg
}
export async function solFee(c:Connection,n:ChzNetwork,owner:PublicKey,recipient:string,amount:bigint){
  await check(c,n)
  const ix=instructions(n,owner,recipient,amount)
  const [{blockhash},{value:table}]=await Promise.all([c.getLatestBlockhash(),c.getAddressLookupTable(lut)])
  if(!table)throw Error('Solana 주소 목록을 불러오지 못했습니다.')
  const simulate=async (instruction:TransactionInstruction)=>{
    const msg=solMessage(owner,blockhash,table,instruction)
    const sim=await c.simulateTransaction(new VersionedTransaction(msg),{sigVerify:false,commitment:'confirmed'})
    const result=sim.value.returnData
    if(sim.value.err||result?.programId!==solProgram||result.data[1]!=='base64')
      throw Error('Solana OFT 수수료 조회에 실패했습니다. SOL 잔고를 확인하세요.')
    return Buffer.from(result.data[0],'base64')
  }
  const [limit,cost]=await Promise.all([simulate(ix.oft),simulate(ix.quote)])
  if(limit.length<36||amount<limit.readBigUInt64LE(0)||amount>limit.readBigUInt64LE(8)||
    limit.readBigUInt64LE(limit.length-16)!==amount||limit.readBigUInt64LE(limit.length-8)!==amount||
    cost.length!==16||cost.readBigUInt64LE(8)!==0n||cost.readBigUInt64LE()===0n)
    throw Error('Solana OFT 한도, 예상 수령량 또는 수수료를 확인하세요.')
  const fee=cost.readBigUInt64LE()
  return {fee,msg:solMessage(owner,blockhash,table,ix.send(fee))}
}
export async function prepareSol(pair:ChzPair,account:string,to:string,amount:bigint){
  const r=chzRoute(pair),recipient=recipientAddress(r,to)
  if(r.from.evm || !r.to.evm || amount<=0n || amount%quantum(r) || amount>=(1n<<64n))throw Error('Solana 출발 경로와 수량을 확인하세요.')
  const owner=new PublicKey(account)
  await inspectOft(r.to,r.from)
  return solRead(async c=>{
    const balances=await funds(c,owner,r.from)
    if(balances.raw<amount)throw Error('Solana 토큰 잔고가 부족합니다.')
    const {fee,msg}=await solFee(c,r.to,owner,recipient,amount)
    const tx=new VersionedTransaction(msg)
    const [sim,price]=await Promise.all([c.simulateTransaction(tx,{sigVerify:false,commitment:'confirmed'}),c.getFeeForMessage(msg)])
    const gas=BigInt(price.value??0)
    if(!gas||balances.gas<fee+gas)throw Error('수수료에 필요한 SOL 잔액을 확인하세요.')
    if(sim.value.err)throw Error('Solana OFT 전송 시뮬레이션에 실패했습니다.')
    const review:ChzReview={from:pair.from,to:pair.to,path:pair.path,account,recipient,amount,expected:amount,fee,gas,
      checked:Date.now(),action:'send',target:solProgram}
    return {review,tx}
  })
}
export async function submitSol(q:ChzReview,w:Jupiter,beforeSend:()=>void){
  const {review,tx}=await prepareSol(q,q.account,q.recipient,q.amount)
  checkReview(q,review)
  const account=jupiterAccount(w),feature=w.features['solana:signAndSendTransaction']
  if(!account||account.address!==review.account||!registeredSolana(w)||!feature.supportedTransactionVersions.includes(0))
    throw Error('Solana 지갑 또는 계정이 변경됐습니다.')
  const fingerprint=keccak256(tx.message.serialize())
  beforeSend()
  const [res]=await feature.signAndSendTransaction({account,chain:solMainnet,transaction:tx.serialize()})
  if(res?.signature?.length!==64)throw Error('지갑에서 제출 결과를 확인하세요.')
  return {hash:bs58.encode(res.signature),fingerprint}
}
export const receiptSol=(entry:ChzRecord)=>solRead(async c=>{
  const r=await c.getTransaction(entry.hash,{commitment:'confirmed',maxSupportedTransactionVersion:0})
  if(!r?.meta)return 'pending' as const
  if(keccak256(r.transaction.message.serialize())!==entry.fingerprint)throw Error('Solana 제출 내역이 변경됐습니다.')
  return r.meta.err?'failed' as const:'confirmed' as const
})
