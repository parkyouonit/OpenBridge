import { getWallets } from '@wallet-standard/app'
import type { Wallet, WalletAccount } from '@wallet-standard/base'
import { getAddress, isAddressEqual, toHex } from 'viem'
import bs58 from 'bs58'
import type { WalletProvider } from './wallet'
import type { Transfer } from './zetaRoute'
export const solMainnet = 'solana:mainnet' as const
type JupiterFeatures = {
  'standard:disconnect'?: { disconnect(): Promise<void> }
  'standard:connect': { connect(options?: { silent: boolean }): Promise<{ accounts: readonly WalletAccount[] }> }
  'standard:events': { on(event: 'change', cb: () => void): () => void }
  'solana:signAndSendTransaction': {
    supportedTransactionVersions: readonly (number | string)[]
    signAndSendTransaction(input: {
      account: WalletAccount
      chain: typeof solMainnet
      transaction: Uint8Array
    }): Promise<{ signature: Uint8Array }[]>
  }
}
export type Jupiter = Wallet & { features: JupiterFeatures }
export function findJupiter(wallets: readonly Wallet[] = getWallets().get()): Jupiter | undefined {
  return wallets.find(
    (w) =>
      w.name === 'Jupiter' &&
      w.chains.includes(solMainnet) &&
      ['standard:connect', 'standard:events', 'solana:signAndSendTransaction'].every((f) => f in w.features),
  ) as Jupiter | undefined
}
export function solanaWallets(wallets: readonly Wallet[] = getWallets().get()): Jupiter[] {
  return wallets.filter((w): w is Jupiter => {
    const f = (w as Jupiter).features
    const send = f?.['solana:signAndSendTransaction']
    return !!w.name && !!w.chains?.includes(solMainnet) &&
      typeof f?.['standard:connect']?.connect === 'function' && typeof f?.['standard:events']?.on === 'function' &&
      typeof send?.signAndSendTransaction === 'function' && !!send.supportedTransactionVersions?.includes(0)
  })
}
export const registeredSolana = (wallet: Jupiter) => solanaWallets().includes(wallet)
export function jupiterAccount(w?: Jupiter) {
  return w?.accounts.find(
    (a) =>
      a.chains.includes(solMainnet) &&
      a.features.includes('solana:signAndSendTransaction') &&
      a.publicKey.length === 32 &&
      bs58.encode(Uint8Array.from(a.publicKey)) === a.address,
  )
}
export async function rabbyState(p: WalletProvider) {
  const [accounts, chain] = await Promise.all([
    p.request({ method: 'eth_accounts' }),
    p.request({ method: 'eth_chainId' }),
  ])
  return {
    address: Array.isArray(accounts) && accounts[0] ? getAddress(accounts[0]) : undefined,
    chain: Number(chain),
  }
}
export async function validateWallets(t: Transfer, p: WalletProvider, w: Jupiter) {
  const { address, chain } = await rabbyState(p)
  if (
    !address ||
    !isAddressEqual(address, t.rabby) ||
    chain !== 1 ||
    !registeredSolana(w) ||
    jupiterAccount(w)?.address !== t.jupiter
  )
    throw Error('지갑 계정 또는 체인이 변경됐습니다. 다시 조회하세요.')
}
export type Plan =
  | { kind: 'approve' | 'eth-send'; balance?:bigint; allowance?:bigint; request: { to: string; data: string; value: bigint }; networkFee: bigint }
  | { kind: 'sol-send'; bytes: Uint8Array; networkFee: bigint }
export async function signReviewed(t: Transfer, plan: Plan, p: WalletProvider, w: Jupiter) {
  if (plan.kind === 'sol-send' && t.direction === 'sol-eth') {
    const account = jupiterAccount(w)
    const feature = w.features['solana:signAndSendTransaction']
    if (!registeredSolana(w) || !account || account.address !== t.jupiter || !feature.supportedTransactionVersions.includes(0))
      throw Error('Solana 지갑 계정 또는 v0 서명 지원 확인 불가')
    const [result] = await feature.signAndSendTransaction({
      account,
      chain: solMainnet,
      transaction: plan.bytes,
    })
    if (result?.signature?.length !== 64) throw Error('Solana 전송 결과 확인 필요')
    return bs58.encode(result.signature)
  }
  if (plan.kind === 'sol-send' || t.direction !== 'eth-sol') throw Error('출발 지갑과 전송 방향 불일치')
  const hash = await p.request({
    method: 'eth_sendTransaction',
    params: [
      {
        from: t.rabby,
        to: plan.request.to,
        data: plan.request.data,
        value: toHex(plan.request.value),
        chainId: '0x1',
      },
    ],
  })
  if (typeof hash !== 'string' || !/^0x[\da-f]{64}$/i.test(hash)) throw Error('EVM 전송 결과 확인 필요')
  return hash
}
