import { erc20Abi, formatUnits, getAddress, parseUnits } from 'viem'
import { asset, addr, runtime, deserialize } from './whRuntime'
import { route, options, net, idOf, type PlusChain, type Kind, type Leg, wttReceipt } from './whCatalogPlus'
export type Draft={kind:Kind;from:string;to:string;token:string;amount:string;sender:string;recipient:string}
export type Job={draft:Draft;destToken:string;destSymbol:string;receive:string;beneficiary:string;fee:bigint;balance?:bigint
  limits?:string;manager:string;dstManager:string;message?:string;hash?:string;queued?:boolean;complete?:boolean
  generate:()=>AsyncGenerator<any>;done?:()=>Promise<boolean>;raw:bigint;decimals:number;token:string;symbol:string}
const spec={queue:false,automatic:false}
function check(ok:any,reason:string): asserts ok {if(!ok)throw Error(reason)}
const universal=(x:any)=>x.toUniversalAddress().toString()
const keyOf=(n:PlusChain,s:string)=>universal(addr(n,s).address)
const dec=(d:number)=>{check(Number.isInteger(d)&&d>=0&&d<=36,'토큰 단위를 확인할 수 없습니다.');return d}
export function scale(raw:bigint,a:number,b:number) {
  const digits=Math.min(8,dec(a),dec(b)),unit=10n**BigInt(a-digits)
  check(raw>0n&&raw%unit===0n&&raw/unit<2n**64n,'수량 또는 한도를 확인하세요. 소수 '+digits+'자리까지 지원합니다.')
  return raw/unit*10n**BigInt(b-digits)
}
async function platformOK(n:PlusChain,ctx:any){
  const rpc=await ctx.getRpc()
  if(n.platform==='Evm')check(Number((await rpc.getNetwork()).chainId)===n.id,'RPC 체인이 다릅니다.')
  if(n.key==='Solana')check((await rpc.getGenesisHash())==='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d','Solana 메인넷을 확인하세요.')
  if(n.key==='Fogo')check(await rpc.getGenesisHash()==='CDLtwKnaCoK157uaHQDj4fHu72AyD2519Cphmpiq6hvT','Fogo 메인넷을 확인하세요.')
  if(n.key==='Sui')check((await rpc.getChainIdentifier()).chainIdentifier==='4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S','Sui 메인넷을 확인하세요.')
  if(n.key==='Algorand')check((await rpc.getTransactionParams().do()).genesisID==='mainnet-v1.0','Algorand 메인넷을 확인하세요.')
  if(n.key==='Aptos')check(Number((await rpc.getLedgerInfo()).chain_id)===1,'Aptos 메인넷을 확인하세요.')
  if(n.platform==='Cosmwasm')check((await rpc.getChainId())===cosmosId(n),'Cosmos 네트워크를 확인하세요.')
}
export const cosmosId=(n:PlusChain)=>n.key==='Injective'?'injective-1':'pacific-1'
async function balanceOf(ctx:any,n:PlusChain,owner:string,token:string):Promise<bigint>{
  if(n.platform==='Solana'&&token!=='native'){
    const rpc=await ctx.getRpc()
    const target=await ctx.getTokenAccount(addr(n,owner).address,asset(n,token).address)
    const key=target.address.unwrap()
    if(!await rpc.getAccountInfo(key))return 0n
    return BigInt((await rpc.getTokenAccountBalance(key)).value.amount)
  }
  if(n.platform==='Cosmwasm'&&token!=='native'){
    const {balance}=await (await ctx.getRpc()).queryContractSmart(token,{balance:{address:owner}})
    return BigInt(balance)
  }
  if(n.key==='Aptos'){
    const rpc=await ctx.getRpc()
    const [balance]=await rpc.view({payload:{function:'0x1::coin::balance',typeArguments:[token==='native'?'0x1::aptos_coin::AptosCoin':token],functionArguments:[owner]}})
    return BigInt(balance)
  }
  const x=await ctx.getBalance(owner,asset(n,token).address)
  check(x!==undefined&&(typeof x!=='number'||Number.isSafeInteger(x)),'정확한 잔고를 확인할 수 없습니다.')
  return BigInt(x??0)
}
// Injective's native INJ uses 18 decimals. The generic Cosmos SDK default is 6.
export async function tokenDecimals(ctx:any,n:PlusChain,token:any){
  return dec(String(token)==='native'?n.decimals:Number(await ctx.getDecimals(token)))
}
export async function plusFunds(d:Draft){
  const a=net(d.from),b=net(d.to),t=route(d.kind,d.from,d.to,d.token)
  const {src}=await runtime(a,b)
  await platformOK(a,src)
  const decimals=await tokenDecimals(src,a,asset(a,t.address).address)
  return {raw:await balanceOf(src,a,d.sender,t.address),decimals,precision:Math.min(8,decimals,t.dst?.decimals??8)}
}
async function ntt(ctx:any,leg:Leg,peer:Leg){
  const n=net(leg.key),remote=net(peer.key)
  const m=await ctx.getProtocol('Ntt',{ntt:{token:leg.address,manager:leg.manager,transceiver:{wormhole:leg.xc}}})
  const tr=await m.getTransceiver(0)
  check(tr,'NTT 메시지 계약을 찾을 수 없습니다.')
  const [mismatch,paused,other,xc,threshold,decimals,local]=await Promise.all([
    m.verifyAddresses(),m.isPaused(),m.getPeer(peer.key),tr.getPeer(peer.key),m.getThreshold(),m.getTokenDecimals(),tr.getAddress(),
  ])
  check(!paused&&!mismatch&&Number(threshold)===1&&Number(decimals)===leg.decimals&&
    local?.address.toString()===keyOf(n,leg.xc)&&other?.address.address.toString()===keyOf(remote,peer.manager)&&
    Number(other.tokenDecimals)===peer.decimals&&xc?.address.toString()===keyOf(remote,peer.xc),
    n.name+' NTT 토큰·관리자·상대 체인이 일치하지 않거나 중지된 경로입니다.')
  return m
}
export async function verifyNttPair(left:Leg,right:Leg){
  const a=net(left.key),b=net(right.key)
  const {src,dst}=await runtime(a,b)
  await Promise.all([platformOK(a,src),platformOK(b,dst)])
  const [x,y]=await Promise.all([tokenDecimals(src,a,asset(a,left.address).address),tokenDecimals(dst,b,asset(b,right.address).address)])
  check(x===left.decimals&&y===right.decimals,'NTT 양쪽 자산 단위 불일치')
  await Promise.all([ntt(src,left,right),ntt(dst,right,left)])
}
async function targetToken(tb:any,n:PlusChain,origin:any){
  const target=origin.chain===n.key?await tb.getTokenNativeAddress(n.key,origin.address):await tb.getWrappedAsset(origin)
  check(target&&(n.key==='Near'||String(target)!=='native')&&!/^0x0+$/.test(String(target)),'도착 토큰을 확인할 수 없습니다.')
  if(origin.chain!==n.key){
    const original=await tb.getOriginalAsset(target)
    check(original.chain===origin.chain&&universal(original.address)===universal(origin.address),'도착 원본 토큰이 일치하지 않습니다.')
  }
  return target
}
async function recipient(ctx:any,n:PlusChain,owner:string,token:any){
  const account=addr(n,owner)
  return n.platform==='Solana'?ctx.getTokenAccount(account.address,token):account
}
async function reserve(ctx:any,n:PlusChain,owner:string,token:string,amount:bigint){
  const value=n.platform==='Solana'?BigInt((await (await ctx.getRpc()).getTokenAccountBalance(addr(n,owner).address.unwrap())).value.amount):
    await balanceOf(ctx,n,owner,token)
  check(value>=amount,'도착 계약의 원본 토큰 반환 잔고가 부족합니다.')
}
const noFunds='출발 토큰 잔고가 부족합니다.'
export async function prepare(d:Draft,preview=false):Promise<Job>{
  const a=net(d.from),b=net(d.to),t=route(d.kind,d.from,d.to,d.token)
  check(d.sender&&d.recipient,'양쪽 지갑을 연결하세요.')
  const {src,dst}=await runtime(a,b)
  await Promise.all([platformOK(a,src),platformOK(b,dst)])
  if(b.key==='Near'&&!await (await import('./whNear')).nearRegistered(d.recipient))throw Error('먼저 도착 지갑의 NEAR 수신 계정을 등록하세요.')
  const token=asset(a,t.address).address,owner=addr(a,d.sender).address,receiver=addr(b,d.recipient)
  const decimals=await tokenDecimals(src,a,token)
  if(t.live&&a.platform==='Evm'){
    const {client}=await import('./liEngine')
    const c=client(a.id)
    const [chain,sym]=await Promise.all([c.getChainId(),c.readContract({address:getAddress(t.address),abi:erc20Abi,functionName:'symbol'})])
    check(chain===a.id&&sym.toUpperCase()===t.symbol.toUpperCase(),'신규 토큰의 체인 또는 심볼이 계약과 다릅니다.')
  }
  check(/^\d+(\.\d+)?$/.test(d.amount)&&d.amount.length<=78&&(d.amount.split('.')[1]?.length||0)<=decimals,'수량과 소수 자릿수를 확인하세요.')
  const raw=parseUnits(d.amount,decimals)
  const balance=preview?undefined:await balanceOf(src,a,d.sender,t.address)
  check(balance===undefined||balance>=raw,noFunds)
  const base={draft:d,raw,decimals,token:t.address,symbol:t.symbol,balance}
  if(t.src&&t.dst){
    check(t.src.decimals===decimals,'출발 토큰 단위가 다릅니다.')
    const received=scale(raw,decimals,t.dst.decimals)
    const [s,r]=await Promise.all([ntt(src,t.src,t.dst),ntt(dst,t.dst,t.src)])
    const [out,into,fee,mode]=await Promise.all([s.getCurrentOutboundCapacity(),r.getCurrentInboundCapacity(a.key),
      a.platform==='Solana'?(await src.getWormholeCore()).getMessageFee():s.quoteDeliveryPrice(b.key,spec),r.getMode()])
    const limits=formatUnits(out,decimals)+' / '+formatUnits(into,t.dst.decimals)
    check(out>=raw&&into>=received,'NTT 출발 / 도착 한도가 부족합니다. '+limits)
    if(mode==='locking')await reserve(dst,b,await r.getCustodyAddress(),t.dst.address,received)
    return {...base,fee,limits,receive:formatUnits(received,t.dst.decimals),beneficiary:d.recipient,
      destToken:t.dst.address,destSymbol:t.dst.symbol,manager:t.src.manager,dstManager:t.dst.manager,
      generate:()=>s.transfer(owner,raw,receiver,spec)}
  }
  const s:any=await src.getTokenBridge(),r:any=await dst.getTokenBridge()
  const local=t.address==='native'?await s.getWrappedNative():token
  const origin=t.address!=='native'&&await s.isWrappedAsset(local)?await s.getOriginalAsset(local):
    {chain:a.key,address:await s.getTokenUniversalAddress(local)}
  if((t.live||d.token.startsWith('custom:')||a.platform==='Cosmwasm')&&origin.chain!==a.key){
    const canonical=await s.getWrappedAsset(origin)
    const same=a.platform==='Evm'?String(canonical).toLowerCase()===String(local).toLowerCase():String(canonical)===String(local)
    check(same,'입력한 토큰이 출발 브릿지의 등록 주소와 다릅니다.')
  }
  const target=await targetToken(r,b,origin),td=await tokenDecimals(dst,b,target)
  const pinned=wttReceipt(a.key,b.key,t.address)
  if(pinned)check(b.platform==='Evm'?String(target).toLowerCase()===pinned.address.toLowerCase():String(target)===pinned.address,
    '등록된 WTT 수령 주소가 변경됐습니다. 경로를 다시 확인하세요.')
  const received=scale(raw,decimals,td)
  // Manual WTT cannot redeem to an immutable Token-2022 ATA.
  if(b.platform==='Solana')check(!await (dst as any).isToken2022(target),'Token-2022 도착 계정은 WTT 직접 수령을 지원하지 않습니다.')
  let recipientInfo=await recipient(dst,b,d.recipient,target)
  let payload:Uint8Array|undefined
  if(b.key==='Sei'){
    const translator=dst.config.contracts.translator
    check(translator,'Sei 수신 계약을 확인할 수 없습니다.')
    recipientInfo=addr(b,translator)
    payload=new TextEncoder().encode(JSON.stringify({basic_recipient:{recipient:btoa(d.recipient)}}))
  }
  if(origin.chain===b.key&&b.platform==='Evm')await reserve(dst,b,b.bridge,String(target),received)
  const fee=['Sui','Aptos','Cosmwasm'].includes(a.platform)?0n:await (await src.getWormholeCore()).getMessageFee()
  return {...base,fee,receive:formatUnits(received,td),beneficiary:recipientInfo.address.toString(),destToken:b.key==='Algorand'?String(target.toInt()):String(target),
    destSymbol:t.address==='native'&&['Evm','Solana'].includes(a.platform)?'W'+t.symbol:t.symbol,
    manager:a.bridge,dstManager:b.bridge,generate:()=>s.transfer(owner,recipientInfo,token,raw,payload)}
}

function matchVaa(bytes:Uint8Array,kind:Kind,sei:boolean,message:any){
  const v:any=kind==='NTT'?deserialize('Ntt:WormholeTransfer',bytes):
    sei?deserialize('TokenBridge:TransferWithPayload',bytes):deserialize('TokenBridge:Transfer',bytes)
  check(v.signatures.length&&v.emitterChain===message.chain&&v.sequence===message.sequence&&
    v.emitterAddress.toString()===message.emitter.toString(),'증명이 출발 메시지와 다릅니다.')
  return v
}
export function checkDestination(actual:string,expected:string,chain:string,wanted:string){
  check(actual===expected&&chain===wanted,'이 메시지의 수신 주소 또는 도착 체인이 다릅니다. 수령을 중단합니다.')
}
export async function claimJob(kind:Kind,from:string,to:string,hash:string,wallet:string,nearOwner=''):Promise<Job>{
  const a=net(from),b=net(to)
  check(wallet&&/^[a-zA-Z0-9_-]{32,128}$/.test(hash),'출발 거래 번호와 도착 지갑을 확인하세요.')
  const {wh,src,dst}=await runtime(a,b)
  await Promise.all([platformOK(a,src),platformOK(b,dst)])
  let messages:any[]
  if(a.platform==='Evm'){
    check(/^0x[a-fA-F0-9]{64}$/.test(hash),'출발 거래 번호 형식을 확인하세요.')
    messages=[]
    // Some RPCs return null for historical receipts. Only use a matching
    // mainnet and the same canonical Core contract on fallback.
    for(const url of a.rpc){
      try{
        const ctx=url===a.rpc[0]?src:(await runtime({...a,rpc:[url]},b)).src
        await platformOK(a,ctx)
        messages=await ctx.parseTransaction(hash)
      }catch{continue}
      if(messages.length)break
    }
  }else messages=a.key==='Near'?await (await import('./whNear')).nearMessages(hash,nearOwner):await src.parseTransaction(hash)
  if(kind==='NTT'){
    const emitters=new Set(options(kind,from,to).flatMap(t=>t.src?[keyOf(a,t.src.xc)]:[]))
    const known=messages.filter(m=>emitters.has(m.emitter.toString()))
    if(known.length||messages.length!==1)messages=known
  }else if(a.platform==='Evm')messages=messages.filter(m=>m.emitter.toString()===keyOf(a,a.bridge))
  check(messages.length===1&&messages[0].chain===a.key,'출발 거래에서 하나의 확정 메시지를 확인할 수 없습니다.')
  const msg=messages[0]
  const message=[a.wid,msg.emitter.toString().slice(2),msg.sequence].join('/')
  const bytes=await wh.getVaaBytes(msg,6000)
  check(bytes,'출발 메시지가 확인됐습니다. Guardian 서명 대기 중입니다. 잠시 후 다시 조회하세요.')
  const v=matchVaa(bytes,kind,b.key==='Sei',msg),p=v.payload
  const payer=addr(b,wallet).address
  const base={hash,message,fee:0n,beneficiary:wallet}
  const draft={from,to,kind,amount:'',sender:'',recipient:wallet,token:''}
  if(kind==='NTT'){
    const find=()=>options(kind,from,to).find(t=>t.src&&t.dst&&
      keyOf(a,t.src.manager)===p.sourceNttManager.toString()&&keyOf(b,t.dst.manager)===p.recipientNttManager.toString()&&
      keyOf(a,t.src.xc)===msg.emitter.toString())
    if(!find()){
      const token=p.nttManagerPayload.payload.sourceToken.toNative(a.key).toString()
      await (await import('./whPlusSync')).recoverNtt(a,b,token)
    }
    const item=find()
    check(item?.src&&item.dst,'등록된 NTT 관리자와 메시지 발신자가 일치하지 않습니다.')
    const body=p.nttManagerPayload.payload
    checkDestination(body.recipientAddress.toString(),universal(payer),body.recipientChain,b.key)
    check(body.sourceToken.toString()===keyOf(a,item.src.address)&&!body.additionalPayload?.length,'원본 토큰 또는 추가 실행 요청을 확인할 수 없습니다.')
    const {amount,decimals}=body.trimmedAmount
    check(decimals<=Math.min(item.src.decimals,item.dst.decimals,8)&&amount>0n,'수령 수량을 확인하세요.')
    const raw=amount*10n**BigInt(item.dst.decimals-decimals)
    const m=await ntt(dst,item.dst,item.src)
    const done=async()=>Boolean(await m.getIsExecuted(v))
    const complete=await done()
    const queued=!complete&&await m.getIsTransferInboundQueued(v)
    if(queued){
      const q=await m.getInboundQueuedTransfer(a.key,p.nttManagerPayload)
      check(q,'NTT 수령 대기 내역을 확인할 수 없습니다.')
      const when=q.rateLimitExpiryTimestamp*1000
      check(when<=Date.now(),'도착 한도로 수령 대기 중입니다. '+new Date(when).toLocaleString('ko-KR')+' 이후 다시 확인하세요.')
    }
    return {...base,draft:{...draft,token:idOf(item)},complete,queued,done,raw,decimals:item.dst.decimals,token:item.address,symbol:item.symbol,
      destSymbol:item.dst.symbol,receive:formatUnits(raw,item.dst.decimals),destToken:item.dst.address,
      manager:item.src.manager,dstManager:item.dst.manager,
      generate:()=>queued?m.completeInboundQueuedTransfer(a.key,p.nttManagerPayload,payer):m.redeem([v],payer)}
  }
  check(p.to.chain===to&&p.token.amount>0n&&!p.fee,'도착 체인과 수령 조건을 확인하세요.')
  if(a.platform==='Evm')check(msg.emitter.toString()===keyOf(a,a.bridge),'WTT 발신 계약이 다릅니다.')
  if(a.platform==='Solana'){
    const {PublicKey}=await import('@solana/web3.js')
    const [emitter]=PublicKey.findProgramAddressSync([new TextEncoder().encode('emitter')],new PublicKey(a.bridge))
    check(keyOf(a,emitter.toBase58())===msg.emitter.toString(),'WTT 발신 프로그램이 다릅니다.')
  }
  const tb:any=await dst.getTokenBridge(),target=await targetToken(tb,b,p.token)
  const receiving=await recipient(dst,b,wallet,target)
  if(b.key==='Sei'){
    check(dst.config.contracts.translator&&p.to.address.toString()===keyOf(b,dst.config.contracts.translator),'Sei 수신 계약이 다릅니다.')
    const data=JSON.parse(new TextDecoder().decode(p.payload))
    check(JSON.stringify(data)===JSON.stringify({basic_recipient:{recipient:btoa(wallet)}}),'Sei 수신 주소가 다릅니다.')
  }else checkDestination(p.to.address.toString(),universal(receiving.address),to,b.key)
  const decimals=await tokenDecimals(dst,b,target)
  const raw=p.token.amount*10n**BigInt(Math.max(0,decimals-8))
  const done=async()=>Boolean(await tb.isTransferCompleted(v))
  const destToken=b.key==='Algorand'?String(target.toInt()):String(target)
  const symbol=options('WTT',to,from).find(t=>b.platform==='Evm'?t.address.toLowerCase()===destToken.toLowerCase():t.address===destToken)?.symbol||'WTT'
  return {...base,draft,done,complete:await done(),raw,decimals,token:p.token.address.toString(),symbol,
    beneficiary:receiving.address.toString(),receive:formatUnits(raw,decimals),destSymbol:symbol,destToken,
    manager:a.bridge,dstManager:b.bridge,generate:()=>tb.redeem(payer,v,false)}
}
