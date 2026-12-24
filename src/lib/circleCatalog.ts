import type { Address } from 'viem'
import { network } from './liCatalog'
import type { ChzNetwork } from './issuerBridges'
import pins from './circleNetworks.json'

export type Circle={
  id:number;name:string;domain:number;token:Address;messenger:Address;transmitter:Address;minter:Address
  feeSwitch:boolean;peer:number[]
}
export const circleNetworks=pins as Circle[]
const index=new Map(circleNetworks.map(n=>['evm:'+n.id,n]))
export function circleChain(n:Circle){
  const gas=n.id===5042?{symbol:'USDC',rpc:['https://rpc.mainnet.arc.io'],explorer:'https://explorer.arc.io'}:
    n.id===3343?{symbol:'ETH',rpc:['https://edge-mainnet.g.alchemy.com/public'],explorer:'https://edge-mainnet.explorer.alchemy.com'}:network(n.id)
  return {gas:gas.symbol,rpc:gas.rpc,explorer:gas.explorer,adapter:n.messenger}
}
export function circleRoute(a:string,b:string){
  const one=index.get(a),two=index.get(b)
  if(!one||!two||one===two||!one.peer.includes(two.id)||!two.peer.includes(one.id))return
  const side=(n:Circle):ChzNetwork=>({key:'circle-'+n.id,name:n.name,evm:n.id,address:n.token,destinations:[],circle:n})
  const asset=(n:Circle)=>({symbol:'USDC',name:'USD Coin',address:n.token})
  const path=['cctp',one.messenger,one.token,two.transmitter,two.token].join(':')
  return {from:side(one),to:side(two),send:asset(one),receive:asset(two),ethereum:false,path,
    note:'표준 전송 · 도착 체인에서 USDC 수령 서명 필요',documentation:'https://developers.circle.com/cctp/references/technical-guide'}
}
