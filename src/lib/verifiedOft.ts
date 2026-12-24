import type { Address, Hex } from 'viem'
import registry from './verifiedOft.json'
import issuers from './issuerStations.json'
import type { ChzNetwork } from './issuerBridges'

// A route is selected by its two deployments, never by symbol or array index.
// The index is local to this snapshot. Saved reviews keep the full addresses.
export type Station = {
  chain:string; adapter:string; token:string; symbol:string; decimals:number; shared:number
  approve:boolean; to:number[]; narrowTo?:string[]; conditional?:string[]; fan?:string; msg?:Address; asset?:number
  ondo?:Address; stock?:Hex; fire?:Address; hub?:Address; hubToken?:Address
  legacy?:{eid:number; local:number; ep:Address; custom:boolean; v:1|2; angle:boolean; send:Address; receive:Address; pause:boolean
    mint?:{impl:Address;hash:Hex;logic:Hex}; radiant?:boolean
    implicit?:boolean; fixed?:boolean; fee?:boolean; prime?:boolean; aura?:boolean; hash:Hex; impl?:Address; logic?:Hex}
  nativeSendHash?:Hex; verifyChannel?:boolean
  compose?:boolean; celer?:{origin:boolean;verifier:Address;coin:string}
  ferry?:1|2; hopBridge?:boolean; wrapper?:Address
  portal?:Address; pyusd?:boolean; gyfi?:{selector:string;router:Address}
}
type Net = {
  id:number; name:string; eid:number; gas:string; endpoint:Address; rpc:string[]; explorer:string; gasDecimals:number
}
if(issuers.base!==registry.stations.length)throw Error('브릿지 등록 정보를 갱신하세요.')
const nets = {...registry.chains,...issuers.chains} as unknown as Record<string, Net>
const stations = [...registry.stations,...issuers.stations] as unknown as Station[]
const blocked=new Set(issuers.block)
export function blockedDirect(a:string,x:string,b:string,y:string){
  const source=a+':'+x.toLowerCase()
  return blocked.has(source)||blocked.has(source+':'+b+':'+y.toLowerCase())
}
export function abstractWithdrawal(s?:Station,to?:number){
  return s?.chain==='abstract'&&s.msg&&s.asset===1&&s.adapter==='0x91a5Fe991ccB876d22847967CEd24dCd7A426e0E'&&
    s.token==='0x84A71ccD554Cc1b02749b35d22F684CC8ec987e1'&&!!to&&
    [291,4217,42161,43114,56,5000,10,137,146,1].includes(to)
}
export function stationName(s?:Station) {
  return s?.compose?'Anubis · Ethereum 경유':s?.celer?'Celer · xAsset V2':s?.ferry?'Frax · Fraxferry':s?.hopBridge?'Hop Bridge':s?.fire?'FBTC · FireBridge':s?.pyusd?'PYUSDx · M0 Portal':s?.portal?'M0 · Portal':s?.gyfi?'GYFI · Chainlink CCIP':
    s?.hub?'Frax HopV2 · Fraxtal 경유':s?.ondo?'Ondo Stocks · LayerZero':s?.legacy?
    (s.legacy.angle?'Angle · ':s.legacy.aura?'Aura · ':s.legacy.prime?'PRIME · ':s.symbol.toUpperCase()==='CAKE'?'PancakeSwap · ':'')+'LayerZero V1':
    s?.msg?'Stargate V2 · Taxi':'LayerZero · OFT'
}
export function issuerNotice(s?:Station,dest?:Station){
  if(s?.chain==='ritual'||dest?.chain==='ritual')return 'Ritual에서는 네이티브 RITUAL로 전송됩니다. 다음 단계에 쓸 가스비를 남겨 두세요.'
  if(s?.chain==='abstract')return '제한 운영 중인 Abstract에서 USDC.e를 출금합니다. 도착 체인의 수령 토큰 주소와 수수료를 확인하세요.'
  if(s?.chain==='dinari')return 'Dinari에서 전송 권한이 있는 지갑만 이용할 수 있습니다. 가스비는 DGAS, 브릿지 수수료는 VUSD로 냅니다.'
  if(s?.msg&&s.chain==='tempo')return '원금과 LZD 수수료를 별도로 승인합니다. Tempo 가스비 결제 토큰도 준비하세요.'
  if(s?.chain==='orderly'||dest?.chain==='orderly')return 'Orderly 체인의 개인 지갑 자산을 전송합니다. 거래 계정 입출금과 구분하고 가스비용 ETH를 준비하세요.'
  if(s?.nativeSendHash)return '네이티브 코인과 전송 수수료가 함께 출금됩니다. 모의 전송으로 수령량을 확인합니다.'
  if(dest&&s?.narrowTo?.includes(dest.chain))return '전송 한도가 매우 작습니다. 수수료가 보낼 금액보다 클 수 있으니 견적과 수령량을 확인하세요.'
  return s?.compose?'Ethereum에서 WBTC를 자동으로 다시 전송합니다. 두 번째 전송이 실패하면 Ethereum에서 같은 지갑으로 환급되며, 전달 실패 시 재시도나 환급 청구가 필요할 수 있습니다.':
    s?.celer?'Celer가 수량에서 비용을 차감합니다. 수령량은 예상치이며 계약에 최솟값이 지정되지 않습니다. 한도에 따라 지급이 지연될 수 있습니다.':
    s?.ferry?'운영자가 일괄 처리합니다. 24~48시간 이상 걸릴 수 있으며 수수료와 단위 절삭분을 수량에서 뺍니다.':
    s?.hopBridge?'Ethereum에서 도착 체인으로 HOP을 전송합니다. 도착 체인 메시지 처리까지 기다려 주세요.':
    s?.fire?'수량에서 FBTC 수수료가 차감됩니다. 발행사 확인 후 도착 체인에서 지급합니다.':
    s?.hub?'한 번의 전송으로 Fraxtal을 거칩니다. 두 구간의 전달이 끝나야 수령할 수 있습니다.':
    s?.ondo?'발행사의 거래 자격, 지역 제한과 양쪽 전송 한도가 적용됩니다. 본인 지갑으로만 전송하세요.':
    s?.pyusd?'발행 한도와 동결 상태를 확인합니다. 전송 중 수령 주소가 동결되면 발행사가 지정한 보관 주소로 지급됩니다. 네이티브 수수료도 확인하세요.':
    s?.portal?'도착 체인에서 mUSD로 변환할 수 없으면 기초 자산 $M으로 지급될 수 있습니다.':
    s?.gyfi?'GYFI 전용 브릿지가 CCIP 메시지를 전달한 뒤 지급합니다.':
    s?.legacy?.angle&&s.symbol==='ANGLE'?'거버넌스 토큰 ANGLE입니다. Angle의 스테이블코인 운영 종료와 양쪽 전송 한도를 확인하세요.':
    s?.legacy?.angle?'Angle 운영 종료에 따라 Ethereum 복귀만 지원합니다. 도착 한도는 시간마다 바뀝니다. 전송 중 한도가 소진되면 일부가 브릿지 토큰으로 남을 수 있습니다.':
    s?.legacy?.prime?'PRIME은 연결한 본인 지갑 주소로만 전송할 수 있습니다.':
    s?.legacy?.aura?'Ethereum의 수령 한도를 확인합니다. 도착 전에 한도가 소진되면 수령이 지연될 수 있습니다.':
    s?.legacy?'LayerZero V1 양쪽 연결과 수수료를 다시 확인합니다. 전달 실패 시 별도 재시도가 필요할 수 있습니다.':''
}
export const oftNetworks = Object.entries(nets).map(([key,n])=>({...n,key}))
const networkId=(s:Station)=>s.chain==='solana'?'solana':'evm:'+nets[s.chain].id
const legs=new Map<string,Station[]>()
export function oftSources(id:string):readonly Station[]{return legs.get(id)??[]}
const fanMints=new Map<string,Station>()
for (const s of stations) {
  const id=networkId(s)
  if(!legs.has(id))legs.set(id,[])
  legs.get(id)!.push(s)
  if (s.chain==='solana' && s.fan)fanMints.set(s.fan,s)
}
export function solStation(n:ChzNetwork) {
  if(!n.station)return
  const mint=n.station.fan && fanMints.get(n.station.fan)
  if(!mint)throw Error('등록된 Solana OFT를 찾을 수 없습니다.')
  return mint
}
export function evmStation(s:Station) {
  return {...nets[s.chain],adapter:s.adapter as Address}
}
export function oftPaths(from:string,to:string) {
  if (from===to) return []
  return (legs.get(from)||[]).flatMap(a=>a.to.flatMap(index=>{
    const b=stations[index]
    if(!b||networkId(b)!==to||a.shared!==b.shared||a.fan!==b.fan||a.asset!==b.asset||!!a.msg!==!!b.msg)return []
    if(a.compose!==b.compose||a.celer?.coin!==b.celer?.coin||a.celer&&a.celer.origin===b.celer?.origin||a.ferry!==b.ferry||!!a.hopBridge!==!!b.hopBridge||a.stock!==b.stock||a.hub!==b.hub||a.hubToken!==b.hubToken||a.legacy?.v!==b.legacy?.v||
      !!a.fire!==!!b.fire||!!a.ondo!==!!b.ondo||!!a.gyfi!==!!b.gyfi||a.pyusd!==b.pyusd||!!a.portal!==!!b.portal)return []
    return [{a,b,id:[a.adapter,a.token,b.adapter,b.token].join(':')}]
  }))
}
export function registeredRoute(fromId:string,toId:string,id:string) {
  const pair=oftPaths(fromId,toId).find(p=>p.id===id)
  if(!pair)throw Error('선택한 토큰과 브릿지 주소가 확인되지 않습니다. 경로를 다시 선택하세요.')
  const side=(s:Station):ChzNetwork=>({
    key:s.chain,evm:nets[s.chain]?.id,name:nets[s.chain]?.name||'Solana',
    address:s.token,station:s,destinations:[],
  })
  const {a,b}=pair
  return {
    send:{symbol:a.symbol,name:a.symbol,address:a.token}, receive:{symbol:b.symbol,name:b.symbol,address:b.token},
    from:side(a),to:side(b),ethereum:false,documentation:'',note:stationName(a),
  }
}
