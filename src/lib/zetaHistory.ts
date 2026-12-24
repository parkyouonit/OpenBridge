import { historyPrefix as prefix } from './ccipPending'
import type { Network } from './ccipNetworks'
import type { Intent } from './ccipTransfer'
import { rpc, evmNetwork } from './ccipEvm'
import { aptosReceipt } from './ccipAptos'
import { ZETA, type Direction, type Transfer } from './zetaRoute'
import { eth } from './zetaEthereum'
import { solEvent, solRead } from './zetaSolana'
import onRampAbi from '@chainlink/ccip-sdk/dist/evm/abi/OnRamp_2_0.js'
import { parseEventLogs, type Hex } from 'viem'
import { historyChanged } from './bridgeHistorySync'
export type RecordItem = {
  id: string
  time: number
  direction: Direction | 'network'
  route?: { source: Network; dest: Network; onRamp: string }
  amount: string
  symbol?: string
  token?: string
  receiveToken?: string
  sender: string
  recipient: string
  kind: 'approve' | 'eth-send' | 'sol-send' | 'aptos-send'
  batchId?: string
  callDigest?: string
  tx?: string
  messageId?: string
  source: 'signing' | 'unknown' | 'submitted' | 'success' | 'failed' | 'dismissed'
  arrival: 'waiting' | 'success' | 'failed'
}
export function save(r: RecordItem) {
  const saved: RecordItem | null = JSON.parse(localStorage.getItem(prefix + r.id) || 'null')
  if (saved?.source === 'dismissed' && !r.tx && !r.batchId && !r.messageId && r.source !== 'submitted') return
  localStorage.setItem(prefix + r.id, JSON.stringify(r))
  historyChanged()
}
export function history(): RecordItem[] {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(prefix))
    .flatMap((k) => {
      try {
        const r = JSON.parse(localStorage.getItem(k)!)
        return r && prefix + r.id === k && typeof r.time === 'number' ? [r as RecordItem] : []
      } catch {
        return []
      }
    })
    .sort((a, b) => b.time - a.time)
}
export function draft(t: Transfer, kind: RecordItem['kind']): RecordItem {
  return {
    id: crypto.randomUUID(),
    time: Date.now(),
    direction: t.direction,
    amount: t.input,
    symbol: t.asset.symbol,
    token: t.asset.token,
    sender: t.sender,
    recipient: t.recipient,
    kind,
    source: 'signing',
    arrival: 'waiting',
  }
}
export function networkDraft(t: Intent, kind: RecordItem['kind'], onRamp: string): RecordItem {
  return {
    id: crypto.randomUUID(),
    time: Date.now(),
    direction: 'network',
    kind,
    route: { source: t.path.source, dest: t.path.dest, onRamp },
    amount: t.input,
    symbol: t.path.symbol,
    token: t.path.sendToken.tokenAddress,
    receiveToken: t.path.receiveToken.tokenAddress,
    sender: t.sender,
    recipient: t.recipient,
    source: 'signing',
    arrival: 'waiting',
  }
}
export function sourceLink(r: RecordItem) {
  const n = r.route?.source
  if (n?.family === 'aptos') return 'https://explorer.aptoslabs.com/txn/' + r.tx + '?network=mainnet'
  if (n?.family === 'evm') {
    const host = evmNetwork(n)?.explorer
    return host ? host.replace(/\/$/, '') + '/tx/' + r.tx : undefined
  }
  if (n?.family === 'solana' || r.direction === 'sol-eth') return 'https://explorer.solana.com/tx/' + r.tx
  return 'https://etherscan.io/tx/' + r.tx
}
export function active(r: RecordItem) {
  return (
    ['signing', 'submitted', 'unknown'].includes(r.source) ||
    (r.source === 'success' && r.kind !== 'approve' && r.arrival === 'waiting')
  )
}
export async function track(r: RecordItem): Promise<RecordItem> {
  if (!r.tx || !active(r)) return r
  let next = { ...r }
  try {
    if (r.source !== 'success') {
      if (r.route?.source.family === 'aptos') {
        const receipt = await aptosReceipt(r.tx)
        if (receipt.type !== 'user_transaction' || receipt.hash !== r.tx) return r
        next.source = receipt.success === true ? 'success' : 'failed'
      } else if (r.route?.source.family === 'evm' || r.direction === 'eth-sol') {
        const client = r.route ? rpc(r.route.source) : eth
        const receipt = await client.getTransactionReceipt({ hash: r.tx as Hex })
        next.source = receipt.status === 'success' ? 'success' : 'failed'
        if (next.source === 'success' && r.kind === 'eth-send') {
          const event = parseEventLogs({
            abi: onRampAbi,
            eventName: 'CCIPMessageSent',
            logs: receipt.logs,
          }).find(
            (e) =>
              e.address.toLowerCase() ===
                (r.route?.onRamp || '0xc3423f3fb30857d9c14717b119884b1b63d250b7').toLowerCase() &&
              e.args.sender.toLowerCase() === r.sender.toLowerCase() &&
              e.args.destChainSelector === BigInt(r.route?.dest.selector || ZETA.solSelector),
          )
          if (event) next.messageId = event.args.messageId
        }
      } else {
        const {
          value: [receipt],
        } = await solRead((c) => c.getSignatureStatuses([r.tx!], { searchTransactionHistory: true }))
        if (!receipt || !['confirmed', 'finalized'].includes(receipt.confirmationStatus || '')) return r
        next.source = receipt.err ? 'failed' : 'success'
        if (next.source === 'success') {
          try {
            const tx = await solRead((c) =>
              c.getParsedTransaction(r.tx!, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }),
            )
            const event = solEvent(tx?.meta?.logMessages || [], tx?.meta?.innerInstructions || [])
            if (event) next.messageId = event.id
          } catch {
            /* Explorer can also identify the message by its submitted signature. */
          }
        }
      }
    }
  } catch {
    // Pruned RPCs can lose old receipts. An exact indexed CCIP send also proves source inclusion.
    if (r.kind === 'approve') return next
  }
  if (next.source === 'failed' || r.kind === 'approve') return next
  const [source, dest] = r.route
    ? [r.route.source.selector, r.route.dest.selector]
    : r.direction === 'eth-sol'
      ? [ZETA.ethSelector, ZETA.solSelector]
      : [ZETA.solSelector, ZETA.ethSelector]
  const url = new URL('https://api.ccip.chain.link/v2/messages')
  url.search = new URLSearchParams({
    sourceTransactionHash: r.tx,
    sourceChainSelector: String(source),
    destChainSelector: String(dest),
    limit: '2',
  }).toString()
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(9000), cache: 'no-store' })
    if (!response.ok) return next
    const { data } = await response.json()
    if (!Array.isArray(data) || data.length !== 1) return next
    const m = data[0]
    if (
      m.sendTransactionHash !== r.tx ||
      String(m.sourceNetworkInfo?.chainSelector) !== String(source) ||
      String(m.destNetworkInfo?.chainSelector) !== String(dest) ||
      !/^0x[\da-f]{64}$/i.test(m.messageId) ||
      (next.messageId && next.messageId !== m.messageId)
    )
      return next
    if (
      next.source !== 'success' &&
      (typeof m.sender !== 'string' ||
        (r.route?.source.family === 'solana' || r.direction === 'sol-eth'
          ? m.sender !== r.sender
          : m.sender.toLowerCase() !== r.sender.toLowerCase()))
    )
      return next
    next.source = 'success'
    next.messageId = m.messageId
    if (m.status === 'SUCCESS' && m.receiptTransactionHash) next.arrival = 'success'
    if (m.status === 'FAILED' || m.status === 'FAILURE') next.arrival = 'failed'
  } catch {
    /* Retain confirmed source status while the public index catches up. */
  }
  return next
}
