import {
  bytesToHex,
  concat,
  encodeAbiParameters,
  getAddress,
  pad,
  parseUnits,
  zeroAddress,
  zeroHash,
  type Address,
} from 'viem'
import bs58 from 'bs58'
import { zetaAsset, type Asset } from './ccipDirectory'

// ZetaChain migration guide, and Chainlink mainnet Directory (Ethereum / Solana).
export const ZETA = {
  token: '0xf091867EC603A6628eD83D274E835539D82e9cc8',
  pool: '0x3476bcB56dB2d0F39452FC09d85F47E40A64f64d',
  lockbox: '0xB76776cf3150baBF393A9E72ed9f42A9693B4438',
  router: '0x80226fc0Ee2b096224EeAc085Bb9a8cba1146f7D',
  registry: '0xb22764f98dD05c789929716D677382Df22C05Cb6',
  mint: 'BdpN5F9DQwm3rFbzT3xJiCLeUbjQHUphLCKEKfYPtnaK',
  state: 'DTMi9GKMLEiwNm9pRExsJTn2YUt9qgNpKgb2hsgfSzHC',
  program: '8eqh8wppT9c5rw4ERqNCffvU6cNFJWff9WmkcYtmGiqC',
  solRouter: 'Ccip842gzYHhvdDkSyi2YVCoAWPbYJoApMFzSxQroE9C',
  solOffRamp: 'off43sBHBsmWTU6VbfwKYCNwyJ4rSDhunYvz3QL7bF9',
  ethOffRamp: '0x408428bca0e24A25ac8baAc1b70f64AF257717c3',
  solRmn: 'RmnXLft1mSEwDgMKu2okYuHkiazxntFFcZFrrcXxYg7',
  ethSelector: 5009297550715157269n,
  solSelector: 124615329519749607n,
} as const
export type Direction = 'eth-sol' | 'sol-eth'
export type Transfer = ReturnType<typeof transfer>
export function transfer(
  direction: Direction,
  rabby: string,
  jupiter: string,
  input: string,
  asset: Asset = zetaAsset,
  evmSelector: bigint = ZETA.ethSelector,
) {
  const precision = Math.min(asset.ethDecimals, asset.solDecimals)
  if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(input) || (input.split('.')[1]?.length || 0) > precision || input.length > 80)
    throw Error('양쪽 체인에서 표현 가능한 소수점 ' + precision + '자리 이내의 수량을 입력하세요.')
  if (!(direction === 'eth-sol' ? asset.out : asset.back)) throw Error('선택한 방향으로 등록되지 않은 토큰입니다.')
  const solAmount = parseUnits(input, asset.solDecimals)
  if (solAmount <= 0n || solAmount > (1n << 64n) - 1n) throw Error('전송 수량 범위를 확인하세요.')
  const account = getAddress(rabby)
  if (account === zeroAddress || bs58.decode(jupiter).length !== 32 || /^1{32}$/.test(jupiter))
    throw Error('연결된 지갑 주소를 확인하세요.')
  return {
    direction,
    evmSelector,
    asset,
    rabby: account,
    jupiter,
    input,
    solAmount,
    ethAmount: parseUnits(input, asset.ethDecimals),
    sender: direction === 'eth-sol' ? account : jupiter,
    recipient: direction === 'eth-sol' ? jupiter : account,
  }
}
export function ethMessage(t: Transfer) {
  const receiver = bytesToHex(bs58.decode(t.jupiter))
  const encoded = encodeAbiParameters(
    [{ type: 'uint32' }, { type: 'uint64' }, { type: 'bool' }, { type: 'bytes32' }, { type: 'bytes32[]' }],
    [0, 0n, true, receiver, []],
  )
  return {
    receiver: zeroHash,
    data: '0x' as const,
    tokenAmounts: [{ token: t.asset.token, amount: t.ethAmount }],
    feeToken: zeroAddress,
    extraArgs: concat(['0x1f3b3aba', encoded]),
  }
}
export function solMessage(t: Transfer) {
  return {
    receiver: t.rabby,
    tokenAmounts: [{ token: t.asset.mint, amount: t.solAmount }],
    extraArgs: {
      gasLimit: 0n,
      finality: 'finalized' as const,
      ccvs: [],
      ccvArgs: [],
      executor: '',
      executorArgs: '0x',
      tokenReceiver: '',
      tokenArgs: '0x',
    },
  }
}
export type Capacity = { reserve: bigint; minting?: boolean; outbound: bigint | null; inbound: bigint | null }
export function guardCapacity(t: Transfer, c: Capacity) {
  const [source, dest] = t.direction === 'eth-sol' ? [t.ethAmount, t.solAmount] : [t.solAmount, t.ethAmount]
  if (typeof c.reserve !== 'bigint') throw Error('도착 풀 잔고 확인 불가')
  if (c.reserve < dest)
    throw Error(
      c.minting
        ? '도착 토큰의 발행 가능량이 부족합니다.'
        : '도착 풀의 실제 ' + t.asset.symbol + ' 잔고가 부족합니다.',
    )
  if (c.outbound !== null && (typeof c.outbound !== 'bigint' || c.outbound < source))
    throw Error('출발 풀의 현재 송신 한도가 부족하거나 확인되지 않았습니다.')
  if (c.inbound !== null && (typeof c.inbound !== 'bigint' || c.inbound < dest))
    throw Error('도착 풀의 현재 수신 한도가 부족하거나 확인되지 않았습니다.')
}
