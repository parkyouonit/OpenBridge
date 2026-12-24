import {
  decodeAbiParameters, encodeAbiParameters, erc20Abi, formatUnits, getAddress, isHex, keccak256, pad, parseAbi,
  parseAbiParameters, parseEventLogs, parseUnits, zeroAddress, type Address, type Hex,
} from 'viem'
import { network, same, type LiRecord, type Token } from './liCatalog'
import { client, fingerprint, rawAmount, type Intent, type Quote } from './liEngine'
import config from './dlnRoutes.json'

export const dlnPairs=config.pairs as {from:Token;to:Token}[]
export const dlnPair=(a:number,b:number,x:string,y:string)=>dlnPairs.find(p=>p.from.chainId===a&&p.to.chainId===b&&same(x,p.from.address)&&same(y,p.to.address))
const sources:Record<number,{forwarder:string;source:string;middle:string;ref:string;routers:Record<string,string>}>=config.contracts
const pins:Record<string,{hash:string;impl?:string;logic:string;fee?:string}>=config.pins
const orderAbi=parseAbiParameters('(address,uint256,bytes,uint256,uint256,bytes,address,bytes,bytes,bytes,bytes),uint64,bytes,uint32,bytes,bytes')
const forwardAbi=parseAbiParameters('address,uint256,bytes,address,bytes,address,uint256,address,address,bytes')
const feeAbi=parseAbi(['function globalFixedNativeFee() view returns(uint256)'])
const reviewed=new WeakMap<Quote,{router:Address;digest:Hex;account:Address;amount:bigint;from:Token;to:Token}>()
const check:(condition:unknown)=>asserts condition=condition=>{
  if(!condition)throw Error('deBridge의 계약, 수량 또는 주문 수령 조건이 변경돼 요청을 중단했습니다.')
}
const endpoint='https://dln.debridge.finance/v1.0/dln/'
const options={cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'} as const
function checkToken(expected:Token,t:Token) {
  return !!t&&expected.chainId===t.chainId&&same(expected.address,t.address)&&expected.decimals===t.decimals
}
// Each swap has a distinct encoding. Pin the executor as well as the router.
// A token or amount found in an unrelated byte string is not an authorization.
function checkSwap(swap:Hex,asset:Address,amount:bigint,mid:Address,give:bigint,recipient:string) {
  const method=swap.slice(0,10), body=('0x'+swap.slice(10)) as Hex
  const raw=body.slice(2)
  const word=(hex:string)=>BigInt('0x'+hex)
  const sufficient=(min:bigint)=>min>0n&&min+1n>=give
  const output=(data:string)=>{
    check(data.startsWith('0x1fff991f')&&data.length>=202&&
      word(data.slice(10,74))===BigInt(recipient)&&word(data.slice(74,138))===BigInt(mid))
    return word(data.slice(138,202))
  }
  if(method==='0x2213bc0b'){
    const abi=parseAbiParameters('address,address,uint256,address,bytes'),parts=decodeAbiParameters(abi,body)
    const [exec,input,qty,payer,call]=parts
    check(encodeAbiParameters(abi,parts)===body&&exec==='0xD2666EF1f105e504034cf87af517a121C59f46f4'&&
      payer===exec&&asset===input&&amount===qty&&sufficient(output(call)))
  }else if(method==='0x1cff79cd'){
    const abi=parseAbiParameters('address,bytes'),parts=decodeAbiParameters(abi,body)
    const [exec,call]=parts
    check(encodeAbiParameters(abi,parts)===body&&exec==='0xcF9c0BbB0cF78E198a4269b2e4c36c941af3d967'&&
      same(call.slice(0,42),asset)&&word(call.slice(42,106))===amount&&output('0x'+call.slice(106))>0n)
  }else if(method==='0x3f0bde25'){
    const exec='939e398d2c31b0757d009222de99c6e461d3de15'
    check(raw.startsWith('799a'+exec)&&word(raw.slice(44,76))===amount&&sufficient(word(raw.slice(76,108)))&&
      raw.slice(108,150)==='05'+exec&&same('0x'+raw.slice(150,190),recipient)&&
      same('0x'+raw.slice(190,230),asset)&&same('0x'+raw.slice(230,270),mid))
  }else if(method==='0xe21fd0e9'){
    const abi=parseAbiParameters('(address,address,bytes,(address,address,address[],uint256[],address[],uint256[],address,uint256,uint256,uint256,bytes),bytes)')
    const parts=decodeAbiParameters(abi,body)
    const [[executor,approval,,[input,out,payees,values,fees,charges,dest,qty,min,flags,permit]]]=parts
    check(encodeAbiParameters(abi,parts)===body&&executor==='0x8F10B468b06c6FD214B65F87778827F7D113f996'&&
      approval===zeroAddress&&asset===input&&mid===out&&payees.length===1&&payees[0]===executor&&
      values.length===1&&values[0]===amount&&!fees.length&&!charges.length&&qty===amount&&
      same(dest,recipient)&&sufficient(min)&&flags===512n&&permit==='0x')
  }else check(false)
}
// Decode both layers of the exact-input swap and DLN order. No permits, arbitrary
// destination calls, affiliate transfers or delegated cancellation rights.
export function validateDln(i:Intent,r:any):Quote {
  const {from,to,account}=i,pair=dlnPair(from.chainId,to.chainId,from.address,to.address)
  const cfg=sources[from.chainId],n=network(from.chainId),e=r?.estimation,t=r?.tx
  check(pair&&account&&account!==zeroAddress&&cfg&&checkToken(pair.from,from)&&checkToken(pair.to,to))
  const amount=rawAmount(i.amount,from)
  check(checkToken(from,e?.srcChainTokenIn)&&checkToken(to,e?.dstChainTokenOut)&&
    !e.srcChainTokenIn.mutatedWithOperatingExpense&&BigInt(e.srcChainTokenIn.amount)===amount&&
    same(t?.to,cfg.forwarder)&&isHex(t.data)&&t.data.length<120000&&t.data.startsWith('0x4d8160ba'))
  const data=('0x'+t.data.slice(10)) as Hex
  const decoded=decodeAbiParameters(forwardAbi,data)
  const [asset,input,permit,router,swap,mid,give,ref,source,call]=decoded
  check(encodeAbiParameters(forwardAbi,decoded)===data.toLowerCase()&&same(asset,from.address)&&amount===input&&
    permit==='0x'&&cfg.routers[router]===swap.slice(0,10)&&same(ref,cfg.ref)&&same(source,cfg.source)&&
    same(mid,cfg.middle)&&same(mid,e.srcChainTokenOut.address)&&e.srcChainTokenOut.chainId===from.chainId&&
    give>0n&&give===BigInt(e.srcChainTokenOut.amount)&&call.startsWith('0xb9303701'))
  checkSwap(swap,asset,input,mid,give,cfg.forwarder)
  const inner=('0x'+call.slice(10)) as Hex
  const order=decodeAbiParameters(orderAbi,inner)
  const [[inToken,inQty,outToken,outQty,id,receiver,patch,authority,taker,beneficiary,external],salt,affiliate,code,sign,meta]=order
  check(encodeAbiParameters(orderAbi,order)===inner.toLowerCase()&&inToken===mid&&inQty===give&&
    same(outToken,to.address)&&outQty===BigInt(e.dstChainTokenOut.amount)&&id===BigInt(to.chainId)&&
    same(receiver,account)&&same(patch,account)&&same(authority,account)&&
    (taker==='0x'||taker==='0x555ce236c0220695b68341bc48c68d52210cc35b')&&
    beneficiary==='0x'&&external==='0x'&&affiliate==='0x'&&sign==='0x'&&code===0&&
    salt===BigInt(r.order.salt)&&meta===r.order.metadata.toLowerCase()&&meta.length<=514)
  if(outQty*100n*10n**BigInt(from.decimals)<amount*97n*10n**BigInt(to.decimals)||
    !Number.isFinite(r.usdPriceImpact)||Math.abs(r.usdPriceImpact)>3)
    throw Error('교환 가격 영향 또는 예상 수량 감소가 3%를 초과해 주문할 수 없습니다.')
  const fee=BigInt(t.value)
  check(fee>0n&&fee===BigInt(r.fixFee)&&String(fee)===pins[from.chainId+'-'+source]?.fee)
  const credit=formatUnits(outQty,to.decimals)
  const q:Quote={i,amount,tool:'debridge_dln',label:'deBridge · USDC 경유 교환',time:Date.now(),
    expected:credit,minimum:credit,seconds:Number(r.order.approximateFulfillmentDelay)||60,
    fees:[{name:'주문 수수료',cost:formatUnits(fee,n.decimals)+' '+n.symbol,included:false}],
    gas:[],call:{to:getAddress(cfg.forwarder),value:fee,data:t.data}}
  reviewed.set(q,{router,digest:fingerprint(q.call),account,amount,from:pair.from,to:pair.to})
  return q
}
export async function checkDln(q:Quote){
  const proof=reviewed.get(q)
  check(proof&&q.i.account===proof.account&&q.amount===proof.amount&&q.amount===rawAmount(q.i.amount,q.i.from)&&
    checkToken(proof.from,q.i.from)&&checkToken(proof.to,q.i.to)&&proof.digest===fingerprint(q.call))
  const id=proof.from.chainId,c=client(id),cfg=sources[id]
  await Promise.all([cfg.forwarder,cfg.source,proof.router].map(async s=>{
    const address=getAddress(s),pin=pins[id+'-'+address]
    check(pin)
    const [code,slot,logic]=await Promise.all([
      c.getCode({address}),pin.impl&&c.getStorageAt({address,slot:'0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'}),
      pin.impl&&c.getCode({address:getAddress(pin.impl)}),
    ])
    check(code&&keccak256(code)===pin.hash&&(!pin.impl||logic&&keccak256(logic)===pin.logic&&slot===pad(getAddress(pin.impl)).toLowerCase()))
  }))
  check(await c.readContract({address:getAddress(cfg.source),abi:feeAbi,functionName:'globalFixedNativeFee'})===q.call.value)
}
export async function dlnQuote(i:Intent){
  const {account,from,to}=i
  if(!account)throw Error('deBridge 주문 확인을 위해 출발 지갑을 연결하세요.')
  check(dlnPair(from.chainId,to.chainId,from.address,to.address))
  const p=new URLSearchParams({srcChainId:String(from.chainId),srcChainTokenIn:from.address,srcChainTokenInAmount:String(rawAmount(i.amount,from)),
    dstChainId:String(to.chainId),dstChainTokenOut:to.address,dstChainTokenOutAmount:'auto',prependOperatingExpenses:'false',
    srcChainOrderAuthorityAddress:account,dstChainTokenOutRecipient:account,dstChainOrderAuthorityAddress:account,senderAddress:account})
  const r=await fetch(endpoint+'order/create-tx?'+p,{...options,signal:AbortSignal.timeout(16000)})
  if(!r.ok)throw Error('deBridge에서 이 지갑과 수량의 주문을 제공하지 않습니다. 수량과 지원 여부를 확인하세요.')
  const q=validateDln(i,await r.json())
  await checkDln(q)
  return q
}
export async function trackDln(r:LiRecord):Promise<LiRecord>{
  if(!r.tx||!/^0x[a-f0-9]{64}$/i.test(r.tx)||!same(r.recipient,r.sender))return r
  const pair=dlnPair(r.fromChain,r.toChain,r.token,r.receiveToken)
  if(!pair)return r
  const res=await fetch('https://dln-api.debridge.finance/api/Orders/creationTxHash/'+r.tx,{...options,signal:AbortSignal.timeout(10000)})
  if(!res.ok)return r
  const x=await res.json(),offer=x?.takeOfferWithMetadata,hash=x?.fulfilledDstEventMetadata?.transactionHash?.stringValue
  if(!['Fulfilled','SentUnlock','ClaimedUnlock'].includes(x?.state)||!/^0x[0-9a-f]{64}$/i.test(hash)||
    !same(x.createdSrcEventMetadata?.transactionHash?.stringValue,r.tx)||!same(x.receiverDst?.stringValue,r.sender)||
    Number(offer?.chainId?.stringValue)!==r.toChain||!same(offer.tokenAddress?.stringValue,r.receiveToken))return r
  const c=client(r.toChain),receipt=await c.getTransactionReceipt({hash})
  if(receipt.status!=='success'||!same(receipt.transactionHash,hash)||await c.getChainId()!==r.toChain)return r
  const sent=parseUnits(r.amount,pair.from.decimals)
  const logs=parseEventLogs({abi:erc20Abi,eventName:'Transfer',logs:receipt.logs})
  const paid=logs.some(l=>same(l.address,r.receiveToken)&&same(l.args.to,r.recipient)&&
    l.args.value*100n*10n**BigInt(pair.from.decimals)>=sent*97n*10n**BigInt(pair.to.decimals))
  return paid?{...r,arrival:'success',destinationHash:hash}:r
}
