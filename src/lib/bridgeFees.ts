import { erc20Abi, getAddress, keccak256, pad, parseAbi, zeroAddress, type Address, type PublicClient } from 'viem'
import pinned from './feeImplementations.json'

// Hedera contracts quote tinybars, while an Ethereum transaction's value uses weibars.
// Tempo, Dinari and Anubis use EndpointV2Alt. Never send its fee as transaction value.
// LayerZero retired Abstract. IOTA EVM accepts withdrawals only.
export const unavailableLane=(from?:number,to?:number)=>from===239||to===239||from===2741||to===2741||to===8822
export const altEndpoint=(id:number)=>id===4217||id===6714||id===202110
export const remoteHop:Address='0x0000006D38568b00B457580b734e0076C62de659'
export const boundTempo=(a:Address)=>Object.hasOwn(pinned,a)
export const rpcFee=(id:number,fee:bigint)=>id===295?fee*10n**10n:fee
export const pathUsd:Address='0x20C0000000000000000000000000000000000000'
const tempoManager:Address='0xfeec000000000000000000000000000000000000'
const lzd:Address='0x0cEb237E109eE22374a567c6b09F373C73FA4cBb'
const vusd:Address='0xc423a0319fa35C688FC54d482659762151128ABa'
const tempoPools = new Map<Address, string>([
  ['0x8c76e2F6C5ceDA9AA7772e7efF30280226c44392','0x99bb40d8529f484fd6f29dcc9ac49a6c3370bc0d4024b07489efc665820dfa49'],
  ['0x7753Dc8d4bd48Db599Da21E08b1Ab1D6FDFfdC71','0x8dc5777366837606920e64fccca28681e61573e11c548f3dbe1b0b0373212d3b'],
])
const dai:Address='0x83fd06F0846d9D90B3016bF670Efe2E0B11cDe14'
export type FeeAsset={address:Address;symbol:string;decimals:number}
type Reader=Pick<PublicClient,'readContract'>
const abi=parseAbi([
  'function feeToken() view returns(address)',
  'function readAllowList(address) view returns(uint256)',
  'function nativeToken() view returns(address)',
  'function userTokens(address) view returns(address)',
  'function quoteUserTokenFee(address,uint256) view returns(uint256)',
])
const usd=(address:Address,symbol:string):FeeAsset=>({address,symbol,decimals:6})
const tip20=[
  usd(pathUsd,'pathUSD'),usd('0x20C000000000000000000000b9537d11c60E8b50','USDC.e'),
  usd('0x20C00000000000000000000014f22CA97301EB73','USDT0'),
]
const frax=new Set([
  '0x00000000E9CE0f293D1Ce552768b187eBA8a56D4','0x00000000fD8C4B8A413A06821456801295921a71',
  '0x00000000D61733e7A393A10A5B48c311AbE8f1E5','0x00000000883279097A49dB1f2af954EAd0C77E3c',
  '0x000000008c3930dCA540bB9B3A5D0ee78FcA9A4c',
])
export async function tempoGas(c:Reader,account:Address) {
  const a=await c.readContract({address:tempoManager,abi,functionName:'userTokens',args:[account]})
  const asset=tip20.find(x=>x.address===(a===zeroAddress?pathUsd:a))
  if(!asset)throw Error('Tempo 가스비 결제 토큰으로 pathUSD, USDC.e 또는 USDT0를 선택하세요.')
  return asset
}
export async function feeBalance(c:Reader,account:Address,asset:FeeAsset) {
  const token={address:asset.address,abi:erc20Abi} as const
  const [symbol,decimals,amount]=await Promise.all([
    c.readContract({...token,functionName:'symbol'}),c.readContract({...token,functionName:'decimals'}),
    c.readContract({...token,functionName:'balanceOf',args:[account]}),
  ])
  if(symbol!==asset.symbol||decimals!==asset.decimals)throw Error('수수료 토큰 또는 단위가 다릅니다.')
  return amount
}
export async function dinariAccess(c:Reader,account:Address) {
  const role=await c.readContract({address:'0x0200000000000000000000000000000000000002',abi,functionName:'readAllowList',args:[account]})
  if(role!==1n&&role!==2n&&role!==3n)throw Error('Dinari에서 거래가 허용된 지갑만 전송할 수 있습니다.')
}
export function checkFeeCombination(id:number,asset:FeeAsset,token:Address,spender:Address|undefined,value:bigint,raw:bigint,amount:bigint,fee:bigint) {
  if(value!==0n||token===zeroAddress)throw Error('수수료 자산과 전송 자산 조합을 확인하세요.')
  if(getAddress(asset.address)!==getAddress(token))return
  if(id!==202110||getAddress(token)!==vusd||spender)throw Error('같은 토큰을 원금과 수수료로 함께 승인할 수 없습니다.')
  if(raw<amount+fee)throw Error('전송할 수량과 브릿지 수수료를 합친 VUSD 잔액이 필요합니다.')
}
export async function altPayment(c:Reader & Pick<PublicClient,'getCode'|'getStorageAt'>,id:number,endpoint:Address,adapter:Address,gas:FeeAsset|undefined,fee:bigint) {
  if(id===202110){
    const impl:Address='0xab3cdfa07c2B0B399A7687d59230298E9D72Ed93'
    if(endpoint!=='0xAaB5A48CFC03Efa9cC34A2C1aAcCCB84b4b770e4'||adapter!==vusd||fee<=0n)
      throw Error('Dinari 수수료 계약을 확인하세요.')
    const [ep,charge,slot,proxy,logic]=await Promise.all([
      c.readContract({address:endpoint,abi,functionName:'nativeToken'}),
      c.readContract({address:adapter,abi,functionName:'nativeToken'}),
      c.getStorageAt({address:adapter,slot:'0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'}),
      c.getCode({address:adapter}),c.getCode({address:impl}),
    ])
    if(ep!==vusd||charge!==vusd||!proxy||!logic||slot!==pad(impl).toLowerCase()||
      keccak256(proxy)!=='0x11e207b629c698e2df1db36c1a5400f670db529ea0461174531deb02e9ad5d56'||
      keccak256(logic)!=='0x42309fa4f3cef55293ea9c9579419c4f7d5c9affb5b5c67a902c28e0f11ea184')
      throw Error('Dinari 수수료 토큰 또는 구현이 변경되어 승인을 중단했습니다.')
    return {address:vusd,symbol:'VUSD',decimals:18}
  }
  const asset:FeeAsset=id===4217?usd(lzd,'LZD'):{address:dai,symbol:'DAI',decimals:18}
  const expected=id===4217?'0x20Bb7C2E2f4e5ca2B4c57060d1aE2615245dCc9C':'0x76111DE813F83AAAdBD62773Bf41247634e2319a'
  if(!altEndpoint(id)||expected!==endpoint||fee<=0n||
    await c.readContract({address:endpoint,abi,functionName:'nativeToken'})!==asset.address)
    throw Error('LayerZero 수수료 토큰 계약을 확인하지 못했습니다.')
  if(id===4217&&tempoPools.has(adapter)){
    const [code,feeToken]=await Promise.all([
      c.getCode({address:adapter}),c.readContract({address:adapter,abi,functionName:'feeToken'}),
    ])
    if(!code||keccak256(code)!==tempoPools.get(adapter)||feeToken!==lzd)
      throw Error('Tempo Stargate 풀 또는 LZD 수수료 설정이 변경됐습니다.')
    return asset
  }
  if(id===4217&&boundTempo(adapter)){
    // No public fee getter on these proxies. A code or implementation change needs a new audit.
    const [impl,proxyHash,implHash]=pinned[adapter as keyof typeof pinned]
    const [slot,proxy,logic]=await Promise.all([
      c.getStorageAt({address:adapter,slot:'0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'}),
      c.getCode({address:adapter}),c.getCode({address:getAddress(impl)}),
    ])
    if(!proxy||!logic||slot!==pad(getAddress(impl)).toLowerCase()||keccak256(proxy)!==proxyHash||keccak256(logic)!==implHash)
      throw Error('Tempo 수수료 계약 구현이 변경되어 승인을 중단했습니다.')
    if(adapter!==remoteHop)return asset
    if(!gas||!tip20.some(t=>t.address===gas.address))throw Error('Tempo 결제 토큰을 확인하세요.')
    return gas
  }
  // Some OFTs do not expose nativeToken(). Do not infer their approval target from metadata.
  const actual=await c.readContract({address:adapter,abi,functionName:'nativeToken'}).catch(()=>undefined)
  if(actual!==asset.address)throw Error('선택한 OFT의 수수료 결제 토큰을 검증할 수 없어 승인을 중단했습니다.')
  if(id===4217&&frax.has(adapter)){
    if(!gas||!tip20.some(t=>t.address===gas.address)||
      await c.readContract({address:adapter,abi,functionName:'quoteUserTokenFee',args:[gas.address,fee]})!==fee)
      throw Error('Tempo 결제 토큰의 동일 금액 견적이 필요합니다.')
    return gas
  }
  return asset
}
export const tempoCharge=(gas:bigint)=>(gas+10n**12n-1n)/10n**12n
export async function checkTempoGas(c:Reader,account:Address,gas:FeeAsset,estimate:bigint,
  token:Address,amount:bigint,charge:Address,fee:bigint) {
  const need=tempoCharge(estimate)+(token===gas.address?amount:0n)+(charge===gas.address?fee:0n)
  if(await feeBalance(c,account,gas)<need)throw Error('전송 후 가스비로 사용할 '+gas.symbol+' 잔액이 부족합니다.')
}
export async function tokenFeeApproval(c:Reader,account:Address,asset:FeeAsset,spender:Address,fee:bigint) {
  const [raw,allowance]=await Promise.all([feeBalance(c,account,asset),
    c.readContract({address:asset.address,abi:erc20Abi,functionName:'allowance',args:[account,getAddress(spender)]})])
  if(fee<=0n||raw<fee)throw Error('브릿지 수수료용 '+asset.symbol+' 잔액이 부족합니다.')
  return allowance<fee
}
