import { getAddress, isAddress, type Address } from 'viem'
import bs58 from 'bs58'
const genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
export type Asset = {
  symbol: string
  token: Address
  mint: string
  pool: Address
  state: string
  ethDecimals: number
  solDecimals: number
  ethType: string
  solType: string
  ethVersion: string
  out: boolean
  back: boolean
}
export const zetaAsset: Asset = {
  symbol: 'ZETA',
  token: '0xf091867EC603A6628eD83D274E835539D82e9cc8',
  mint: 'BdpN5F9DQwm3rFbzT3xJiCLeUbjQHUphLCKEKfYPtnaK',
  pool: '0x3476bcB56dB2d0F39452FC09d85F47E40A64f64d',
  state: 'DTMi9GKMLEiwNm9pRExsJTn2YUt9qgNpKgb2hsgfSzHC',
  ethDecimals: 18,
  solDecimals: 9,
  ethType: 'LockReleaseTokenPool',
  solType: 'LockReleaseTokenPool',
  ethVersion: '2.0.0',
  out: true,
  back: true,
}
type Deployment = {
  tokenAddress: string
  decimals: number
  destinations: string[]
  pool: { address: string; rawType: string; version: string }
}
export function parseDirectory(data: Record<string, Record<string, Deployment>>) {
  const assets = [zetaAsset]
  for (const [symbol, chains] of Object.entries(data)) {
    const e = chains['1'],
      s = chains[genesis]
    if (symbol === 'ZETA' || !e || !s) continue
    const out = e.destinations?.includes(genesis),
      back = s.destinations?.includes('1')
    if (!out && !back) continue
    if (
      !e.pool ||
      !s.pool ||
      !isAddress(e.tokenAddress) ||
      !isAddress(e.pool.address) ||
      ![e.decimals, s.decimals].every((n) => Number.isInteger(n) && n >= 0 && n <= 36)
    )
      continue
    try {
      if (bs58.decode(s.tokenAddress).length !== 32 || bs58.decode(s.pool.address).length !== 32) continue
    } catch {
      continue
    }
    assets.push({
      symbol,
      token: getAddress(e.tokenAddress),
      mint: s.tokenAddress,
      pool: getAddress(e.pool.address),
      state: s.pool.address,
      ethDecimals: e.decimals,
      solDecimals: s.decimals,
      ethType: e.pool.rawType,
      solType: s.pool.rawType,
      ethVersion: e.pool.version,
      out,
      back,
    })
  }
  return assets
}
export async function loadAssets() {
  const resp = await fetch('https://docs.chain.link/api/ccip/v1/tokens?environment=mainnet', {
    signal: AbortSignal.timeout(12000),
    cache: 'no-cache',
  })
  if (!resp.ok) throw Error('Chainlink 토큰 디렉터리를 불러오지 못했습니다.')
  const body = await resp.json()
  if (body.metadata?.environment !== 'mainnet' || !body.data || typeof body.data !== 'object')
    throw Error('CCIP 공식 목록 형식 확인 불가')
  return parseDirectory(body.data)
}
export async function activeLane(outgoing: boolean) {
  const [s, d] = outgoing
    ? ['5009297550715157269', '124615329519749607']
    : ['124615329519749607', '5009297550715157269']
  const response = await fetch(
    'https://api.ccip.chain.link/v2/lanes?' +
      new URLSearchParams({ sourceChainSelector: s, destChainSelector: d, environment: 'mainnet' }),
    { cache: 'no-store', signal: AbortSignal.timeout(10000) },
  )
  if (!response.ok) throw Error('공식 CCIP 경로 운영 상태 확인 불가')
  const body = await response.json()
  const lane = body.lanes?.find(
    (l: { sourceChainSelector: string; destChainSelector: string; status: string; version: string }) =>
      l.sourceChainSelector === s &&
      l.destChainSelector === d &&
      l.status === 'OPERATIONAL' &&
      l.version.startsWith('2.'),
  )
  if (!lane) throw Error('공식 CCIP 2.0 경로가 운영 상태가 아닙니다.')
  return lane as { onRampAddress: string; offRampAddress: string }
}
