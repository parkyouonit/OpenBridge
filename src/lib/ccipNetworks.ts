import { zetaAsset } from './ccipDirectory'

export type Network = {
  key: string
  selector: string
  chainId: string | number
  family: string
  name: string
  router?: string
  registry?: string
  rmn?: string
}
type ChainEntry = {
  selector: string
  chainId: string | number
  displayName: string
  chainFamily: string
  supported: boolean
  router?: string
  tokenAdminRegistry?: string
  rmn?: string
  internalId: string
}
export type Deployment = {
  tokenAddress: string
  decimals: number
  destinations: string[]
  pool: { address: string; version: string; rawType: string; type: string }
}
type Lane = {
  sourceChain: ChainEntry
  destinationChain: ChainEntry
  supportedTokens: string[]
}
export type Catalog = ReturnType<typeof parseCatalog>
export type Pair = {
  source: Network
  dest: Network
  symbol: string
  sendToken: Deployment
  receiveToken: Deployment
}
export const ethSelector = '5009297550715157269',
  solSelector = '124615329519749607'
const pinned = (evm: boolean, other: string): Deployment => ({
  tokenAddress: evm ? zetaAsset.token : zetaAsset.mint,
  decimals: evm ? zetaAsset.ethDecimals : zetaAsset.solDecimals,
  destinations: [other],
  pool: {
    address: evm ? zetaAsset.pool : zetaAsset.state,
    version: evm ? zetaAsset.ethVersion : '1.0.0',
    rawType: 'LockReleaseTokenPool',
    type: 'lockRelease',
  },
})
export function parseCatalog(
  chains: Record<string, Record<string, ChainEntry>>,
  lanes: Record<string, Lane>,
  tokens: Record<string, Record<string, Deployment>>,
) {
  const networks = new Map<string, Network>()
  for (const [family, group] of Object.entries(chains))
    for (const [key, c] of Object.entries(group)) {
      if (c.supported && /^\d+$/.test(c.selector) && c.chainFamily === family)
        networks.set(c.selector, {
          key,
          selector: c.selector,
          chainId: c.chainId,
          name: c.displayName,
          family,
          router: c.router,
          registry: c.tokenAdminRegistry,
          rmn: c.rmn,
        })
    }
  const routes = new Map<string, string[]>()
  for (const { sourceChain: a, destinationChain: b, supportedTokens } of Object.values(lanes)) {
    for (const c of [a, b])
      if (!networks.has(c.selector)) {
        const family = c.internalId.split('-')[0]
        networks.set(c.selector, {
          key: family + '-' + c.chainId,
          selector: c.selector,
          chainId: c.chainId,
          family,
          name: c.displayName,
        })
      }
    routes.set(a.selector + '>' + b.selector, supportedTokens || [])
  }
  return { networks, routes, tokens }
}
async function directory<T>(part: string): Promise<T> {
  const r = await fetch('https://docs.chain.link/api/ccip/v1/' + part + '?environment=mainnet', {
    cache: 'no-cache',
    signal: AbortSignal.timeout(16000),
  })
  if (!r.ok) throw Error('공식 CCIP 디렉터리 조회 실패 · ' + part)
  const v = await r.json()
  if (v.metadata?.environment !== 'mainnet' || !v.data || typeof v.data !== 'object')
    throw Error('CCIP 메인넷 목록 확인 불가')
  return v.data
}
export async function loadCatalog() {
  const [c, l, t] = await Promise.all([
    directory<Parameters<typeof parseCatalog>[0]>('chains'),
    directory<Parameters<typeof parseCatalog>[1]>('lanes'),
    directory<Parameters<typeof parseCatalog>[2]>('tokens'),
  ])
  return parseCatalog(c, l, t)
}
export function choices(c: Catalog, source: string, dest: string): Pair[] {
  const a = c.networks.get(source),
    b = c.networks.get(dest),
    names = c.routes.get(source + '>' + dest)
  if (!a || !b || !names || source === dest) return []
  const result: Pair[] = []
  const zeta = (source === ethSelector && dest === solSelector) || (source === solSelector && dest === ethSelector)
  if (zeta)
    result.push({
      source: a,
      dest: b,
      symbol: 'ZETA',
      sendToken: pinned(source === ethSelector, b.key),
      receiveToken: pinned(dest === ethSelector, a.key),
    })
  for (const symbol of [...new Set(names)].sort((x, y) => x.localeCompare(y))) {
    // The Ethereum → Optimism rsETH pool has a 2 wei ceiling, below a usable amount.
    if (Number(a.chainId)===1 && Number(b.chainId)===10 && symbol.toLowerCase()==='rseth') continue
    if (zeta && symbol === 'ZETA') continue
    const s = c.tokens[symbol]?.[a.key],
      d = c.tokens[symbol]?.[b.key]
    if (
      !s?.destinations?.includes(b.key) ||
      !d ||
      ![s, d].every(
        (x) =>
          x.tokenAddress && x.pool?.address && Number.isInteger(x.decimals) && x.decimals >= 0 && x.decimals <= 36,
      )
    )
      continue
    result.push({ source: a, dest: b, symbol, sendToken: s, receiveToken: d })
  }
  return result
}
export type RampPair = { onRampAddress: string; offRampAddress: string; version: string }
export async function activeRamps(p: Pair): Promise<RampPair> {
  const query = new URLSearchParams({
    sourceChainSelector: p.source.selector,
    destChainSelector: p.dest.selector,
    environment: 'mainnet',
  })
  const r = await fetch('https://api.ccip.chain.link/v2/lanes?' + query, {
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  })
  if (!r.ok) throw Error('공식 CCIP 운영 상태 조회 실패')
  const v = await r.json()
  const lanes = (v.lanes || []).filter(
    (l: RampPair & { sourceChainSelector: string; destChainSelector: string; status: string }) =>
      l.sourceChainSelector === p.source.selector &&
      l.destChainSelector === p.dest.selector &&
      l.status === 'OPERATIONAL',
  )
  // Where versions coexist, the source router's active on-ramp is verified again on-chain.
  const lane = lanes.sort((a: RampPair, b: RampPair) =>
    b.version.localeCompare(a.version, undefined, { numeric: true }),
  )[0]
  if (!lane?.onRampAddress || !lane.offRampAddress)
    throw Error('이 방향의 CCIP 경로가 운영 상태로 확인되지 않았습니다.')
  return lane
}
