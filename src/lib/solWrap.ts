import {
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
} from '@solana/web3.js'
import {
  ACCOUNT_SIZE,
  NATIVE_MINT,
  createAssociatedTokenAccountIdempotentInstruction,
  createSyncNativeInstruction,
  createCloseAccountInstruction,
  getAssociatedTokenAddressSync,
  unpackAccount,
} from '@solana/spl-token'
import bs58 from 'bs58'
import { solRead } from './zetaSolana'
import { solMainnet, registeredSolana, jupiterAccount, type Jupiter } from './zetaWallets'
import { checkPlan, solPair, type Direction, type WrapPlan } from './wrapCatalog'
async function read(c: Connection, account: string) {
  if (
    (await c.getGenesisHash()) !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' ||
    NATIVE_MINT.toBase58() !== solPair.address
  )
    throw Error('Solana 메인넷을 확인하지 못했습니다.')
  const owner = new PublicKey(account)
  const ata = getAssociatedTokenAddressSync(NATIVE_MINT, owner)
  const [balance, info] = await Promise.all([c.getBalance(owner), c.getAccountInfo(ata)])
  const w = info ? unpackAccount(ata, info) : undefined
  if (
    w &&
    (!w.owner.equals(owner) ||
      !w.mint.equals(NATIVE_MINT) ||
      !w.isNative ||
      w.isFrozen ||
      w.delegate ||
      (w.closeAuthority && !w.closeAuthority.equals(owner)) ||
      BigInt(info!.lamports) !== w.amount + w.rentExemptReserve!)
  )
    throw Error('WSOL 계정의 권한과 잔액을 확인하세요.')
  return { token: BigInt(balance), gas: BigInt(balance), wrapped: w?.amount ?? 0n, exists: !!w, owner, ata }
}
export const solBalance = (account: string) => solRead((c) => read(c, account))
export function solInstructions(
  owner: PublicKey,
  ata: PublicKey,
  direction: Direction,
  amount: bigint,
  balance: bigint,
) {
  if (amount <= 0n || !getAssociatedTokenAddressSync(NATIVE_MINT, owner).equals(ata))
    throw Error('WSOL 주소와 수량을 확인하세요.')
  if (direction === 'unwrap') {
    if (amount !== balance) throw Error('WSOL은 연결된 지갑의 기본 WSOL 계정 전액만 언랩할 수 있습니다.')
    return [createCloseAccountInstruction(ata, owner, owner)]
  }
  return [
    createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, NATIVE_MINT),
    SystemProgram.transfer({ fromPubkey: owner, toPubkey: ata, lamports: amount }),
    createSyncNativeInstruction(ata),
  ]
}
async function prepare(account: string, direction: Direction, amount: bigint) {
  const result = await solRead(async (c) => {
    const b = await read(c, account)
    if (amount <= 0n || amount > (direction === 'wrap' ? b.token : b.wrapped))
      return { error: '입력한 수량과 ' + (direction === 'wrap' ? 'SOL' : 'WSOL') + ' 잔액을 확인하세요.' }
    if (direction === 'unwrap' && amount !== b.wrapped)
      return { error: 'WSOL은 연결된 계정 전액만 언랩할 수 있습니다.' }
    const rent = b.exists ? 0n : BigInt(await c.getMinimumBalanceForRentExemption(ACCOUNT_SIZE))
    if (b.gas <= rent + (direction === 'wrap' ? amount : 0n))
      return { error: 'SOL 잔액이 부족합니다. 수수료와 계정 예치금도 확인하세요.' }
    const instructions = solInstructions(b.owner, b.ata, direction, amount, b.wrapped)
    const { blockhash } = await c.getLatestBlockhash()
    const msg = new TransactionMessage({
      payerKey: b.owner,
      recentBlockhash: blockhash,
      instructions,
    }).compileToV0Message()
    const tx = new VersionedTransaction(msg)
    const fee = BigInt((await c.getFeeForMessage(msg)).value ?? 0)
    if (!fee) return { error: '네트워크 수수료를 확인하지 못했습니다.' }
    if (b.gas < fee + rent + (direction === 'wrap' ? amount : 0n))
      return { error: 'SOL 잔액이 부족합니다. 수수료와 계정 예치금도 확인하세요.' }
    const simulation = await c.simulateTransaction(tx, { sigVerify: false, commitment: 'confirmed' })
    if (simulation.value.err) return { error: 'SOL 변환 시뮬레이션에 실패했습니다.' }
    const plan: WrapPlan = {
      action: direction,
      expected: amount,
      amount,
      fee,
      rent,
      checked: Date.now(),
      pair: solPair.id,
      account,
    }
    return { plan, bytes: tx.serialize() }
  }).catch(() => {
    throw Error('Solana 네트워크 응답을 확인하지 못했습니다. 잠시 후 다시 조회하세요.')
  })
  if (!result.plan) throw Error(result.error)
  return result
}
export const quoteSol = async (account: string, direction: Direction, amount: bigint) =>
  (await prepare(account, direction, amount)).plan
export async function submitSol(review: WrapPlan, w: Jupiter, signal: AbortSignal, beforeSend: () => void) {
  if (review.action === 'approve') throw Error('잘못된 SOL 작업입니다.')
  const { plan, bytes } = await prepare(review.account, review.action, review.amount)
  checkPlan(review, plan)
  const account = jupiterAccount(w)
  const feature = w.features['solana:signAndSendTransaction']
  if (
    !account ||
    account.address !== review.account ||
    !registeredSolana(w) ||
    !feature.supportedTransactionVersions.includes(0)
  )
    throw Error('Solana 지갑 계정 또는 서명 지원을 확인하세요.')
  signal.throwIfAborted()
  beforeSend()
  const [res] = await feature.signAndSendTransaction({ account, chain: solMainnet, transaction: bytes })
  if (res?.signature?.length !== 64) throw Error('Solana 지갑에서 제출 결과를 확인하세요.')
  return bs58.encode(res.signature)
}
export const solStatus = (hash: string) =>
  solRead(async (c) => {
    const {
      value: [r],
    } = await c.getSignatureStatuses([hash], { searchTransactionHistory: true })
    if (!r || !['confirmed', 'finalized'].includes(r.confirmationStatus || '')) return 'pending' as const
    return r.err ? ('failed' as const) : ('confirmed' as const)
  })
