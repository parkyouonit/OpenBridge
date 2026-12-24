import rpcData from './ccipRpc.json'
import type { Network, Pair } from './ccipNetworks'

// The picker and the execution engine must reject the same unsupported lanes.
const endpoints: Record<string, { symbol: string; decimals: number; rpc: string[]; explorer?: string }> = {
  ...rpcData,
  295: { ...rpcData[295], rpc: ['https://mainnet.hashio.io/api','https://295.rpc.thirdweb.com'] },
  4217: { ...rpcData[4217], rpc: ['https://rpc.mainnet.tempo.xyz','https://rpc.tempo.xyz'] },
  61901: { symbol: 'MOVA', decimals: 18, rpc: [], explorer: 'https://scan.movan.movachain.com' },
  5042: { symbol: 'USDC', decimals: 18, rpc: ['https://rpc.mainnet.arc.io'], explorer: 'https://explorer.arc.io' },
}
export const evmNetwork = (n: Pick<Network,'chainId'>) => endpoints[String(n.chainId)]
export function unavailable(p: Pick<Pair, 'source' | 'dest'>) {
  for (const n of [p.source, p.dest]) {
    if(n.family==='evm'&&Number(n.chainId)===239)return 'TAC 전송은 일시 중지됐습니다.'
    if (!n.router || (!n.registry && n.family === 'evm'))
      return n.name + '의 공식 라우터·레지스트리 정보 확인 불가'
    if (!['evm', 'solana', 'aptos'].includes(n.family))
      return n.name + '의 지갑과 참여자 원장에서 도착 풀·한도를 검증할 수 없습니다.'
    if (n.family === 'evm' && !evmNetwork(n)) return n.name + '의 공개 메인넷 RPC를 확인할 수 없습니다.'
  }
  if (![p.source.family, p.dest.family].includes('evm'))
    return '이 체인 조합의 토큰 전송 검증을 사용할 수 없습니다.'
  return ''
}
