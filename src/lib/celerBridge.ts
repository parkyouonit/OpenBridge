import { encodeFunctionData, erc20Abi, getAddress, parseAbi, type Address } from 'viem'
import type { IssuerClient, Request, IssuerTx } from './issuerEngine'
import { evmStation, type Station } from './verifiedOft'

const abi=parseAbi([
  'function paused() view returns(bool)','function sigsVerifier() view returns(address)',
  'function minDeposit(address) view returns(uint256)','function maxDeposit(address) view returns(uint256)',
  'function minBurn(address) view returns(uint256)','function maxBurn(address) view returns(uint256)',
  'function supplies(address) view returns(uint256)','function bridges(address) view returns(uint256,uint256)',
  'function delayThresholds(address) view returns(uint256)','function epochVolumeCaps(address) view returns(uint256)',
  'function epochLength() view returns(uint256)','function epochVolumes(address) view returns(uint256)',
  'function lastOpTimestamps(address) view returns(uint256)',
  'function deposit(address,uint256,uint64,address,uint64) returns(bytes32)',
  'function burn(address,uint256,uint64,address,uint64) returns(bytes32)',
])
type Asset={transfer_disabled:boolean;token:{symbol:string;address:string;decimal:number;xfer_disabled:boolean}}
type Path={org_chain_id:number;pegged_chain_id:number;org_token:Asset;pegged_token:Asset;vault_version:number;bridge_version:number
  pegged_deposit_contract_addr:string;pegged_burn_contract_addr:string;canonical_token_contract_addr:string;migration_peg_burn_contract_addr:string}
type Config={err:unknown;chains:{id:number;disabled:boolean}[];pegged_pair_configs:Path[]
  blocked_bridge_direct:{symbol:string;src_chain_id:string;dst_chain_id:string}[]}
type Estimate={err:unknown;estimated_receive_amt:string;base_fee:string;perc_fee:string}
async function query<T>(method:string):Promise<T>{
  const reply=await fetch('https://cbridge-prod2.celer.app/v2/'+method,
    {cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12500)})
  if(!reply.ok)throw Error('Celer 전송 조건을 조회하지 못했습니다.')
  return reply.json()
}
export function checkCelerRoute(a:Station,b:Station,cfg:Config){
  const from=evmStation(a).id,to=evmStation(b).id,coin=a.celer!.coin
  const [org,peg]=a.celer!.origin?[a,b]:[b,a]
  const match=(item:Asset,s:Station)=>item.token.xfer_disabled===false&&item.transfer_disabled===false&&
    item.token.symbol===coin&&getAddress(item.token.address)===s.token&&item.token.decimal===s.decimals
  const options=cfg.pegged_pair_configs.filter(p=>p.org_chain_id===evmStation(org).id&&p.pegged_chain_id===evmStation(peg).id&&
    p.org_token.token.symbol===coin&&p.pegged_token.token.symbol===coin)
  const route=options[0]
  if(cfg.err||options.length!==1||route.vault_version!==2||route.bridge_version!==2||route.canonical_token_contract_addr||
    route.migration_peg_burn_contract_addr||!match(route.org_token,org)||!match(route.pegged_token,peg)||
    getAddress(route.pegged_deposit_contract_addr)!==org.adapter||getAddress(route.pegged_burn_contract_addr)!==peg.adapter||
    ![from,to].every(id=>cfg.chains.some(n=>Number(n.id)===id&&n.disabled===false))||
    cfg.blocked_bridge_direct.some(t=>t.symbol===coin&&Number(t.src_chain_id)===from&&Number(t.dst_chain_id)===to))
    throw Error('Celer 공식 매핑이 변경되었거나 전송이 중지됐습니다.')
}
async function side(c:IssuerClient,s:Station,amount:bigint,inbound:boolean){
  const address=getAddress(s.adapter),t=getAddress(s.token),original=s.celer!.origin
  const q={address,abi} as const,withToken={...q,args:[t] as readonly [Address]}
  const [paused,verifier]=await Promise.all([c.readContract({...q,functionName:'paused'}),c.readContract({...q,functionName:'sigsVerifier'})])
  if(paused||verifier!==s.celer!.verifier)throw Error('Celer 지급 계약 상태가 다릅니다.')
  if(!inbound){
    const [min,max]=await Promise.all([
      c.readContract({...withToken,functionName:original?'minDeposit':'minBurn'}),
      c.readContract({...withToken,functionName:original?'maxDeposit':'maxBurn'}),
    ])
    if(amount<=min||max>0n&&amount>max)throw Error('Celer의 최소 수량을 초과하고 최대 수량 이내인 금액을 입력하세요.')
  }else{
    const [duration,cap,volume,last,threshold]=await Promise.all([
      c.readContract({...q,functionName:'epochLength'}),c.readContract({...withToken,functionName:'epochVolumeCaps'}),
      c.readContract({...withToken,functionName:'epochVolumes'}),c.readContract({...withToken,functionName:'lastOpTimestamps'}),
      c.readContract({...withToken,functionName:'delayThresholds'}),
    ])
    const now=BigInt(Math.floor(Date.now()/1000))
    if(!duration||threshold&&amount>threshold||cap&&amount+(last/duration===now/duration?volume:0n)>cap)
      throw Error('Celer 도착 체인의 즉시 지급 한도를 초과합니다.')
  }
  if(original)return c.readContract({address:t,abi:erc20Abi,functionName:'balanceOf',args:[address]})
  const [supply,issued,[cap,bridged]]=await Promise.all([
    c.readContract({address:t,abi:erc20Abi,functionName:'totalSupply'}),
    c.readContract({...withToken,functionName:'supplies'}),c.readContract({...q,address:t,functionName:'bridges',args:[address]}),
  ])
  if(supply!==issued||bridged!==issued||(inbound?issued+amount>cap:issued<amount))
    throw Error('Celer 발행 한도 또는 반환 가능 잔액을 확인하세요.')
  return issued
}
export async function celerRequest({r,c,d,amount,recipient,nonce=Date.now()}:Request):Promise<IssuerTx>{
  const a=r.from.station!,b=r.to.station!,to=getAddress(a.adapter),dep=a.celer!.origin
  const params=new URLSearchParams({src_chain_id:String(r.from.evm),dst_chain_id:String(r.to.evm),
    token_symbol:a.celer!.coin,amt:String(amount),slippage_tolerance:'500',is_pegged:'true'})
  const [cfg,q,left,right]=await Promise.all([query<Config>('getTransferConfigsForAll'),query<Estimate>('estimateAmt?'+params),
    side(c,a,amount,false),side(d,b,amount,true)])
  checkCelerRoute(a,b,cfg)
  if(q.err||![q.base_fee,q.perc_fee,q.estimated_receive_amt].every(v=>/^\d{1,78}$/.test(v))||
    (dep?left<right:right<left)||!Number.isSafeInteger(nonce)||nonce<=0)
    throw Error('Celer 수수료 또는 원본 예치 잔액을 확인하지 못했습니다.')
  const expected=BigInt(q.estimated_receive_amt)
  if(expected<=0n||amount!==expected+BigInt(q.base_fee)+BigInt(q.perc_fee))throw Error('Celer 예상 수령량을 확인하세요.')
  return {to,fee:0n,value:0n,expected,data:encodeFunctionData({abi,functionName:dep?'deposit':'burn',
    args:[getAddress(a.token),amount,BigInt(r.to.evm!),recipient,BigInt(nonce)]})}
}
