import { liPrefix, type LiRecord } from './liCatalog'
import type { RecordItem } from './zetaHistory'

export const signingLock = 'bridge:zeta-ccip:sign'
export const historyPrefix = 'bridge:zeta-ccip:v1:'

export type PendingItem = RecordItem | LiRecord
export const recordPrefix = (r: PendingItem) => r.direction === 'lifi' ? liPrefix : historyPrefix
export function canRelease(r: PendingItem) {
  return !!r.id && !!r.sender && (r.source === 'signing' || r.source === 'unknown') &&
    r.arrival === 'waiting' && !r.tx && !r.batchId && !r.messageId
}

export function currentPending(expected: PendingItem) {
  const r: PendingItem | null = JSON.parse(localStorage.getItem(recordPrefix(expected) + expected.id) || 'null')
  if (!r || !canRelease(expected) || !canRelease(r) || r.id !== expected.id ||
      r.direction !== expected.direction ||
      (r.direction === 'lifi' && (expected.direction !== 'lifi' || r.digest !== expected.digest || r.fromChain !== expected.fromChain || r.toChain !== expected.toChain)) ||
      r.time !== expected.time || r.sender !== expected.sender || r.recipient !== expected.recipient ||
      r.kind !== expected.kind || r.amount !== expected.amount || r.token !== expected.token ||
      r.route?.source.selector !== expected.route?.source.selector ||
      r.route?.dest.selector !== expected.route?.dest.selector)
    throw Error('거래 상태가 바뀌었습니다. 기록을 새로고침하세요.')
  return r
}

export async function withSigningLock(fn: () => Promise<void>) {
  if (!navigator.locks) throw Error('이 브라우저에서 지갑 요청 상태를 확인할 수 없습니다.')
  await navigator.locks.request(signingLock, { ifAvailable: true }, async lock => {
    if (!lock) throw Error('다른 탭에서 서명 중입니다. 먼저 지갑 요청을 확인하세요.')
    await fn()
  })
}
