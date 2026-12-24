import { useState } from 'react'
import { network } from '../lib/liCatalog'
import type { PendingItem } from '../lib/ccipPending'
import { releasePending } from '../lib/bridgeHistorySync'
import { canRelease } from '../lib/ccipPending'
import rpcData from '../lib/ccipRpc.json'

type Props = {
  record: PendingItem
  disabled: boolean
  connected: boolean
}

function activityUrl(r: PendingItem) {
  if (r.direction === 'lifi') return network(r.fromChain).explorer + '/address/' + encodeURIComponent(r.sender)
  const n = r.route?.source
  if (n?.family === 'solana' || r.direction === 'sol-eth')
    return 'https://explorer.solana.com/address/' + encodeURIComponent(r.sender)
  if (n?.family === 'aptos')
    return 'https://explorer.aptoslabs.com/account/' + encodeURIComponent(r.sender) + '?network=mainnet'
  const hosts: Record<string, { explorer?: string }> = rpcData
  const explorer = hosts[String(n?.chainId ?? 1)]?.explorer
  if (explorer && /^0x[a-fA-F0-9]{40}$/.test(r.sender))
    return explorer.replace(/\/$/, '') + '/address/' + r.sender
}

export function PendingRequest({ record, disabled, connected }: Props) {
  const [open, setOpen] = useState(false)
  const [checked, setChecked] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  if (!canRelease(record)) return null
  if (!connected) return <small>대기를 해제하려면 출발 지갑을 연결하세요.</small>
  const activity = activityUrl(record)
  async function release() {
    if (disabled || saving || !checked) return
    setSaving(true)
    setError('')
    try {
      await releasePending(record)
      setOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : '해제하지 못했습니다. 기록을 새로고침하세요.')
    } finally {
      setChecked(false)
      setSaving(false)
    }
  }
  return (
    <div className="ccip-pending">
      <button type="button" aria-expanded={open} disabled={saving || (!open && disabled)}
        onClick={() => { setOpen(!open); setChecked(false); setError('') }}>
        {open ? '닫기' : '대기 해제'}
      </button>
      {open && (
        <div className="ccip-release">
          <strong>{record.kind === 'approve' ? '사용 승인' : '브릿지 전송'} 대기를 해제할까요?</strong>
          <p>브릿지의 대기 상태만 해제합니다. 이미 보낸 거래나 토큰 사용 승인은 취소되지 않습니다.</p>
          <p>모든 기기에서 남은 서명 요청을 거절하고 지갑 내역을 확인하세요. 제출 여부가 불확실하면 중복 전송을 막기 위해 대기를 유지하세요.</p>
          {activity && <a href={activity} target="_blank" rel="noreferrer">출발 지갑 거래 내역 확인</a>}
          {record.direction === 'lifi' && <p>해시가 있으면 LI.FI 또는 공식 브릿지에서 기존 거래를 확인하세요.</p>}
          {record.callDigest && <p>거래 해시가 있다면 CCIP의 ‘기존 거래 확인’을 이용하세요.</p>}
          <label>
            <input type="checkbox" disabled={disabled || saving} checked={checked}
              onChange={e => setChecked(e.target.checked)} />
            <span>남은 서명 요청이 없고 이 거래가 제출되지 않았음을 확인했습니다.</span>
          </label>
          <div>
            <button type="button" disabled={saving} onClick={() => { setChecked(false); setOpen(false) }}>대기 유지</button>
            <button type="button" disabled={!checked || disabled || saving} onClick={() => void release()}>
              {saving ? '확인 중…' : '미제출 확인 후 해제'}
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </div>
  )
}
