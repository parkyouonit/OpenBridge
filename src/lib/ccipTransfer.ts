import { getAddress, parseUnits, toHex, zeroAddress } from 'viem'
import { activeRamps, choices, loadCatalog, type Pair, type RampPair } from './ccipNetworks'
import { evmFunds } from './amountBalance'
import { rpc, evmFee, evmPool, evmPlan } from './ccipEvm'
import { unavailable } from './ccipSupport'
export { unavailable } from './ccipSupport'
import { solTokenBalance, solRead, solState, solFee, solPlan } from './zetaSolana'
import { transfer, ZETA, type Transfer } from './zetaRoute'
import { aptosTokenBalance, aptosAccount, aptosAddress, aptosFee, aptosPlan, aptosPool, type AptosWallet } from './ccipAptos'
import { registeredSolana, jupiterAccount, rabbyState, signReviewed, type Jupiter, type Plan } from './zetaWallets'
import { atomicAvailable } from './ccipBatch'
import type { WalletProvider } from './wallet'
export type Intent = {
  path: Pair
  input: string
  sender: string
  recipient: string
  amount: bigint
  receiveAmount: bigint
  sol?: Transfer
}
export type NetworkPlan = (import('./ccipBatch').BatchPlan | Plan | Awaited<ReturnType<typeof aptosPlan>>) & {gasSymbol?:string}
type Funds = { reserve: bigint; minting: boolean; inbound: bigint | null; outbound: bigint | null }
export type NetworkReview = {
  transfer: Intent
  checked: number
  capacity?: Funds
  fee?: bigint
  plan?: NetworkPlan
  ramps?: RampPair
  reason?: string
}
export async function ccipFunds(p: Pair, sender: string) {
  const { tokenAddress, decimals } = p.sendToken
  const precision = Math.min(decimals, p.receiveToken.decimals)
  if (p.source.family === 'evm') {
    if (getAddress(tokenAddress) === zeroAddress) throw Error('CCIP 토큰 주소 확인 실패')
    return { ...await evmFunds(rpc(p.source), Number(p.source.chainId), sender, tokenAddress, decimals), precision }
  }
  const read = p.source.family === 'solana' ? solTokenBalance : p.source.family === 'aptos' ? aptosTokenBalance : undefined
  if (!read) throw Error('이 지갑은 잔고 조회를 지원하지 않습니다.')
  return { raw: await read(sender, tokenAddress, decimals), decimals, precision }
}

export function intent(
  path: Pair,
  input: string,
  accounts: { evm?: string; solana?: string; aptos?: string },
): Intent {
  const reason = unavailable(path)
  if (reason) throw Error(reason)
  const address = (n: Pair['source']) => {
    const a = accounts[n.family as keyof typeof accounts]
    if (!a) throw Error(n.name + '에 사용할 지갑을 연결하세요.')
    if (n.family === 'evm') {
      const checked = getAddress(a)
      if (checked === zeroAddress) throw Error('EVM 지갑 주소 확인 불가')
      return checked
    }
    return n.family === 'aptos' ? aptosAddress(a) : a
  }
  const sender = address(path.source),
    recipient = address(path.dest),
    precision = Math.min(path.sendToken.decimals, path.receiveToken.decimals)
  if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(input) || input.length > 80 || (input.split('.')[1]?.length || 0) > precision)
    throw Error('양쪽 체인에서 표현 가능한 소수점 ' + precision + '자리 이내 수량을 입력하세요.')
  const amount = parseUnits(input, path.sendToken.decimals),
    receiveAmount = parseUnits(input, path.receiveToken.decimals)
  for (const [v, n] of [
    [amount, path.source],
    [receiveAmount, path.dest],
  ] as const)
    if (v <= 0n || v >= 1n << (n.family === 'evm' ? 256n : 64n)) throw Error('전송 수량 범위를 확인하세요.')
  let sol: Transfer | undefined
  if (path.source.family === 'solana' || path.dest.family === 'solana') {
    const outgoing = path.source.family === 'evm',
      [e, s] = outgoing ? [path.sendToken, path.receiveToken] : [path.receiveToken, path.sendToken]
    sol = transfer(
      outgoing ? 'eth-sol' : 'sol-eth',
      accounts.evm!,
      accounts.solana!,
      input,
      {
        symbol: path.symbol,
        token: getAddress(e.tokenAddress),
        pool: getAddress(e.pool.address),
        mint: s.tokenAddress,
        state: s.pool.address,
        ethDecimals: e.decimals,
        solDecimals: s.decimals,
        ethVersion: e.pool.version,
        ethType: e.pool.rawType,
        solType: s.pool.rawType,
        out: true,
        back: true,
      },
      BigInt((outgoing ? path.source : path.dest).selector),
    )
  }
  return { path, input, amount, receiveAmount, sender, recipient, sol }
}
export function checkFunds(i: Intent, c: Funds) {
  if (typeof c.reserve !== 'bigint' || c.reserve < i.receiveAmount)
    throw Error(
      c.minting
        ? '도착 풀의 발행 가능량이 부족합니다.'
        : '도착 풀의 실제 ' + i.path.symbol + ' 잔고가 부족합니다.',
    )
  for (const [name, limit, amount] of [
    ['출발', c.outbound, i.amount],
    ['도착', c.inbound, i.receiveAmount],
  ] as const)
    if (limit !== null && (typeof limit !== 'bigint' || limit < amount))
      throw Error(name + ' 풀의 현재 전송 한도가 부족하거나 확인되지 않았습니다.')
}
export async function reviewNetwork(i: Intent, wallet?: WalletProvider): Promise<NetworkReview> {
  const r: NetworkReview = { transfer: i, checked: Date.now() },
    p = i.path
  try {
    const [catalog, l] = await Promise.all([loadCatalog(), activeRamps(p)])
    if (!choices(catalog, p.source.selector, p.dest.selector).some((x) => JSON.stringify(x) === JSON.stringify(p)))
      throw Error('공식 경로·토큰 등록이 변경되었습니다. 목록을 새로고침하세요.')
    r.ramps = l
    if (
      i.sol &&
      (!/^1\.6\.|^2\./.test(l.version) || (p.source.family === 'solana' && l.onRampAddress !== ZETA.solRouter))
    )
      throw Error('검증된 Solana CCIP 램프가 아닙니다.')
    const solVersion = l.version.startsWith('2.') ? '2.0.0' : '1.6.0'
    const read = async (out: boolean) => {
      const n = out ? p.source : p.dest
      try {
        if (n.family === 'evm') return await evmPool(i, l, out)
        if (n.family === 'aptos') return await aptosPool(i, l, out)
        const s = await solRead((c) => solState(c, i.sol!, solVersion, out ? undefined : l.offRampAddress))
        if (!out && !s.ramps.some((a) => BigInt(a) === BigInt(l.onRampAddress)))
          throw Error('Solana 수신 램프의 출발 계약이 일치하지 않습니다.')
        return s
      } catch (e) {
        throw Error(n.name + ' · ' + (e instanceof Error ? e.message.split('\n')[0] : String(e)))
      }
    }
    const [out, inc, fee] = await Promise.allSettled([
      read(true),
      read(false),
      p.source.family === 'evm'
        ? evmFee(i)
        : p.source.family === 'aptos'
          ? aptosFee(i)
          : solRead((c) => solFee(c, i.sol!, solVersion)),
    ])
    if (fee.status === 'fulfilled' && fee.value > 0n) r.fee = fee.value
    if (out.status === 'rejected') throw out.reason
    if (inc.status === 'rejected') throw inc.reason
    r.capacity = {
      reserve: inc.value.reserve,
      minting: inc.value.minting,
      inbound: inc.value.limit,
      outbound: out.value.limit,
    }
    checkFunds(i, r.capacity)
    if (r.fee === undefined) throw Error('공식 라우터의 수수료 확인 불가')
    r.plan =
      p.source.family === 'evm'
        ? await evmPlan(i, r.fee, await atomicAvailable(wallet, i.sender, Number(p.source.chainId)))
        : p.source.family === 'aptos'
          ? await aptosPlan(i, r.fee)
          : await solRead((c) => solPlan(c, i.sol!, r.fee!, solVersion))
  } catch (e) {
    r.reason = e instanceof Error ? e.message.split('\n')[0] : String(e)
  }
  return r
}
export function reviewed(old: NetworkReview, next: NetworkReview) {
  const a = old.transfer,
    b = next.transfer
  if (!old.plan || !next.plan || next.reason || !next.capacity || old.fee === undefined || next.fee === undefined)
    throw Error(next.reason || '사전 검사 미완료')
  checkFunds(b, next.capacity)
  if (
    old.plan.kind !== next.plan.kind ||
    old.plan.gasSymbol !== next.plan.gasSymbol ||
    (old.plan.kind==='approve' && next.plan.kind==='approve' &&
      (old.plan.request.to!==next.plan.request.to || old.plan.request.data!==next.plan.request.data)) ||
    JSON.stringify(a.path) !== JSON.stringify(b.path) ||
    a.sender !== b.sender ||
    a.recipient !== b.recipient ||
    a.amount !== b.amount ||
    a.receiveAmount !== b.receiveAmount ||
    JSON.stringify(old.ramps) !== JSON.stringify(next.ramps) ||
    next.fee > old.fee ||
    next.plan.networkFee > old.plan.networkFee ||
    Date.now() - next.checked > 90000
  )
    throw Error('경로·금액·수수료가 변경되었습니다. 새 견적을 확인하세요.')
  return next.plan
}
export async function checkWallets(i: Intent, r?: WalletProvider, j?: Jupiter, apt?: AptosWallet) {
  for (const [n, a] of [
    [i.path.source, i.sender],
    [i.path.dest, i.recipient],
  ] as const) {
    if (n.family === 'evm') {
      if (!r) throw Error('EVM 지갑을 연결하세요.')
      const state = await rabbyState(r)
      if (state.address !== a || (n === i.path.source && state.chain !== Number(n.chainId)))
        throw Error('EVM 지갑 계정 또는 출발 체인이 변경됐습니다.')
    } else if (n.family === 'solana') {
      if (!j || !registeredSolana(j) || jupiterAccount(j)?.address !== a)
        throw Error('Solana 지갑 계정을 다시 확인하세요.')
    } else if (n.family === 'aptos') {
      if (!apt) throw Error('Aptos 지갑을 연결하세요.')
      const current = await aptosAccount(apt)
      if (current.address !== a) throw Error('Aptos 계정이 변경됐습니다.')
    } else throw Error('지원 지갑 확인 불가')
  }
}
export async function submitNetwork(
  i: Intent,
  plan: NetworkPlan,
  r?: WalletProvider,
  j?: Jupiter,
  apt?: AptosWallet,
) {
  await checkWallets(i, r, j, apt)
  if (plan.kind === 'sol-send' && i.path.source.family === 'solana') return signReviewed(i.sol!, plan, r!, j!)
  if (plan.kind === 'aptos-send' && i.path.source.family === 'aptos') {
    const res = await apt!.features['aptos:signAndSubmitTransaction'].signAndSubmitTransaction(plan.request)
    if (res.status === 'Rejected') throw Object.assign(Error('지갑에서 거절했습니다.'), { code: 4001 })
    if (res.status !== 'Approved' || !/^0x[\da-f]{64}$/i.test(res.args?.hash || ''))
      throw Error('Aptos 제출 결과 확인 필요')
    return res.args!.hash
  }
  if ((plan.kind !== 'eth-send' && plan.kind !== 'approve') || i.path.source.family !== 'evm' || !r)
    throw Error('출발 지갑 유형 불일치')
  const tx = await r.request({
    method: 'eth_sendTransaction',
    params: [
      {
        from: i.sender,
        to: plan.request.to,
        data: plan.request.data,
        value: toHex(plan.request.value),
        chainId: toHex(Number(i.path.source.chainId)),
      },
    ],
  })
  if (typeof tx !== 'string' || !/^0x[\da-f]{64}$/i.test(tx)) throw Error('EVM 지갑 거래 제출 결과 확인 필요')
  return tx
}
