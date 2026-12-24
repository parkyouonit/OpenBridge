import { base, codex, ink, megaeth, mode, optimism, soneium, unichain, worldchain, zora } from 'viem/chains'
import { getAddress, type Address } from 'viem'

// Each network has its own Ethereum bridge, portal and withdrawal proofs.
// OP Mainnet and Unichain now point at a shared game factory via their portals.
const opChains=[optimism,base,unichain,worldchain,ink,soneium,mode,megaeth,zora,codex] as const
export const opIds:number[]=opChains.map(n=>n.id)
export function opChain(id:number){
  const n=opChains.find(c=>c.id===id)
  if(!n)throw Error('검증된 OP Stack 메인넷이 아닙니다.')
  return n
}
const factory:Address='0xEAB7DE19B50083C1a7b95e01fF19Ace614C83536'
export function opContracts(id:number){
  const c=opChain(id).contracts
  return {l1:getAddress(c.l1StandardBridge[1].address),l2:getAddress(c.l2StandardBridge.address),
    portal:getAddress(c.portal[1].address),game:id===10||id===130?factory:getAddress(c.disputeGameFactory[1].address)}
}
export function proofTarget(id:number){
  const chain=opChain(id)
  return {...chain,contracts:{...chain.contracts,disputeGameFactory:{1:{address:opContracts(id).game}}}}
}
