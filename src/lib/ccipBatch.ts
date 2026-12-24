import { toHex, type Hex, type Address } from 'viem'
import type { WalletProvider } from './wallet'
export type BatchCall = { to: Address; data: Hex; value: bigint }
export type BatchPlan = {
  kind: 'batch'
  calls: [BatchCall, BatchCall]
  networkFee: bigint
  balance?: bigint
  allowance?: bigint
}
export async function atomicAvailable(wallet: WalletProvider | undefined, address: string, chain: number) {
  if (!wallet) return false
  const chainId = toHex(chain)
  let timer: number | undefined
  try {
    const caps = (await Promise.race([
      wallet.request({ method: 'wallet_getCapabilities', params: [address, [chainId]] }),
      new Promise<undefined>((resolve) => {
        timer = window.setTimeout(resolve, 3500)
      }),
    ])) as Record<string, { atomic?: { status: string } }> | undefined
    return caps?.[chainId]?.atomic?.status === 'supported'
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}
export const newBatchId = () => toHex(crypto.getRandomValues(new Uint8Array(32)))
export async function sendBatch(
  wallet: WalletProvider,
  address: string,
  chain: number,
  plan: BatchPlan,
  id: string,
) {
  const result = (await wallet.request({
    method: 'wallet_sendCalls',
    params: [
      {
        version: '2.0.0',
        atomicRequired: true,
        id,
        from: address,
        chainId: toHex(chain),
        calls: plan.calls.map((c) => ({ ...c, value: toHex(c.value) })),
      },
    ],
  })) as { id?: string } | null
  if (result?.id !== id) throw Error('지갑의 묶음 요청 ID를 확인해야 합니다.')
}
export async function batchReceipt(wallet: WalletProvider, id: string, chain: number) {
  const result = (await wallet.request({ method: 'wallet_getCallsStatus', params: [id] })) as {
    id?: string
    chainId?: string
    atomic?: boolean
    status?: number
    receipts?: { transactionHash?: string; status?: string }[]
  }
  if (result?.id !== id || Number(result.chainId) !== chain) return
  if (result.status === 400 || result.status === 500) return { failed: true }
  if (
    result.status !== 200 ||
    result.atomic !== true ||
    !result.receipts?.length ||
    result.receipts.some((r) => r.status !== '0x1')
  )
    return
  const tx = result.receipts.at(-1)?.transactionHash
  if (tx && /^0x[\da-f]{64}$/i.test(tx)) return { tx }
}
