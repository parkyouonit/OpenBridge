import {
  encodeAbiParameters, decodeAbiParameters, parseAbiParameters, concat, getAddress, formatEther, formatUnits,
  keccak256, toHex, stringToHex, zeroAddress, type Address, type Hex,
} from 'viem'
import { type Pair, requirePair } from './officialAssets'
import { client, fingerprint, rawAmount, type Quote, type Intent, type Call } from './liEngine'
import { network, same } from './liCatalog'
import { canonicalTool, enc, read, fraxtalPortal, routers, scrollQueue, scrollMessenger } from './officialBridge'

const address=(v:string)=>getAddress(v.toLowerCase())
export const lineaTokens=[address('0x051F1D88f0aF5763fB888eC4378b4D8B29ea3319'),address('0x353012dc4a9A6cF55c941bADC267f82004A8ceB9')]
const arb:Record<number,Address[]>={
  42161:[address('0x72Ce9c846789fdB6fC1f34aC4AD25Dd9ef7031ef'),address('0x5288c571Fd7aD117beA99bF60FE0846C4E84F933')],
  42170:[address('0xC840838Bc438d73C16c2f8b22D2Ce3669963cD48'),address('0x21903d3F8176b1a0c17E953Cd896610Be9fFDFa8')],
}
export const zkRouter=address('0x0000000000000000000000000000000000010003')
const zkShared=address('0x8829ad80e425c646dab305381ff105169feece56')
export const zkVault=address('0xbed1eb542f9a5aa6419ff3deb921a372681111f6')
export const zkVault2=address('0x0000000000000000000000000000000000010004')
const gas=300000
const pack=(args:string,values:readonly unknown[])=>encodeAbiParameters(parseAbiParameters(args),values)
function assert(value:unknown,reason='공식 브릿지 매핑이 변경되었거나 현재 지원되지 않습니다.'):asserts value{
  if(!value)throw Error(reason)
}
export const posManager:Address='0xA0c68C638235ee32657e8f720a23ceC1bFc77C77'
export const posChild:Address='0xA6FA4fB5f76172d178d61B04b0ecd319C5d1C0aa'
const posERC20:Address='0x40ec5B33f54e0E8A33A975908C5BA1c14e5BbbDf'
const posMint:Address='0x9923263fA127b3d1484cFD649df8f1831c2A74e4'
export function endpoints(p:Pair):readonly Address[]{
  if(p.mode==='pos')return [posManager,p.two.address]
  if(p.mode==='fraxGas')return [fraxtalPortal,'0x4200000000000000000000000000000000000016']
  if(p.mode==='linea'||p.mode==='lineaNative')return lineaTokens
  if(p.mode==='arb')return arb[p.id]
  if(p.mode==='customOp'||p.mode==='snx')return [p.parent!,p.child!]
  if(p.mode==='zk'||p.mode==='zkNative')return [routers[324][0],zkRouter]
  return routers[p.id]
}
export function spender(p:Pair,deposit:boolean):Address|null {
  if(p.mode==='pos')return deposit?p.parent!:null
  if(p.mode==='opNative')return deposit?null:endpoints(p)[1]
  if(deposit){
    if(p.mode==='arb')return [
      '0xcad7828a19b363a2b44717afb1786b5196974d8e','0xa430a792c14d3e49d9d00fd7b4ba343f516fbb81',
      '0x7040876a31b4767fea173e5cc04010f2cfb89ff0',
    ].includes(p.child!.toLowerCase())?null:p.parent!
    if(p.mode==='zkNative')return null
    if(p.mode==='zk')return zkShared
    return endpoints(p)[0]
  }
  if(p.mode==='linea'||p.mode==='lineaNative')return lineaTokens[1]
  if(p.mode==='zkNative')return zkVault2
  // Reverse gateways, burnFrom and wrapped assets use an allowance on L2.
  if((p.mode==='scroll'||p.mode==='arb')&&p.child&&[
    '0xcad7828a19b363a2b44717afb1786b5196974d8e','0x65e1a5e8946e7e87d9774f5288f41c30a99fd302',
    '0x6d2457a4ad276000a615295f7a80f79e48ccd318','0xdfea658fa9bd311d6629f46baa775580a7ff80ad',
    '0xa430a792c14d3e49d9d00fd7b4ba343f516fbb81',
    '0x33b60d5dd260d453cac3782b0bdc01ce84672142','0x7003e7b7186f0e6601203b99f7b8decbfa391cf9',
  ].includes(p.child.toLowerCase()))return p.child
  return null
}
export async function checkMapping(p:Pair,deposit:boolean){
  const {mode,id,one:{address:a},two:{address:b}}=p,[l1,l2]=endpoints(p)
  const checked=async(chain:number,target:Address,signature:string,args:unknown[],expected:unknown)=>{
    const result=await read(chain,target,signature,args)
    assert(same(result,expected))
  }
  const addressCheck=(chain:number,target:Address,name:string,token:Address,want:Address)=>
    checked(chain,target,name+'(address) view returns(address)',[token],want)
  if(mode==='fraxGas'){
    assert(id===252&&same(a,'0x3432B6A60D23Ca0dFCa7761B7ab56459D9C964D0')&&b===zeroAddress)
  }else if(mode==='pos'){
    assert(id===137&&p.child===b&&(p.parent===posERC20||p.parent===posMint))
    const type=keccak256(toHex(p.parent===posMint?'MintableERC20':'ERC20'))
    const [allowed,supply,reserve]=await Promise.all([
      read(id,b,'hasRole(bytes32,address) view returns(bool)',[keccak256(toHex('DEPOSITOR_ROLE')),posChild]),
      read(id,b,'totalSupply() view returns(uint256)') as Promise<bigint>,
      read(1,a,'balanceOf(address) view returns(uint256)',[p.parent]) as Promise<bigint>,
      addressCheck(1,posManager,'rootToChildToken',a,b),addressCheck(1,posManager,'childToRootToken',b,a),
      addressCheck(id,posChild,'rootToChildToken',a,b),addressCheck(id,posChild,'childToRootToken',b,a),
      checked(1,posManager,'tokenToType(address) view returns(bytes32)',[a],type),
      checked(1,posManager,'typeToPredicate(bytes32) view returns(address)',[type],p.parent),
      ...[1,id].map(async net=>assert(await read(net,net===1?a:b,'decimals() view returns(uint8)')===p.one.decimals)),
    ])
    assert(allowed&&supply>0n&&reserve>=supply,'Polygon PoS 발행 권한 또는 Ethereum 예치 잔액이 달라졌습니다.')
  }else if(mode==='opNative'||mode==='lineaNative'){
    const [supply,balance]=await Promise.all([
      read(1,a,'totalSupply() view returns(uint256)') as Promise<bigint>,
      read(id,b,'balanceOf(address) view returns(uint256)',[l2]) as Promise<bigint>,
    ])
    assert(balance>=supply,'L2 원본 토큰 예치량이 부족합니다.')
    if(mode==='opNative'){
      const [enabled,deposits]=await Promise.all([
        read(1,a,'supportsInterface(bytes4) view returns(bool)',['0xec4fc8e3']),
        read(id,l2,'deposits(address,address) view returns(uint256)',[b,a]) as Promise<bigint>,
        checked(1,a,'bridge() view returns(address)',[],l1),checked(1,a,'remoteToken() view returns(address)',[],b),
      ])
      assert(id===8453&&enabled&&deposits>=supply)
    }else{
      assert(id===59144)
      const sig='nativeToBridgedToken(uint256,address) view returns(address)'
      await Promise.all([addressCheck(1,l1,'bridgedToNativeToken',a,b),checked(1,l1,sig,[59144n,b],a),
        checked(id,l2,sig,[59144n,b],'0x0000000000000000000000000000000000000222')])
    }
  }else if(mode==='snx'){
    assert(id===10)
    const checkSnx=async(chain:number,bridge:Address,resolver:Address,token:Address,peer:Address)=>{
      const [cached,active]=await Promise.all([
        read(chain,bridge,'isResolverCached() view returns(bool)'),read(chain,bridge,'initiationActive() view returns(bool)'),
        checked(chain,bridge,'resolver() view returns(address)',[],resolver),
        ...Object.entries({
          ProxyERC20:token,[chain===1?'SynthetixBridgeToOptimism':'SynthetixBridgeToBase']:bridge,
          [chain===1?'ovm:SynthetixBridgeToBase':'base:SynthetixBridgeToOptimism']:peer,
          'ext:Messenger':chain===1?'0x25ace71c97B33Cc4729CF772ae268934F7ab5fA1':'0x4200000000000000000000000000000000000007',
        }).map(([name,want])=>checked(chain,resolver,'getAddress(bytes32) view returns(address)',[stringToHex(name,{size:32})],want)),
      ])
      assert(cached&&active,'Synthetix 브릿지 연결이 변경되었거나 중지됐습니다.')
    }
    await Promise.all([checkSnx(1,l1,'0x4E3b31eB0E5CB73641EE1E65E7dCEFe520bA3ef2',a,l2),
      checkSnx(10,l2,'0x1Cb059b7e74fD21665968C908806143E744D5F30',b,l1)])
  }else if(mode==='arb') {
    await Promise.all([addressCheck(1,l1,'calculateL2TokenAddress',a,b),addressCheck(id,l2,'calculateL2TokenAddress',a,b),
      addressCheck(1,l1,'getGateway',a,p.parent!),addressCheck(id,l2,'getGateway',a,p.child!),
      checked(1,p.parent!,'counterpartGateway() view returns(address)',[],p.child!)])
  }else if(mode==='linea'){
    const status=await read(1,l1,'nativeToBridgedToken(uint256,address) view returns(address)',[1n,a]) as Address
    assert(![0n,273n].includes(BigInt(status)),'Linea에서 이 토큰의 공식 경로가 비활성화됐습니다.')
    await Promise.all([addressCheck(id,l2,'bridgedToNativeToken',b,a),
      checked(id,l2,'nativeToBridgedToken(uint256,address) view returns(address)',[1n,a],b)])
  }else if(mode==='scroll'){
    await Promise.all([addressCheck(1,l1,'getL2ERC20Address',a,b),addressCheck(id,l2,'getL1ERC20Address',b,a),
      addressCheck(1,l1,'getERC20Gateway',a,p.parent!),addressCheck(id,l2,'getERC20Gateway',b,p.child!)])
  }else if(mode==='zk'||mode==='zkNative'){
    await Promise.all([checked(1,l1,'sharedBridge() view returns(address)',[],zkShared),checked(1,zkShared,'nativeTokenVault() view returns(address)',[],zkVault),
      checked(1,zkVault,'assetId(address) view returns(bytes32)',[a],p.asset),checked(id,zkVault2,'assetId(address) view returns(bytes32)',[b],p.asset)])
    assert(await read(id,zkVault2,'originChainId(bytes32) view returns(uint256)',[p.asset])===(mode==='zk'?1n:324n))
    if(mode==='zk')await addressCheck(id,l2,'l1TokenAddress',b,a)
  }else if(mode==='mnt'){
    assert(a.toLowerCase()==='0x3c3a81e81dc49a522a592e7622a7e711c06bf354'&&b===zeroAddress&&id===5000)
    await checked(1,l1,'L1_MNT_ADDRESS() view returns(address)',[],a)
  }else if(mode==='op'){
    const field=async(first:string,legacy:string)=>{
      try{return await read(id,b,first+'() view returns(address)')}
      catch{return read(id,b,legacy+'() view returns(address)')}
    }
    const [token,bridge]=await Promise.all([field('remoteToken','l1Token'),field('bridge','l2Bridge')])
    assert(same(token,a)&&same(bridge,l2))
  }else if(mode==='customOp'){
    // Only known OP-compatible custom bridges with the canonical deposit/withdraw ABI.
    assert(['wstETH','DAI','USX'].includes(p.one.symbol))
    if(p.one.symbol==='wstETH'){
      const enabled=await read(deposit?1:id,deposit?l1:l2,(deposit?'isDepositsEnabled':'isWithdrawalsEnabled')+'() view returns(bool)')
      assert(enabled,'현재 이 방향의 wstETH 브릿지가 중지되었습니다.')
    }
    if(p.one.symbol==='DAI'||p.one.symbol==='USX'){
      await Promise.all([checked(1,l1,'l1Token() view returns(address)',[],a),checked(1,l1,'l2Token() view returns(address)',[],b)])
    }
  }else throw Error('공식 ERC-20 경로를 확인할 수 없습니다.')
}
async function relayFee(p:Pair,account:Address,amount:bigint){
  const c=client(59144),[l1,l2]=routers[59144],a=p.one.address
  const [nonce,block,priority,name,symbol]=await Promise.all([
    read(1,l1,'nextMessageNumber() view returns(uint256)') as Promise<bigint>,c.getBlock(),c.estimateMaxPriorityFeePerGas(),
    read(1,a,'name() view returns(string)').catch(()=>'NO_NAME'),read(1,a,'symbol() view returns(string)').catch(()=>'NO_SYMBOL'),
  ])
  assert(block.baseFeePerGas!=null&&priority>0n,'Linea 중계 수수료를 조회할 수 없습니다.')
  const meta=pack('string,string,uint8',[name,symbol,p.one.decimals])
  const data=enc('completeBridging(address,uint256,address,uint256,bytes)',p.mode==='lineaNative'?[p.two.address,amount,account,59144n,'0x']:[a,amount,account,1n,meta])
  const [from,to]=lineaTokens
  const {computeMessageHash}=await import('@lfdt-lineth/sdk-viem')
  const hash=computeMessageHash({from,to,fee:0n,value:0n,nonce,calldata:data})
  const slot=keccak256(pack('bytes32,uint256',[hash,176n]))
  const estimate=await c.estimateGas({account,to:l2,data:enc('claimMessage(address,address,uint256,uint256,address,bytes,uint256)',
    [from,to,0n,0n,zeroAddress,data,nonce]),stateOverride:[{address:l2,stateDiff:[{slot,value:toHex(1n,{size:32})}]}]})
  return (estimate+6000n)*(block.baseFeePerGas+priority)
}
export type Ticket={units:bigint;price:bigint;submission:bigint}
async function retryable(p:Pair,account:Address,amount:bigint){
  const inbox=routers[p.id][0],c=client(p.id),l1=client(1)
  const [data,price,block]=await Promise.all([read(1,p.parent!,'getOutboundCalldata(address,address,address,uint256,bytes) view returns(bytes)',
    [p.one.address,account,account,amount,'0x']) as Promise<Hex>,c.getGasPrice(),l1.getBlock()])
  assert(data.length>10&&price>0n&&block.baseFeePerGas,'Arbitrum 중계 비용을 확인할 수 없습니다.')
  const value=same(p.one.address,'0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2')?amount:0n
  const [gasLimit,base]=await Promise.all([c.estimateGas({to:'0x00000000000000000000000000000000000000c8',
    data:enc('estimateRetryableTicket(address,uint256,address,uint256,address,address,bytes)',
      [p.parent!,10n**18n+value,p.child!,value,account,account,data])}),
    read(1,inbox,'calculateRetryableSubmissionFee(uint256,uint256) view returns(uint256)',[BigInt(data.length/2-1),block.baseFeePerGas]) as Promise<bigint>])
  assert(gasLimit>0n&&base>0n)
  return {units:gasLimit*3n/2n,price:price*2n,submission:base*2n}
}
const transferFn='outboundTransfer(address,address,uint256,uint256,uint256,bytes)'
export function ticketFromData(data:Hex):Ticket{
  const [,,,units,price,inner]=decodeAbiParameters(parseAbiParameters('address,address,uint256,uint256,uint256,bytes'),('0x'+data.slice(10)) as Hex)
  const [submission]=decodeAbiParameters(parseAbiParameters('uint256,bytes'),inner)
  return {units,price,submission}
}
export function assetCall(p:Pair,deposit:boolean,owner:Address,amount:bigint,fee:bigint,ticket?:Ticket):Call{
  const {mode,one:{address:a},two:{address:b}}=p,to=endpoints(p)[deposit?0:1]
  assert(amount>0n&&fee>=0n&&!same(owner,zeroAddress))
  let data:Hex,value=fee
  if(!((deposit&&['arb','zk','zkNative','scroll'].includes(mode))||mode==='linea'||mode==='lineaNative'))assert(fee===0n)
  if(mode==='fraxGas'){
    assert(p.id===252&&fee===0n)
    value=deposit?0n:amount
    data=deposit?enc('depositERC20Transaction(address,uint256,uint256,uint64,bool,bytes)',[owner,amount,amount,100000n,false,'0x']):
      enc('initiateWithdrawal(address,uint256,bytes)',[owner,100000n,'0x'])
  }else if(mode==='pos')data=deposit?enc('depositFor(address,address,bytes)',[owner,a,pack('uint256',[amount])]):enc('withdraw(uint256)',[amount])
  else if(mode==='snx')data=enc((deposit?'depositTo':'withdrawTo')+'(address,uint256)',[owner,amount])
  else if(mode==='op'||mode==='opNative')data=enc('bridgeERC20To(address,address,address,uint256,uint32,bytes)',[deposit?a:b,deposit?b:a,owner,amount,gas,'0x'])
  else if(mode==='customOp')data=deposit?
    enc('depositERC20To(address,address,address,uint256,uint32,bytes)',[a,b,owner,amount,gas,'0x']):
    enc('withdrawTo(address,address,uint256,uint32,bytes)',[b,owner,amount,gas,'0x'])
  else if(mode==='mnt'){
    if(!deposit)value=amount
    data=deposit?enc('depositMNTTo(address,uint256,uint32,bytes)',[owner,amount,gas,'0x']):
      enc('bridgeMNTTo(address,uint32,bytes)',[owner,gas,'0x'])
  }else if(mode==='linea'||mode==='lineaNative')data=enc('bridgeToken(address,uint256,address)',[deposit?a:b,amount,owner])
  else if(mode==='arb'){
    if(deposit){
      assert(ticket&&ticket.units>0n&&ticket.price>0n&&ticket.submission>0n&&ticket.units*ticket.price+ticket.submission===fee)
      data=enc(transferFn,[a,owner,amount,ticket.units,ticket.price,pack('uint256,bytes',[ticket.submission,'0x'])])
    }else data=enc('outboundTransfer(address,address,uint256,bytes)',[a,owner,amount,'0x'])
  }else if(mode==='scroll')data=enc((deposit?'depositERC20':'withdrawERC20')+'(address,address,uint256,uint256)',[deposit?a:b,owner,amount,deposit?300000n:0n])
  else if(mode==='zk'||mode==='zkNative'){
    const args=pack('uint256,address,address',[amount,owner,deposit?a:b])
    if(deposit)data=enc('requestL2TransactionTwoBridges((uint256,uint256,uint256,uint256,uint256,address,address,uint256,bytes))',
      [[324n,fee,0n,1500000n,800n,owner,zkShared,0n,concat(['0x01',pack('bytes32,bytes',[p.asset,args])])]])
    else data=mode==='zk'?enc('withdraw(address,address,uint256)',[owner,b,amount]):enc('withdraw(bytes32,bytes)',[p.asset,args])
  }else throw Error('공식 토큰 경로 확인 실패')
  return {to,data,value}
}
async function costs(p:Pair,deposit:boolean,owner:Address,amount:bigint):Promise<{fee:bigint;ticket?:Ticket}>{
  if(p.mode==='linea'||p.mode==='lineaNative')return {fee:deposit?await relayFee(p,owner,amount):
    await read(59144,routers[59144][1],'minimumFeeInWei() view returns(uint256)') as bigint}
  if(deposit){
    if(p.mode==='arb'){
      const ticket=await retryable(p,owner,amount)
      return {ticket,fee:ticket.units*ticket.price+ticket.submission}
    }
    if(p.mode==='zk'||p.mode==='zkNative'){
      const price=(await client(1).getGasPrice())*2n
      return {fee:await read(1,routers[324][0],'l2TransactionBaseCost(uint256,uint256,uint256,uint256) view returns(uint256)',[324n,price,1500000n,800n]) as bigint}
    }
    if(p.mode==='scroll'){
      assert(same(await read(1,scrollMessenger[0],'messageQueueV2() view returns(address)'),scrollQueue))
      return {fee:await read(1,scrollQueue,'estimateCrossDomainMessageFee(uint256) view returns(uint256)',[300000n]) as bigint}
    }
  }
  return {fee:0n}
}
export async function quoteAsset(i:Intent):Promise<Quote>{
  const p=requirePair(i.from,i.to),owner=i.account,deposit=i.from.chainId===1
  assert(owner,'공식 브릿지는 먼저 EVM 지갑을 연결하세요.')
  const amount=rawAmount(i.amount,i.from),n=client(1),l=client(p.id),[l1,l2]=endpoints(p)
  const [a,b,c,d,x,y,charges]=await Promise.all([n.getChainId(),l.getChainId(),n.getCode({address:l1}),l.getCode({address:l2}),
    n.getCode({address:owner}),l.getCode({address:owner}),costs(p,deposit,owner,amount),checkMapping(p,deposit)])
  assert(a===1&&b===p.id&&c&&c!=='0x'&&d&&d!=='0x','네트워크 및 공식 계약 확인 실패')
  assert((!x||x==='0x')&&(!y||y==='0x'),'두 체인의 일반 EVM 계정만 지원합니다.')
  if(p.id===252&&!deposit){
    const [escrow,liquidity]=await Promise.all([
      p.mode==='fraxGas'?read(1,l1,'balance() view returns(uint256)'):
        read(1,l1,'deposits(address,address) view returns(uint256)',[p.one.address,p.two.address]),
      read(1,p.one.address,'balanceOf(address) view returns(uint256)',[l1]),
    ])
    assert(BigInt(escrow as bigint)>=amount&&BigInt(liquidity as bigint)>=amount,'Fraxtal 출금 준비금이 부족합니다.')
  }
  const {fee,ticket}=charges
  if(deposit&&['arb','linea','lineaNative','zk','zkNative','scroll'].includes(p.mode))assert(fee>0n,'중계 비용을 확인할 수 없습니다.')
  const call=assetCall(p,deposit,owner,amount,fee,ticket)
  const expected=formatUnits(amount,i.to.decimals)
  return {i,amount,call,time:Date.now(),tool:canonicalTool,label:network(p.id).name+' 공식 브릿지',seconds:0,
    expected,minimum:expected,gas:[],ticket,spender:spender(p,deposit),
    fees:[{name:ticket?'Arbitrum 중계 예치금':fee?'공식 중계 비용':'공식 경로 비용',cost:formatEther(fee)+' '+network(i.from.chainId).symbol,included:false}]}
}
export function verifyAsset(q:Quote){
  const p=requirePair(q.i.from,q.i.to),owner=q.i.account,deposit=q.i.from.chainId===1,amount=rawAmount(q.i.amount,q.i.from)
  const fee=q.call.value-(q.i.from.address===zeroAddress?amount:0n)
  assert(owner&&amount===q.amount&&q.tool===canonicalTool&&q.spender===spender(p,deposit)&&
    fingerprint(assetCall(p,deposit,owner,amount,fee,q.ticket))===fingerprint(q.call)&&
    q.fees.length===1&&q.fees[0].cost===formatEther(fee)+' '+network(q.i.from.chainId).symbol,'공식 전송 또는 승인 내용이 달라졌습니다.')
}
