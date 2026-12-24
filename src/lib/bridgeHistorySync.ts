import { liPrefix, type LiRecord } from './liCatalog'
import { recordPrefix, type PendingItem } from './ccipPending'
import { currentPending, historyPrefix as ccipPrefix, withSigningLock } from './ccipPending'
import type { RecordItem } from './zetaHistory'
import type { WrapReceipt } from './wrapCatalog'
export interface LayerRecord {
  hash: string
  fromChainKey: string
  fromChainName: string
  toChainKey: string
  toChainName: string
  tokenSymbol: string
  tokenAddress?: string
  oftAddress?: string
  mode?: 'direct' | 'route' | 'tracked'
  amount: string
  sender: string
  recipient: string
  submittedAt: number
  status: string
  statusUpdatedAt?: string
  destinationHash?: string
}
type OnRecord = {
  hash: string
  action: string
  account: string
  amount: string
  status: string
  time?: number
  messageId?: string
}
export type HistoryRow =
  | { protocol: 'ccip'; record: RecordItem }
  | { protocol: 'lifi'; record: LiRecord }
  | { protocol: 'layerzero'; record: LayerRecord }
  | { protocol: 'orochi'; record: OnRecord }
  | { protocol: 'wrap'; record: WrapReceipt }
const wrapPrefix = 'bridge:wrap:receipt:'
export function archiveWrap(record: WrapReceipt) {
  localStorage.setItem(wrapPrefix + record.hash, JSON.stringify(record))
  historyChanged()
}
export const layerKey = 'openbridge-layerzero:v1'
const onPrefix = 'bridge:orochi:receipt:'
const listeners = new Set<() => void>()
let snapshot: { rows: HistoryRow[]; status: string } = { rows: [], status: '기록 불러오는 중' }
let timer: ReturnType<typeof setTimeout> | undefined
export const readSharedHistory = () => snapshot
export function subscribeHistory(f: () => void) {
  listeners.add(f)
  return () => {
    listeners.delete(f)
  }
}
function publish(rows: HistoryRow[], status: string) {
  snapshot = { rows, status }
  listeners.forEach((f) => f())
}
function localRows(): HistoryRow[] {
  const rows: HistoryRow[] = []
  let keys: string[]
  try {
    keys = Object.keys(localStorage)
  } catch {
    return rows
  }
  for (const k of keys) {
    try {
      if (k.startsWith(liPrefix)) rows.push({ protocol: 'lifi', record: JSON.parse(localStorage.getItem(k)!) })
      if (k.startsWith(ccipPrefix)) rows.push({ protocol: 'ccip', record: JSON.parse(localStorage.getItem(k)!) })
      if (k.startsWith(onPrefix)) rows.push({ protocol: 'orochi', record: JSON.parse(localStorage.getItem(k)!) })
      if (k.startsWith(wrapPrefix)) rows.push({ protocol: 'wrap', record: JSON.parse(localStorage.getItem(k)!) })
    } catch {
      /* Ignore individual damaged records. */
    }
  }
  try {
    const last = JSON.parse(localStorage.getItem('bridge:orochi:last-transaction:v1') || 'null')
    if (last?.hash && !rows.some((r) => r.protocol === 'orochi' && r.record.hash === last.hash))
      rows.push({ protocol: 'orochi', record: last })
    for (const r of JSON.parse(localStorage.getItem(layerKey) || '[]'))
      rows.push({ protocol: 'layerzero', record: r })
  } catch {
    /* Unavailable legacy cache. */
  }
  return rows.filter((r) => r.record && (r.protocol === 'ccip' || r.protocol === 'lifi' ? r.record.id : r.record.hash))
}
export const recordTime = (row: HistoryRow) =>
  row.protocol === 'layerzero' ? row.record.submittedAt : row.record.time || 0

// Called while the origin's Web Lock is held. Fail closed before asking a wallet to sign.
export async function reserveRequest(r: RecordItem) {
  if (r.source !== 'signing' || r.tx || !r.route || !r.sender || !r.token) throw Error('서명 요청 확인 불가')
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith(ccipPrefix)) continue
    const prev: RecordItem = JSON.parse(localStorage.getItem(k)!)
    if (prev.id === r.id || (['signing','unknown','submitted'].includes(prev.source) &&
        prev.sender === r.sender && prev.route?.source.selector === r.route.source.selector && prev.token === r.token))
      throw Error('이 브라우저에서 진행 중인 거래를 먼저 확인하세요.')
  }
  const value = JSON.stringify(r)
  localStorage.setItem(ccipPrefix + r.id, value)
  if (localStorage.getItem(ccipPrefix + r.id) !== value) throw Error('거래 기록을 저장할 수 없습니다.')
  historyChanged()
}
export async function syncHistory() {
  publish(localRows().sort((a,b)=>recordTime(b)-recordTime(a)), '이 브라우저에 저장된 출발 지갑별 기록')
}
export function historyChanged() {
  clearTimeout(timer)
  timer = setTimeout(() => void syncHistory(), 100)
}
export function startHistory() {
  void syncHistory()
  const update = (event: StorageEvent) => {
    if (event.key === layerKey) window.dispatchEvent(new Event('bridge-layer-history'))
    historyChanged()
  }
  window.addEventListener('storage', update)
  window.addEventListener('pageshow', historyChanged)
  return () => {
    clearTimeout(timer)
    window.removeEventListener('storage', update)
    window.removeEventListener('pageshow', historyChanged)
  }
}
export function archiveOn(record: OnRecord) {
  const k = onPrefix + record.hash
  const previous = JSON.parse(localStorage.getItem(k) || 'null')
  localStorage.setItem(k, JSON.stringify({ ...record, time: previous?.time || Date.now() }))
  historyChanged()
}

export async function releasePending(expected: PendingItem) {
  await withSigningLock(async () => {
    const current = currentPending(expected)
    const value = JSON.stringify({ ...current, source: 'dismissed' })
    localStorage.setItem(recordPrefix(current) + current.id, value)
    if (localStorage.getItem(recordPrefix(current) + current.id) !== value) throw Error('대기 해제 상태를 저장할 수 없습니다.')
    await syncHistory()
  })
}

export function liHistory(): LiRecord[] {
  return Object.keys(localStorage).filter(k=>k.startsWith(liPrefix)).map(k=>JSON.parse(localStorage.getItem(k)!))
}
export function saveLi(r: LiRecord) {
  const key = liPrefix+r.id
  const old: LiRecord | null = JSON.parse(localStorage.getItem(key)||'null')
  if(old && (old.arrival!=='waiting'||old.source==='failed'||(old.tx && old.tx!==r.tx) ||
     (old.source==='dismissed' && !r.tx) || (old.source==='success' && r.source!=='success')))return
  const text = JSON.stringify(r)
  localStorage.setItem(key,text)
  if(localStorage.getItem(key)!==text)throw Error('거래 기록을 저장할 수 없습니다.')
  historyChanged()
}
export async function reserveLi(r: LiRecord) {
  if (r.source!=='signing'||r.tx||!r.sender||!r.token||!r.digest)throw Error('서명 요청 확인 불가')
  if(liHistory().some(a=>a.id===r.id || (a.fromChain===r.fromChain && a.sender.toLowerCase()===r.sender.toLowerCase() &&
     a.token.toLowerCase()===r.token.toLowerCase() && ['signing','unknown','submitted'].includes(a.source))))
    throw Error('같은 체인과 토큰의 기존 브릿지 요청을 먼저 확인하세요.')
  saveLi(r)
}
