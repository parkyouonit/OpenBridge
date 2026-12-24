import { encodeFunctionData, erc20Abi, formatUnits, getAddress, toHex, type Address } from 'viem'
import bs58 from 'bs58'
import { forWallet } from './whMobile'
import { Buffer } from 'buffer'
import { client, networkCost, walletMatches } from './liEngine'
import { knownNetwork, same } from './liCatalog'
import { jupiterAccount, registeredSolana } from './zetaWallets'
import { net, route, type PlusChain } from './whCatalogPlus'
import { cosmosNetwork, type Linked } from './whWallets'
import { runtime } from './whRuntime'
import type { Job } from './whFlow'

export type Stage={label:string;cost:string;target:string;sign:(link:Linked,active:()=>void)=>Promise<string>;wait:(id:string)=>Promise<void>}
function need(ok:any,why='서명 대상이나 계정이 다릅니다. 다시 확인하세요.'):asserts ok {if(!ok)throw Error(why)}
const badGas='시뮬레이션 또는 네트워크 수수료 잔고를 확인할 수 없습니다.'
export function verifyEvm(j:Job,n:PlusChain,data:any,owner:string){
  const d=j.draft,receive=!!j.hash
  const approval=!receive&&same(data.to,j.token)
  const call={to:getAddress(data.to),data:data.data as Address,value:BigInt(data.value||0)}
  need(Number(data.chainId)===n.id&&(!data.from||same(data.from,owner))&&/^0x[\da-f]+$/i.test(call.data))
  if(approval){
    need(call.value===0n&&call.data===encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[getAddress(j.manager),j.raw]}))
  }else if(receive){
    const x=d.kind==='NTT'&&route(d.kind,d.from,d.to,d.token).dst?.xc
    need(call.value===0n&&(same(call.to,j.dstManager)||same(call.to,x)))
  }else{
    need(same(call.to,j.manager)&&call.value===j.fee+(j.token==='native'?j.raw:0n))
  }
  return {approval,call}
}
async function evmStage(j:Job,n:PlusChain,data:any,owner:string,label:string):Promise<Stage>{
  const {approval,call}=verifyEvm(j,n,data,owner),address=getAddress(owner)
  const c=knownNetwork(n.id)?client(n.id): (await import('viem')).createPublicClient({transport:(await import('viem')).http(n.rpc[0])})
  const estimate=async()=>{
    const [id,gas,price,balance,out]=await Promise.all([c.getChainId(),c.estimateGas({account:address,...call}),
      c.getGasPrice(),c.getBalance({address}),c.call({account:address,...call})])
    need(id===n.id&&gas>0n&&price>0n)
    if(approval&&out.data&&out.data!=='0x')need(BigInt(out.data)===1n)
    const fee=knownNetwork(n.id)?await networkCost('wh_wtt',n.id,address,call,gas,price):gas*price
    need(balance>=fee+call.value,badGas)
    return fee
  }
  const fee=await estimate()
  return {label:approval?'정확한 수량 사용 승인':label,cost:formatUnits(fee,n.decimals)+' '+n.symbol,target:call.to,
    sign:async(l,active)=>{
      need(same(owner,l.address)&&await estimate()<=fee*11n/10n)
      await walletMatches(l.wallet,address,n.id)
      active()
      const hash=await l.wallet.request({method:'eth_sendTransaction',params:[{...call,from:address,value:toHex(call.value),chainId:toHex(n.id)}]})
      need(/^0x[0-9a-f]{64}$/i.test(hash))
      return hash
    },
    wait:async hash=>{const r=await c.waitForTransactionReceipt({hash:hash as Address,timeout:95000})
      need(r.status==='success','거래 실행 실패 · 지갑에서 확인하세요.')}}
}
async function svmStage(n:PlusChain,rpc:any,input:any,owner:string,label:string,target:string):Promise<Stage>{
  const {PublicKey,VersionedTransaction}=await import('@solana/web3.js')
  const tx=input.transaction,aux=input.signers||[],payer=new PublicKey(owner)
  const recent=await rpc.getLatestBlockhash('confirmed')
  if(tx.message)tx.message.recentBlockhash=recent.blockhash
  else {tx.recentBlockhash=recent.blockhash;need(tx.feePayer?.equals(payer));}
  const message=tx.message||tx.compileMessage()
  const required=message.staticAccountKeys.slice(0,message.header.numRequiredSignatures)
  need(required[0].equals(payer)&&required.length===aux.length+1&&aux.every((a:any)=>required.slice(1).some((k:any)=>k.equals(a.publicKey))))
  const sim=new VersionedTransaction(message)
  const [{value:fee},{value:result},balance]=await Promise.all([rpc.getFeeForMessage(message),rpc.simulateTransaction(sim,{sigVerify:false,commitment:'confirmed'}),rpc.getBalance(payer)])
  need(fee&&fee<=balance&&!result.err,badGas)
  const serialized=Buffer.from(message.serialize())
  return {label,cost:formatUnits(BigInt(fee),9)+' '+n.symbol+' · 계정 생성 예치금 별도',target,
    sign:async(l,active)=>{
      const wallet=l.wallet,account=n.key==='Solana'?jupiterAccount(wallet):l.account,chain=n.key==='Solana'?'solana:mainnet':'fogo:mainnet'
      need((n.key!=='Solana'||registeredSolana(wallet))&&account?.address===owner&&wallet.accounts.some((a:any)=>a.address===owner))
      need((await rpc.getBlockHeight('confirmed'))<recent.lastValidBlockHeight-8,'블록 유효 시간이 만료됐습니다. 다시 확인하세요.')
      active()
      // The SDK supplies one-time, non-payer signers for its program accounts only.
      // They cannot authorize the wallet. The user still signs every transaction in the wallet.
      const unsigned=new VersionedTransaction(message)
      if(aux.length)unsigned.sign(aux)
      need(serialized.equals(Buffer.from(unsigned.message.serialize()))&&unsigned.signatures[0].every(v=>v===0))
      const [res]=await wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({account,chain,transaction:forWallet(unsigned.serialize())})
      need(res?.signature?.length===64)
      return bs58.encode(res.signature)
    },wait:async signature=>{
      const result=await rpc.confirmTransaction({...recent,signature},'confirmed')
      need(!result.value.err,'거래 실행 실패 · 지갑에서 확인하세요.')
    }}
}

async function moveStage(n:PlusChain,rpc:any,tx:any,owner:string,label:string,target:string):Promise<Stage>{
  if(n.key==='Aptos'){
    const request=await rpc.transaction.build.simple({sender:owner,data:tx})
    const [sim]=await rpc.transaction.simulate.simple({transaction:request})
    need(sim?.success,badGas)
    const cost=formatUnits(BigInt(sim.gas_used)*BigInt(sim.gas_unit_price),8)+' APT'
    return {label,target,cost,sign:async(l,active)=>{
      const f=l.wallet.features
      need((await f['aptos:account'].account()).address.toString()===owner&&Number((await f['aptos:network'].network()).chainId)===1)
      active()
      const res=await f['aptos:signAndSubmitTransaction'].signAndSubmitTransaction({payload:tx,gasUnitPrice:Number(sim.gas_unit_price),
        maxGasAmount:Math.ceil(Number(sim.gas_used)*1.3)})
      need(res.status==='Approved'&&res.args?.hash,'지갑에서 서명을 거절했습니다.')
      return res.args.hash
    },wait:async hash=>{need((await rpc.waitForTransaction({transactionHash:hash})).success,'Aptos 거래 실행 실패')}}
  }
  tx.setSenderIfNotSet(owner)
  const bytes=await tx.build({client:rpc})
  const simulated=await rpc.simulateTransaction({transaction:bytes,include:{effects:true}})
  need(simulated.Transaction?.status.success,badGas)
  const fee=simulated.Transaction.effects.gasUsed
  return {label,target,cost:formatUnits(BigInt(fee.computationCost)+BigInt(fee.storageCost),9)+' SUI · 저장 비용 포함',
    sign:async(l,active)=>{
      const {Transaction}=await import('@mysten/sui/transactions')
      need(l.wallet.accounts.some((a:any)=>a.address===owner))
      active()
      const res=await l.wallet.features['sui:signAndExecuteTransaction'].signAndExecuteTransaction({
        transaction:Transaction.from(bytes),account:l.account,chain:'sui:mainnet'})
      need(res?.digest)
      return res.digest
    },wait:async digest=>{const r=await rpc.waitForTransaction({digest});need(r.Transaction?.status.success,'Sui 실행 실패')}}
}
async function algoStage(rpc:any,items:any[],owner:string,label:string,target:string):Promise<Stage>{
  const algo=await import('algosdk')
  const txs=algo.assignGroupID(items.map(t=>t.transaction.tx))
  const indexes=items.map((t,k)=>t.transaction.signer?-1:k).filter(i=>i>=0)
  need(indexes.length&&indexes.every(i=>algo.encodeAddress(txs[i].from.publicKey)===owner))
  const fee=indexes.reduce((s,i)=>s+BigInt(txs[i].fee),0n)
  return {label,target,cost:formatUnits(fee,6)+' ALGO · 최소 잔고 별도',sign:async(l,active)=>{
    const accounts=await l.wallet.accounts({ledger:'MainNet'})
    need(accounts.some((a:any)=>a.address===owner))
    active()
    const signed=await l.wallet.signTxn(txs.map((tx,i)=>({txn:Buffer.from(algo.encodeUnsignedTransaction(tx)).toString('base64'),
      ...(!indexes.includes(i)?{signers:[]}:{} )})))
    active()
    const blobs=await Promise.all(items.map(async(t,i)=>{
      if(t.transaction.signer)return t.transaction.signer.signTxn(txs[i])
      const buf=Buffer.from(signed[i].blob,'base64')
      need(algo.decodeSignedTransaction(buf).txn.txID()===txs[i].txID())
      return buf
    }))
    const response=await rpc.sendRawTransaction(blobs).do()
    need(response.txId)
    return response.txId
  },wait:async id=>{await algo.waitForConfirmation(rpc,id,10)}}
}
async function cosmosStage(n:PlusChain,tx:any,owner:string,label:string,target:string,j:Job):Promise<Stage>{
  const {SigningStargateClient,defaultRegistryTypes}=await import('@cosmjs/stargate')
  const {Registry}=await import('@cosmjs/proto-signing')
  const {MsgExecuteContract}=await import('cosmjs-types/cosmwasm/wasm/v1/tx')
  const registry=new Registry([...defaultRegistryTypes,['/cosmwasm.wasm.v1.MsgExecuteContract',MsgExecuteContract]])
  const cost=tx.fee.amount.map((x:any)=>formatUnits(BigInt(x.amount),n.decimals)+' '+n.symbol).join(' + ')
  if(!j.hash&&j.token!=='native'){
    // CW20 uses the allowance in this same transaction. Never attach a
    // second bank transfer using a contract address as a native denom.
    const [approval,send]=tx.msgs.map((m:any)=>m.value)
    const allow=JSON.parse(new TextDecoder().decode(approval.msg)).increase_allowance
    need(tx.msgs.length===2&&approval.contract===j.token&&allow?.spender===target&&BigInt(allow.amount)===j.raw&&send.contract===target)
    if(send.funds?.length){
      need(send.funds.length===1&&send.funds[0].denom===j.token&&BigInt(send.funds[0].amount)===j.raw)
      send.funds=[]
    }
  }
  need(tx.msgs.every((m:any)=>m.typeUrl==='/cosmwasm.wasm.v1.MsgExecuteContract'&&m.value.sender===owner))
  return {label,target,cost,sign:async(l,active)=>{
    const c=await SigningStargateClient.connectWithSigner(n.rpc[0],l.signer,{registry})
    try{
      need(await c.getChainId()===cosmosNetwork(n)&&(await l.signer.getAccounts())[0]?.address===owner)
      active()
      const gas=await c.simulate(owner,tx.msgs,tx.memo)
      need(gas>0&&gas<=Number(tx.fee.gas),badGas)
      active()
      const res=await c.signAndBroadcast(owner,tx.msgs,tx.fee,tx.memo)
      need(!res.code,'체인에서 거래 실행 실패')
      return res.transactionHash
    }finally{c.disconnect()}
  },wait:async()=>{}}
}
export async function* stages(j:Job):AsyncGenerator<Stage>{
  const a=net(j.draft.from),b=net(j.draft.to),claim=!!j.hash,n=claim?b:a
  need(!j.complete&&!await j.done?.(),'이미 수령한 메시지입니다.')
  const owner=claim?j.draft.recipient:j.draft.sender
  const target=claim?j.dstManager:j.manager
  const label=claim?(j.queued?'한도 대기 수령':'도착 토큰 수령'):'브릿지 전송'
  const ctx=await runtime(a,b)
  const rpc=await (claim?ctx.dst:ctx.src).getRpc()
  const group:any[]=[]
  for await(const item of j.generate()){
    need(item.chain===n.key&&item.network==='Mainnet')
    const name=String(item.description)
    const title=/VerifySignature/.test(name)?'Guardian 서명 검증':/PostVAA|Unverified|PostSignature/.test(name)?'메시지 증명 등록':
      /CreateATA/i.test(name)?'수령 토큰 계정 만들기':/WrapNative/.test(name)?'전송용 래핑':label
    if(n.platform==='Algorand'){group.push(item);continue}
    if(n.key==='Near')yield await (await import('./whNear')).nearStage(item.transaction,owner,name.startsWith('NEAR')?name:label)
    else if(n.platform==='Evm')yield await evmStage(j,n,item.transaction,owner,title)
    else if(n.platform==='Solana')yield await svmStage(n,rpc,item.transaction,owner,title,target)
    else if(n.platform==='Cosmwasm')yield await cosmosStage(n,item.transaction,owner,title,target,j)
    else yield await moveStage(n,rpc,item.transaction,owner,title,target)
  }
  if(group.length)yield await algoStage(rpc,group,owner,label,target)
}
