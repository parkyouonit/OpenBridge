import { erc20Abi, formatUnits, getAddress, zeroAddress, type PublicClient } from 'viem'

export type WalletFunds = { raw: bigint; decimals: number; precision?: number; cap?: bigint }
export type FeeEstimate = (amount: bigint) => Promise<{ network: bigint; extra?: bigint }>

export function basisPoints(input: string): bigint {
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(input.trim())
  const value = match ? BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0')) : 0n
  if (value <= 0n || value > 10000n) throw Error('0.01~100 사이의 비율을 소수 둘째 자리까지 입력하세요.')
  return value
}

// Keep all token math in base units. In particular, do not round up when the
// destination token or the OFT shared denomination supports fewer decimals.
export function portion(funds: WalletFunds, points: bigint, max?: bigint) {
  const { raw, decimals, precision = decimals, cap = raw } = funds
  if (raw < 0n || cap < 0n || points <= 0n || points > 10000n ||
      ![decimals, precision].every(n => Number.isInteger(n) && n >= 0 && n <= 36))
    throw Error('잔고와 토큰 단위를 다시 확인하세요.')
  const unit = 10n ** BigInt(Math.max(0, decimals - precision))
  const part = raw * points / 10000n
  const limit = max !== undefined && max < cap ? max : cap
  const amount = (part > limit ? limit : part) / unit * unit
  if (amount <= 0n) throw Error('선택한 수량이 전송 가능 최소 단위보다 작습니다.')
  return formatUnits(amount, decimals)
}

// Only run in response to a request for the native maximum. The probe and
// confirmation are unsigned simulations. The regular review still runs later.
export async function nativeMaximum(balance: bigint, estimate: FeeEstimate) {
  if (balance < 2n) throw Error('수수료를 남길 수 있는 잔고가 없습니다.')
  let probe = balance / 2n
  for (let pass = 0; pass < 3; pass++) {
    const { network, extra = 0n } = await estimate(probe)
    if (network <= 0n || extra < 0n) throw Error('수수료를 확인할 수 없습니다.')
    const safe = balance - extra - (network * 125n + 99n) / 100n
    if (safe <= 0n) throw Error('수수료를 제외한 사용 가능 잔고가 없습니다.')
    if (pass && safe >= probe) return probe
    // Fee changes between probes must never increase the amount already tested.
    probe = safe
  }
  throw Error('수수료가 변경되었습니다. 최대 수량을 다시 조회하세요.')
}

export async function evmFunds(
  c: Pick<PublicClient, 'getChainId' | 'getBalance' | 'readContract'>,
  chainId: number, wallet: string, token: string, decimals: number,
): Promise<WalletFunds> {
  const account = getAddress(wallet), address = getAddress(token)
  if (account === zeroAddress || await c.getChainId() !== chainId) throw Error('출발 체인이나 지갑 주소를 확인하세요.')
  if (address === zeroAddress) return { raw: await c.getBalance({ address: account }), decimals }
  const [raw, actual] = await Promise.all([
    c.readContract({ address, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
    c.readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
  ])
  if (actual !== decimals) throw Error('출발 토큰 단위가 일치하지 않습니다.')
  return { raw, decimals }
}
