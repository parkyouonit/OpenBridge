import {
  createPublicClient,
  fallback,
  http,
  encodeFunctionData,
  erc20Abi,
  parseAbi,
  decodeFunctionResult,
  getAddress,
  toHex,
  type Address,
  type Hex,
} from 'viem'
import type { WalletProvider } from './wallet'
import { checkPlan, stEth, type WrapPair, type WrapPlan, type Direction } from './wrapCatalog'
const abi = parseAbi([
  'function deposit() payable',
  'function withdraw(uint256)',
  'function wrap(uint256) returns (uint256)',
  'function unwrap(uint256) returns (uint256)',
  'function getWstETHByStETH(uint256) view returns (uint256)',
  'function getStETHByWstETH(uint256) view returns (uint256)',
  'function stETH() view returns (address)',
])
function client(p: WrapPair) {
  return createPublicClient({
    transport: fallback(
      p.rpc.map((url) => http(url, { timeout: 7000, retryCount: 0 })),
      { retryCount: 0 },
    ),
  })
}
export async function wrapBalances(p: WrapPair, account: Address) {
  const c = client(p)
  const balance = (address: Address) =>
    c.readContract({ address, abi: erc20Abi, functionName: 'balanceOf', args: [account] })
  const [chain, code, symbol, decimals, gas, wrapped, underlying, st] = await Promise.all([
    c.getChainId(),
    c.getCode({ address: p.address }),
    c.readContract({ address: p.address, abi: erc20Abi, functionName: 'symbol' }),
    c.readContract({ address: p.address, abi: erc20Abi, functionName: 'decimals' }),
    c.getBalance({ address: account }),
    balance(p.address),
    p.wrapped === 'wstETH' ? c.readContract({ address: p.address, abi, functionName: 'stETH' }) : undefined,
    p.wrapped === 'wstETH' ? balance(stEth) : undefined,
  ])
  if (
    chain !== p.chain.id ||
    !code ||
    code === '0x' ||
    symbol !== p.wrapped ||
    decimals !== 18 ||
    (p.wrapped === 'wstETH' && underlying?.toLowerCase() !== stEth.toLowerCase())
  )
    throw Error('선택한 체인의 래퍼 계약과 토큰을 확인하지 못했습니다.')
  return { gas, wrapped, token: st ?? gas }
}
export function wrapRequest(p: WrapPair, action: WrapPlan['action'], amount: bigint) {
  if (action === 'approve') {
    if (p.wrapped !== 'wstETH') throw Error('이 토큰은 사용 승인이 필요하지 않습니다.')
    return {
      to: stEth,
      value: 0n,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [p.address, amount] }),
    }
  }
  if (p.wrapped === 'wstETH')
    return { to: p.address, value: 0n, data: encodeFunctionData({ abi, functionName: action, args: [amount] }) }
  return action === 'wrap'
    ? { to: p.address, value: amount, data: encodeFunctionData({ abi, functionName: 'deposit' }) }
    : { to: p.address, value: 0n, data: encodeFunctionData({ abi, functionName: 'withdraw', args: [amount] }) }
}
export async function quoteWrap(
  p: WrapPair,
  account: Address,
  direction: Direction,
  amount: bigint,
): Promise<WrapPlan> {
  const c = client(p)
  const b = await wrapBalances(p, account)
  if (amount <= 0n || amount > (direction === 'wrap' ? b.token : b.wrapped))
    throw Error('입력한 수량과 지갑 잔액을 확인하세요.')
  let action: WrapPlan['action'] = direction,
    expected = amount
  if (p.wrapped === 'wstETH') {
    expected = await c.readContract({
      address: p.address,
      abi,
      functionName: direction === 'wrap' ? 'getWstETHByStETH' : 'getStETHByWstETH',
      args: [amount],
    })
    if (!expected) throw Error('예상 수령 수량이 0입니다.')
    if (
      direction === 'wrap' &&
      (await c.readContract({
        address: stEth,
        abi: erc20Abi,
        functionName: 'allowance',
        args: [account, p.address],
      })) < amount
    )
      action = 'approve'
  }
  const req = wrapRequest(p, action, amount)
  const [sim, units, price] = await Promise.all([
    c.call({ account, ...req }),
    c.estimateGas({ account, ...req }),
    c.getGasPrice(),
  ])
  if (
    action === 'approve' &&
    (!sim.data || !decodeFunctionResult({ abi: erc20Abi, functionName: 'approve', data: sim.data }))
  )
    throw Error('사용 승인 시뮬레이션을 확인할 수 없습니다.')
  if (
    p.wrapped === 'wstETH' &&
    action !== 'approve' &&
    (!sim.data || decodeFunctionResult({ abi, functionName: action, data: sim.data }) < expected)
  )
    throw Error('실제 변환 예상량을 확인할 수 없습니다.')
  const fee = (units * price * 12n + 9n) / 10n
  if (!fee || b.gas < req.value + fee) throw Error('네트워크 수수료 잔액을 남겨 주세요.')
  return { action, expected, account, amount, fee, checked: Date.now(), pair: p.id }
}
export async function submitWrap(
  p: WrapPair,
  old: WrapPlan,
  wallet: WalletProvider,
  signal: AbortSignal,
  beforeSend: () => void,
) {
  const fresh = await quoteWrap(
    p,
    getAddress(old.account),
    old.action === 'unwrap' ? 'unwrap' : 'wrap',
    old.amount,
  )
  checkPlan(old, fresh)
  const [accounts, id] = await Promise.all([
    wallet.request({ method: 'eth_accounts' }),
    wallet.request({ method: 'eth_chainId' }),
  ])
  if (
    !Array.isArray(accounts) ||
    getAddress(accounts[0]) !== getAddress(fresh.account) ||
    Number(id) !== p.chain.id
  )
    throw Error('지갑 계정 또는 체인이 변경됐습니다.')
  const req = wrapRequest(p, fresh.action, fresh.amount)
  signal.throwIfAborted()
  beforeSend()
  const hash = await wallet.request({
    method: 'eth_sendTransaction',
    params: [{ ...req, from: fresh.account, chainId: toHex(p.chain.id), value: toHex(req.value) }],
  })
  if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash)) throw Error('지갑에서 제출 결과를 확인하세요.')
  return hash
}
export async function wrapStatus(p: WrapPair, hash: string) {
  const c = client(p)
  if ((await c.getChainId()) !== p.chain.id) throw Error('영수증 네트워크 불일치')
  const r = await c.getTransactionReceipt({ hash: hash as Hex })
  return r.status === 'success' ? ('confirmed' as const) : ('failed' as const)
}
