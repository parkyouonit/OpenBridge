import {
  createPublicClient, fallback, http, erc20Abi, encodeFunctionData, decodeAbiParameters,
  formatUnits, parseUnits, getAddress, isAddress, isHex, zeroAddress, parseAbiParameters,
  keccak256, encodeAbiParameters, toHex, type Address, type Hex,
} from 'viem'
import { network, native, same, type Net, type Token, type LiRecord } from './liCatalog'
import type { WalletProvider } from './wallet'

const endpoint = 'https://li.quest/v1/'
export const reviewMs = 60000
const viewOnly: Address = '0x0000000000000000000000000000000000000001'
const calls = new Map<number,ReturnType<typeof makeClient>>()
function makeClient(n:Net) {
  return createPublicClient({transport:fallback(n.rpc.map(url=>http(url,{timeout:8500,retryCount:0})),{retryCount:0})})
}
export function client(id:number) {
  if (!calls.has(id)) calls.set(id,makeClient(network(id)))
  return calls.get(id)!
}
function ensure(ok:unknown, reason:string): asserts ok {
  if (!ok) throw Error(reason)
}
async function api(path:string, params:Record<string,string>) {
  const r=await fetch(endpoint+path+'?'+new URLSearchParams(params),{
    credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(18000),
  })
  if (r.status===429) throw Error('LI.FI 조회 한도에 도달했습니다. 잠시 후 다시 조회하세요.')
  if (!r.ok) throw Error(path==='quote' ? '지금 이 조합으로 이용할 수 있는 경로가 없습니다. 수량이나 토큰을 바꿔 보세요.' : 'LI.FI 조회에 실패했습니다.')
  return r.json()
}
const cache = new Map<number,Promise<Token[]>>()
const priority=['USDC','USDT','ETH','WETH','WBTC','DAI','USDC.E','USDT0','WSTETH','ARB','LINEA','OP']
function rank(t:Token) {
  const n=priority.indexOf(t.symbol.toUpperCase())
  return n===-1 ? 999 : n
}
export function tokensFor(n:Net,refresh=false) {
  if(refresh)cache.delete(n.id)
  if (!cache.has(n.id)) cache.set(n.id,(async()=>{
    const d=await api('tokens',{chains:String(n.id)})
    const list:Token[]=d.tokens?.[n.id]
    ensure(Array.isArray(list),'체인의 토큰 목록이 없습니다.')
    const result=new Map<string,Token>()
    for(const t of list) {
      if(t.chainId!==n.id || !isAddress(t.address,{strict:false}) || same(t.address,zeroAddress) ||
        !Number.isInteger(t.decimals) || t.decimals<0 || t.decimals>36 || !t.symbol || t.symbol.length>40 ||
        /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(t.symbol)) continue
      const key=t.address.toLowerCase()
      if(!result.has(key))result.set(key,{...t,address:getAddress(key)})
    }
    ensure(result.size>0,'유효한 토큰 목록이 없습니다.')
    return [native(n),...Array.from(result.values()).sort((a,b)=>rank(a)-rank(b)||a.symbol.localeCompare(b.symbol))]
  })().catch(e=>{cache.delete(n.id);throw e}))
  return cache.get(n.id)!
}
export function rawAmount(amount:string, token:Token) {
  ensure(/^\d+(?:\.\d+)?$/.test(amount) && amount.length<=80 &&
    (amount.split('.')[1]?.length||0)<=token.decimals, '수량과 소수 자릿수를 확인하세요.')
  const raw=parseUnits(amount,token.decimals)
  ensure(raw>0n && raw<2n**256n,'전송 수량을 확인하세요.')
  return raw
}
export type Intent = { from:Token; to:Token; amount:string; account?:Address; order:'RECOMMENDED'|'FASTEST' }
type Fee = {name?:string; amount:string; token:Token; included?:boolean; amountUSD?:string}
type Step = {
  tool:string; toolDetails?:{name?:string}; action:{fromChainId:number;toChainId:number;fromToken:Token;toToken:Token;
    fromAmount:string;fromAddress:string;toAddress:string;slippage:number}
  estimate:{fromAmount:string; approvalAddress:string;toAmount:string;toAmountMin:string;feeCosts?:Fee[];gasCosts?:Fee[];executionDuration:number}
  transactionRequest:{to:Address;from:Address;chainId:number;data:Hex;value:Hex}
}
const bridgeTuple='(bytes32 id,string bridge,string integrator,address referrer,address sending,address receiver,uint256 amount,uint256 dest,bool swap,bool destCall)'
const bridgeABI=parseAbiParameters(bridgeTuple+' bridge')
const swapABI=parseAbiParameters(bridgeTuple+' bridge,(address callTo,address approveTo,address sending,address receiving,uint256 amount,bytes callData,bool requiresDeposit)[] swaps')
// LI.FI src/Facets at the same revision as liCatalog. Each row contains
// the direct bridge selector, the swap+bridge selector and the remaining ABI types.
const facets = [
  ['Centrifuge', '0x0315138f', '0x8fd4d4dd', '(uint256,address)'],
  ['Eco', '0x05c54990', '0x8352664c', '(bytes,address,uint64,uint64,bytes,bytes32,address,uint256,bytes)'],
  ['Superset', '0x0691ff78', '0xf26e657f', '(bytes,uint256,address,address,uint256,uint32,bytes,uint256)'],
  ['RelayDepository', '0x092e8fa4', '0xa3443faa', '(bytes32,address)'],
  ['ThorSwap', '0x2541ec57', '0xad673d88', '(address,string,uint256)'],
  ['DeBridgeDln', '0x4004633e', '0x2c7d2db0', '(bytes,bytes,bytes,uint256)'],
  ['MegaETHBridge', '0x4213dfff', '0x22256e89', '(address,uint32,bool)'],
  ['NEARIntents', '0x4698f032', '0x02631b09', '(bytes32,bytes32,address,bytes32,uint256,uint256,address,bytes)'],
  ['Garden', '0x5f9af35d', '0x76ad76fe', '(address,address,uint256,bytes32,bytes32)'],
  ['Unit', '0x64261d58', '0x21a3af52', '(address,bytes,uint256)'],
  ['M0', '0x65782c4b', '0xb9eaf86d', '(bytes32,address,address,bytes32,bytes32,uint128,uint32)'],
  ['Frax', '0x678786ea', '0x07b8e4c7', '(address,uint32,uint256,address,bytes32)'],
  ['Glacis', '0x6f9206ba', '0x9c4b6dd9', '(bytes32,address,uint256,bytes32)'],
  ['OmniBridge', '0x782621d8', '0x95726782', ''],
  ['AcrossV4', '0xa1f1ce43', '0x1794958f', '(bytes32,bytes32,bytes32,bytes32,uint256,uint128,bytes32,uint32,uint32,uint32,bytes)'],
  ['PolygonBridge', '0xaf62c7d6', '0xb4f37581', ''],
  ['Mayan', '0xb4875292', '0x80c65808', '(bytes32,address,bytes,address,bytes,address,uint256,address,uint256)'],
  ['ArbitrumBridge', '0xc9851d0b', '0x3cc9517b', '(uint256,uint256,uint256)'],
  ['OptimismBridge', '0xce8a97a5', '0x5bb5d448', '(address,uint32,bool)'],
  ['Symbiosis', '0xe23b7a08', '0xc46059b2', '(address,bytes32,bytes,bytes,address,address,address[],address,bytes,bool,address,address,bytes,uint256,uint256,bytes)'],
  ['LayerSwap', '0xee9e98e0', '0x4c279d6b', '(bytes32,address,address,bytes32,bytes,uint256)'],
  ['PolymerCCTP', '0xf434d6ca', '0x17917a4e', '(uint256,uint256,bytes32,bytes32,uint32,address,bytes)'],
  ['GnosisBridge', '0xf66fe519', '0x7bf96e0a', ''],
]
const methods = new Map<string,{name:string;swap:boolean;extra:string}>(facets.flatMap(([name,direct,swap,extra])=>[
  [direct,{name,swap:false,extra}] as const,
  [swap,{name,swap:true,extra}] as const,
]))
function verifyMethod(bytes:Hex, swapped:boolean, owner:Address, target:Token, minimum:bigint, tool:string) {
  const m=methods.get(bytes.slice(0,10).toLowerCase())
  if(!m || swapped!==m.swap)throw Error()
  const args=parseAbiParameters([bridgeTuple,swapped?'(address,address,address,address,uint256,bytes,bool)[]':'',m.extra].filter(Boolean).join(','))
  const encoded=('0x'+bytes.slice(10)) as Hex
  const decoded=decodeAbiParameters(args,encoded)
  if(encodeAbiParameters(args,decoded)!==encoded.toLowerCase())throw Error()
  const detail=decoded[swapped?2:1] as unknown[]
  const padded=(a:Address)=>'0x'+a.slice(2).padStart(64,'0')
  if(m.name==='AcrossV4' && (tool!=='across'||!same(detail[0],padded(owner))||!same(detail[1],padded(owner))||
    (target.address!==zeroAddress&&!same(detail[3],padded(target.address)))||
    (detail[4] as bigint)<minimum||detail[10]!=='0x'))throw Error()
  if(m.name==='LayerSwap' && (tool!=='layerswap'||!same(detail[2],owner)))throw Error()
}
function validToken(t:Token,got:Token) {
  return got?.chainId===t.chainId && same(t.address,got.address) && t.decimals===got.decimals
}
export type Call = { to:Address; data:Hex; value:bigint }
export function fingerprint(t:Call) {
  return keccak256(encodeAbiParameters([{type:'address'},{type:'bytes'},{type:'uint256'}],[t.to,t.data,t.value]))
}
// Decode the canonical BridgeData / LibSwap fields as in LI.FI CalldataVerificationFacet.
// Only direct-to-user EVM bridge calls are accepted. No arbitrary destination callbacks.
export function validateQuote(i:Intent,x:Step) {
  const n=network(i.from.chainId),dest=network(i.to.chainId), owner=i.account||viewOnly
  const a=x.action,e=x.estimate,t=x.transactionRequest,amount=rawAmount(i.amount,i.from)
  ensure(n.id!==239&&dest.id!==239,'TAC 전송은 일시 중지됐습니다.')
  ensure(n.id!==dest.id && a?.fromChainId===n.id && a.toChainId===dest.id &&
    validToken(i.from,a.fromToken) && validToken(i.to,a.toToken) &&
    same(a.fromAddress,owner) && same(a.toAddress,owner) &&
    a.fromAmount===String(amount) && e?.fromAmount===String(amount) &&
    Number(a.slippage)>=0 && Number(a.slippage)<=0.005,'체인·토큰·수량 또는 지갑이 견적과 다릅니다.')
  ensure(t && Number(t.chainId)===n.id && same(t.from,owner) && same(t.to,n.diamond) &&
    (i.from.address===zeroAddress || same(e.approvalAddress,n.diamond)) &&
    isHex(t.data) && t.data.length>10 && t.data.length<200000 && /^0x[\da-f]+$/i.test(t.value),
    '공식 LI.FI 라우터와 승인 대상 또는 거래 형식을 확인할 수 없습니다.')
  ensure(BigInt(e.toAmountMin)>0n && BigInt(e.toAmount)>=BigInt(e.toAmountMin) &&
    /^[a-z0-9_-]{1,64}$/i.test(x.tool) && !/^(wh_|native_|debridge_dln$)/i.test(x.tool) && e.gasCosts?.length,'수령량 또는 수수료를 확인할 수 없습니다.')
  let sendToken,sendAmount
  try {
    const data=('0x'+t.data.slice(10)) as Hex
    const [b]=decodeAbiParameters(bridgeABI,data) as unknown as [{bridge:string;dest:bigint;receiver:string;destCall:boolean;swap:boolean;sending:string;amount:bigint}]
    if (!same(b.receiver,owner)||b.dest!==BigInt(dest.id)||b.destCall||!same(b.bridge,x.tool)||!b.amount) throw Error()
    verifyMethod(t.data,b.swap,owner,i.to,BigInt(e.toAmountMin),x.tool)
    sendToken=b.sending;sendAmount=b.amount
    if(b.swap){
      const [,swaps]=decodeAbiParameters(swapABI,data) as unknown as [unknown,{sending:string;amount:bigint;requiresDeposit:boolean}[]]
      if(!swaps[0]?.requiresDeposit||swaps.slice(1).some(s=>s.requiresDeposit)) throw Error()
      sendToken=swaps[0].sending;sendAmount=swaps[0].amount
    }
  } catch {throw Error('수신자와 전송 내용을 검증할 수 없는 경로입니다. 다른 경로를 선택하세요.')}
  const extra=(e.feeCosts||[]).filter(f=>!f.included)
  ensure(extra.every(f=>f.token.chainId===n.id && same(f.token.address,zeroAddress)),'별도 토큰 결제 경로는 지원하지 않습니다.')
  const allowedValue=extra.reduce((s,f)=>s+BigInt(f.amount),i.from.address===zeroAddress?amount:0n)
  ensure(same(sendToken,i.from.address)&&sendAmount===amount && BigInt(t.value)===allowedValue,
    '실제 출금 토큰·수량 또는 추가 비용이 견적과 다릅니다.')
  const call:Call={to:getAddress(n.diamond),data:t.data,value:allowedValue}
  return {i,tool:x.tool,label:x.toolDetails?.name||x.tool,amount,call,time:Date.now(),
    expected:formatUnits(BigInt(e.toAmount),i.to.decimals),minimum:formatUnits(BigInt(e.toAmountMin),i.to.decimals),
    seconds:e.executionDuration,fees:(e.feeCosts||[]).map(f=>({name:f.name||'경로 수수료',cost:feeText(f),included:f.included})),
    gas:e.gasCosts.map(feeText)}
}
function feeText(f:Fee) {
  ensure(Number.isInteger(f.token.decimals)&&f.token.decimals<=36&&f.token.decimals>=0&&BigInt(f.amount)>=0n,'비용 단위를 확인할 수 없습니다.')
  return formatUnits(BigInt(f.amount),f.token.decimals)+' '+f.token.symbol
}
export async function quote(i:Intent) {
  const address=i.account||viewOnly
  const q=await api('quote',{fromChain:String(i.from.chainId),toChain:String(i.to.chainId),
    fromToken:i.from.address,toToken:i.to.address,fromAmount:String(rawAmount(i.amount,i.from)),
    fromAddress:address,toAddress:address,order:i.order,slippage:'0.005',allowDestinationCall:'false',integrator:'openbridge'})
  return validateQuote(i,q)
}
export type Quote = ReturnType<typeof validateQuote> & {spender?:Address|null;ticket?:import('./officialTokenEngine').Ticket}
function approvalTarget(q:Quote){
  if(q.tool!=='native_bridge'||q.spender===undefined)return q.call.to
  return q.spender
}
export async function networkCost(tool:string,id:number,account:Address,call:Call,gas:bigint,gasPrice:bigint){
  const c=client(id),n=network(id)
  let networkFee=gas*gasPrice
  if((tool==='native_bridge'&&[10,8453,5000].includes(n.id)) || (tool==='wh_wtt'&&[10,8453,130,480,57073].includes(n.id))){
    const {serializeTransaction}=await import('viem')
    const wire=serializeTransaction({...call,chainId:n.id,type:'eip1559',maxFeePerGas:gasPrice,gas,nonce:await c.getTransactionCount({address:account})})
    networkFee+=await c.readContract({address:'0x420000000000000000000000000000000000000f',
      abi:[{type:'function',name:'getL1Fee',inputs:[{name:'data',type:'bytes'}],outputs:[{name:'fee',type:'uint256'}],stateMutability:'view'}],
      functionName:'getL1Fee',args:[wire]})
  }
  return networkFee
}
// The DAO predates ERC-20 metadata. Its fallback returns 1, while the Optimism token list specifies 16.
export async function canonicalDecimals(q:Quote,t:Token,value:number){
  const peer=t===q.i.from?q.i.to:q.i.from
  if(value!==1||q.tool!=='native_bridge'||t.chainId!==1||peer.chainId!==10||t.decimals!==16||peer.decimals!==16||
    !same(t.address,'0xBB9bc244D798123fDe783fCc1C72d3Bb8C189413')||!same(peer.address,'0xd8f365c2c85648f9B89D9f1BF72C0aE4b1C36cFD'))return value
  const code=await client(1).getCode({address:t.address})
  ensure(code&&keccak256(code)==='0x6a5d24750f78441e56fec050dc52fe8e911976485b7472faac7464a176a67caa','TheDAO 원본 코드가 다릅니다.')
  return 16
}
export async function inspect(q:Quote) {
  const {from,to,account}=q.i,n=network(from.chainId),c=client(n.id),d=client(to.chainId)
  ensure(account && !same(account,viewOnly),'실제 출발 지갑으로 다시 조회하세요.')
  const token=from.address!==zeroAddress,spender=approvalTarget(q)
  const [chain,other,sourceDecimals,destDecimals,balance,nativeBalance,allowance,gasPrice]=await Promise.all([
    c.getChainId(),d.getChainId(),
    token ? c.readContract({address:from.address,abi:erc20Abi,functionName:'decimals'}) : n.decimals,
    to.address===zeroAddress?network(to.chainId).decimals:d.readContract({address:to.address,abi:erc20Abi,functionName:'decimals'}),
    token ? c.readContract({address:from.address,abi:erc20Abi,functionName:'balanceOf',args:[account]}) : undefined,
    c.getBalance({address:account}),
    token&&spender ? c.readContract({address:from.address,abi:erc20Abi,functionName:'allowance',args:[account,spender]}) : undefined,
    c.getGasPrice(),
  ])
  ensure(chain===n.id&&other===to.chainId&&from.decimals===await canonicalDecimals(q,from,sourceDecimals)&&to.decimals===await canonicalDecimals(q,to,destDecimals),'RPC 네트워크나 토큰 자릿수가 다릅니다.')
  ensure((balance??nativeBalance)>=q.amount,'출발 지갑 토큰 잔고가 부족합니다.')
  const approve=allowance!==undefined && allowance<q.amount
  if(approve&&allowance&&same(from.address,'0xdac17f958d2ee523a2206206994597c13d831ec7'))throw Error('기존 USDT 승인액이 부족합니다. 지갑에서 이 계약의 승인을 0으로 취소한 뒤 다시 확인하세요.')
  const call:Call=approve ? {to:from.address,data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[spender!,q.amount]}),value:0n}:q.call
  const [gas,sim]=await Promise.all([c.estimateGas({account,...call}),c.call({account,...call})])
  ensure(!approve || !sim.data || sim.data==='0x' || BigInt(sim.data)===1n,'토큰 사용 승인을 거절한 계약입니다.')
  const networkFee=await networkCost(q.tool,n.id,account,call,gas,gasPrice)
  ensure(gas>0n && gasPrice>0n && nativeBalance>=q.call.value+networkFee,'출발 지갑 네트워크 수수료가 부족합니다.')
  return {approve,call,networkFee,balance:balance??nativeBalance,allowance}
}
export type Check = Awaited<ReturnType<typeof inspect>>
export async function walletMatches(p:WalletProvider,account:Address,id:number) {
  const [accounts,chain]=await Promise.all([p.request({method:'eth_accounts'}),p.request({method:'eth_chainId'})])
  ensure(Array.isArray(accounts)&&same(accounts[0],account)&&Number(chain)===id,'출발 계정과 네트워크를 다시 확인하세요.')
}
export async function requestSignature(p:WalletProvider,q:Quote,check:Check,official=false,wormhole=false) {
  const account=q.i.account
  ensure(wormhole===(q.tool==='wh_wtt'),'Wormhole 탭에서 경로를 다시 확인하세요.')
  const dln=q.tool==='debridge_dln'
  if(dln)await (await import('./dln')).checkDln(q)
  if(wormhole)(await import('./wormhole')).verifyWh(q)
  if(official)(await import('./officialBridge')).verifyCanonical(q)
  ensure(account && !same(account,viewOnly) && official===(q.tool==='native_bridge') && Date.now()-q.time<reviewMs,'견적을 새로 조회하세요.')
  await walletMatches(p,account,q.i.from.chainId)
  const t=check.call,spender=approvalTarget(q)
  ensure(!check.approve||spender,'사용 승인 대상이 없습니다.')
  const expected:Call = check.approve ? {to:q.i.from.address,value:0n,data:encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[spender!,q.amount]})} : q.call
  ensure((!check.approve || q.i.from.address!==zeroAddress) && (official || wormhole || dln || same(q.call.to,network(q.i.from.chainId).diamond)) && fingerprint(t)===fingerprint(expected) && Date.now()-q.time<reviewMs,
    '서명 내용이나 견적 유효 시간을 다시 확인하세요.')
  const hash=await p.request({method:'eth_sendTransaction',params:[{from:account,to:t.to,data:t.data,value:toHex(t.value),chainId:toHex(q.i.from.chainId)}]})
  ensure(typeof hash==='string'&&/^0x[0-9a-f]{64}$/i.test(hash),'지갑에서 거래 결과를 확인하세요.')
  return hash
}

export async function matchReceipt(r:LiRecord,hash:string) {
  ensure(/^0x[0-9a-f]{64}$/i.test(hash),'출발 거래 해시 전체를 확인하세요.')
  const c=client(r.fromChain)
  const [chain,tx,receipt]=await Promise.all([
    c.getChainId(),c.getTransaction({hash:hash as Hex}),c.getTransactionReceipt({hash:hash as Hex}),
  ])
  const block=await c.getBlock({blockHash:receipt.blockHash})
  ensure(chain===r.fromChain && tx.to && same(tx.from,r.sender) && same(tx.hash,hash) &&
    tx.blockHash===receipt.blockHash && Number(block.timestamp)*1000>=r.time-90000 &&
    fingerprint({to:tx.to,data:tx.input,value:tx.value})===r.digest,'요청한 거래와 영수증이 다릅니다.')
  return {...r,tx:hash,source:receipt.status==='success'?'success':'failed'} as LiRecord
}
export function delivery(r:LiRecord,x:any):LiRecord {
  if (r.source!=='success'||r.kind!=='eth-send'||r.arrival!=='waiting'||!r.tx||
      !same(x?.sending?.txHash,r.tx)||Number(x.sending.chainId)!==r.fromChain) return r
  if(x.status==='FAILED')return {...r,arrival:'failed'}
  if(x.status!=='DONE')return r
  if(x.substatus==='REFUNDED')return {...r,arrival:'failed',outcome:'refunded'}
  if(!/^0x[0-9a-f]{64}$/i.test(x.receiving?.txHash)||Number(x.receiving?.chainId)!==r.toChain ||
    !same(x.toAddress,r.recipient))return r
  if(x.substatus==='PARTIAL')return {...r,arrival:'failed',destinationHash:x.receiving.txHash,outcome:'partial'}
  if(x.substatus!=='COMPLETED' || !same(x.receiving?.token?.address,r.receiveToken))return r
  return {...r,arrival:'success',destinationHash:x.receiving.txHash}
}
export async function trackLi(r:LiRecord) {
  if(!r.tx)return r
  if(r.source==='submitted')return matchReceipt(r,r.tx)
  if(r.source!=='success'||r.kind!=='eth-send'||r.arrival!=='waiting')return r
  if(r.tool==='debridge_dln')return (await import('./dln')).trackDln(r)
  if(/^(native|wh)_/.test(r.tool))return r
  return delivery(r,await api('status',{txHash:r.tx,bridge:r.tool,fromChain:String(r.fromChain),toChain:String(r.toChain)}))
}
