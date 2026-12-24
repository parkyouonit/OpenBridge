import type { Address } from 'viem'
import { mainnet, bsc, arbitrum, base, optimism, polygon, avalanche, hyperEvm, fraxtal } from 'viem/chains'
// Pinned mainnet deployments. No contract or RPC may be supplied by a search result.
const opWeth = '0x4200000000000000000000000000000000000006'
export const stEth = '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84' as const
export const wrappers = [
  [mainnet, 'WETH', '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', 'ethereum'],
  [bsc, 'WBNB', '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', 'bsc'],
  [base, 'WETH', opWeth, 'base'],
  [arbitrum, 'WETH', '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', 'arbitrum-one'],
  [optimism, 'WETH', opWeth, 'optimism'],
  [avalanche, 'WAVAX', '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7', 'avalanche-c-chain'],
  [polygon, 'WPOL', '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270', 'polygon-bor'],
  [fraxtal, 'WFRAX', '0xFc00000000000000000000000000000000000002', 'fraxtal'],
  [hyperEvm, 'WHYPE', '0x5555555555555555555555555555555555555555', 'hyperliquid'],
  [mainnet, 'wstETH', '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', 'ethereum'],
] as const
export const wrapPairs = wrappers.map(([chain, wrapped, address, slug]) => ({
  id: chain.id + '-' + wrapped,
  chain,
  wrapped,
  address: address.toLowerCase() as Address,
  token: wrapped === 'wstETH' ? 'stETH' : chain.id === 137 ? 'POL' : chain.id === 252 ? 'FRAX' : chain.nativeCurrency.symbol,
  name: chain.id === 56 ? 'BNB Chain' : chain.id === 42161 ? 'Arbitrum' : chain.name,
  rpc:
    chain.id === 252 ? ['https://rpc.frax.com','https://fraxtal.drpc.org'] : chain.id === 999
      ? ['https://rpc.hyperliquid.xyz/evm']
      : [`https://${slug}-rpc.publicnode.com`, ...chain.rpcUrls.default.http],
  explorer: chain.blockExplorers.default.url,
}))
export type WrapPair = {id:string;chain:{id:number;name:string;nativeCurrency:{symbol:string}};
  token:string;wrapped:string;name:string;address:Address;rpc:string[];explorer:string}
export const solPair = {
  id: 'sol-wsol',
  name: 'Solana',
  token: 'SOL',
  wrapped: 'WSOL',
  address: 'So11111111111111111111111111111111111111112',
  explorer: 'https://explorer.solana.com',
}
export type Conversion = WrapPair | (typeof solPair & { id: 'sol-wsol' })
export const conversions: Conversion[] = [...wrapPairs, { ...solPair, id: 'sol-wsol' }]
export type Direction = 'wrap' | 'unwrap'
export type WrapReceipt = {
  pair: string
  account: string
  amount: string
  action: Direction | 'approve'
  hash: string
  status: 'pending' | 'confirmed' | 'failed'
  time: number
}
export type Balances = { token: bigint; wrapped: bigint; gas: bigint }
export type WrapPlan = {
  pair: string
  account: string
  amount: bigint
  expected: bigint
  action: WrapReceipt['action']
  fee: bigint
  rent?: bigint
  checked: number
}
export function checkPlan(old: WrapPlan, now: WrapPlan) {
  if (
    Date.now() - old.checked > 90000 ||
    old.action !== now.action ||
    old.pair !== now.pair ||
    old.account !== now.account ||
    old.amount !== now.amount ||
    now.expected < old.expected ||
    now.fee > old.fee ||
    (now.rent ?? 0n) > (old.rent ?? 0n)
  )
    throw Error('수량, 계정, 승인 또는 수수료가 달라졌습니다. 다시 조회하세요.')
}
