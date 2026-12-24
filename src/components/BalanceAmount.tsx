import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatUnits } from 'viem'
import { basisPoints, nativeMaximum, portion, type FeeEstimate, type WalletFunds } from '../lib/amountBalance'
import './BalanceAmount.css'

type Props = {
  scope: string
  owner?: string
  assetKey?: string
  symbol?: string
  amount: string
  onChange: (amount: string) => void
  disabled?: boolean
  read?: () => Promise<WalletFunds>
  fixed?: WalletFunds
  refresh?: () => void
  estimate?: FeeEstimate
  note?: string
  allOnly?: boolean
}

// Replacing this subtree also discards pending reads and maximum calculations
// when an account, chain, token, route or pending-transfer status changes.
export function BalanceAmount(props: Props) {
  const applied = useRef<{ wallet: string; asset: string; amount: string } | undefined>(undefined)
  const asset = props.assetKey || props.symbol
  useLayoutEffect(() => {
    const last = applied.current
    if (!last) return
    if (props.amount !== last.amount) {
      applied.current = undefined
    } else if (!props.disabled && props.owner && asset &&
      (props.owner !== last.wallet || asset !== last.asset)) {
      // Preserve drafts on brief mobile disconnects, but never reuse a percentage
      // calculated for a different sender or token.
      applied.current = undefined
      props.onChange('')
    }
  }, [props.owner, asset, props.amount, props.disabled])
  return <AmountPanel key={JSON.stringify([props.owner, props.scope])} {...props} onChange={value => {
    if (props.owner && asset) applied.current = { wallet: props.owner, asset, amount: value }
    props.onChange(value)
  }}/>
}

function AmountPanel({ owner, symbol, amount, onChange, disabled, read, fixed, refresh, estimate, note, allOnly }: Props) {
  const [loaded, setLoaded] = useState<WalletFunds>()
  const [loading, setLoading] = useState(!!read)
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [custom, setCustom] = useState(false)
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const [calculating, setCalculating] = useState(false)
  const [picked, setPicked] = useState<{ points: bigint; value: string; reserved?: bigint }>()
  const reader = useRef(read)
  const version = useRef(0)
  const funds = read ? loaded : fixed
  useLayoutEffect(() => { reader.current = read })
  useLayoutEffect(() => {
    setCalculating(false)
    setPicked(old => old?.value === amount ? old : undefined)
    setError('')
    return () => { version.current++ }
  }, [amount, disabled, funds?.raw, funds?.cap, funds?.precision, reload])
  useEffect(() => {
    if (!owner || !reader.current) return
    let live = true
    setLoading(true)
    setLoaded(undefined)
    setFailed(false)
    setPicked(undefined)
    const timer = window.setTimeout(async () => {
      try {
        const result = await reader.current!()
        if (live) setLoaded(result)
      } catch {
        if (live) setFailed(true)
      } finally {
        if (live) setLoading(false)
      }
    }, 180)
    const wake = () => {
      if (!document.hidden) setReload(n => n + 1)
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('pageshow', wake)
    return () => {
      live = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('pageshow', wake)
    }
  }, [owner, reload, !!read])

  if (!owner || !symbol || (!read && !refresh)) {
    return <div className="balance-hint">{!owner ? '출발 지갑을 연결하면 잔고로 수량을 입력할 수 있습니다.' :
      !symbol ? '토큰을 선택하면 출발 지갑 잔고를 조회합니다.' : '출발 토큰을 확인하면 잔고를 표시합니다.'}</div>
  }
  const blocked = disabled || calculating || loading || !funds?.raw || funds.cap === 0n
  const limit = funds && funds.cap !== undefined && funds.cap < funds.raw ? funds.cap : undefined
  const text = funds ? formatUnits(funds.raw, funds.decimals) + ' ' + symbol :
    failed ? '조회 실패 · 다시 시도하세요' : loading ? '조회 중…' : '—'
  const apply = async (percent: string) => {
    if (blocked || !funds) return
    const request = ++version.current
    setError('')
    try {
      const points = basisPoints(percent)
      let max: bigint | undefined
      if (estimate && points === 10000n) {
        setCalculating(true)
        max = await nativeMaximum(funds.raw, async raw => {
          if (request !== version.current) throw Error()
          return estimate(raw)
        })
      }
      if (request !== version.current) return
      const value = portion(funds, points, max)
      setPicked({ points, value, reserved: max !== undefined ? funds.raw - max : undefined })
      setCustom(false)
      onChange(value)
    } catch (cause) {
      if (request === version.current) setError(cause instanceof Error && /^[가-힣0-9][^\n]{1,90}$/.test(cause.message)
        ? cause.message : '최대 수량을 계산할 수 없습니다. 잔고와 경로를 확인하거나 수량을 직접 입력하세요.')
    } finally {
      if (request === version.current) setCalculating(false)
    }
  }
  return <div className="balance-tools">
    <div className="balance-line">
      <span>지갑 잔고</span>
      <strong aria-live="polite">{text}</strong>
      <button type="button" className="balance-retry" aria-label="출발 지갑 잔고 새로고침" title="잔고 새로고침"
        disabled={disabled || calculating || loading} onClick={() => {
          setReload(n => n + 1)
          refresh?.()
        }}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 5v6h-6M4 19v-6h6M20 11a8 8 0 0 0-14-4M4 13a8 8 0 0 0 14 4"/></svg>
      </button>
    </div>
    {!allOnly && <div className="balance-options" role="group" aria-label="잔고 비율">
      {[25, 50, 75, 100].map(n => <button type="button" key={n}
        disabled={blocked} aria-pressed={picked?.value === amount && picked.points === BigInt(n * 100)}
        onClick={() => void apply(String(n))}>{n === 100 && (estimate || limit !== undefined) ? '최대' : n + '%'}</button>)}
      <button type="button" disabled={blocked} aria-expanded={custom} aria-label="비율 직접 입력"
        onClick={() => { setError(''); setCustom(!custom) }}>직접</button>
    </div>}
    {custom && !allOnly && <div className="balance-custom">
      <input aria-label="직접 입력할 잔고 비율" autoFocus inputMode="decimal" autoComplete="off" maxLength={6}
        disabled={blocked} value={input} placeholder="12.5" onChange={e => { setInput(e.target.value); setError('') }}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); void apply(input) }
          if (e.key === 'Escape') { e.preventDefault(); setCustom(false); setError('') }
        }}/>
      <span>%</span>
      <button type="button" disabled={blocked || !input} onClick={() => void apply(input)}>적용</button>
    </div>}
    {picked && !custom && ![2500n, 5000n, 7500n, 10000n].includes(picked.points) &&
      <small>직접 선택한 비율 {formatUnits(picked.points, 2)}%</small>}
    {limit !== undefined && funds && <small>준비금 기준 최대 {formatUnits(limit, funds.decimals)} {symbol}</small>}
    {funds?.precision !== undefined && funds.precision < funds.decimals && <small>비율 입력 시 소수 {funds.precision}자리 아래는 버립니다.</small>}
    {estimate && funds && <small role="status">{calculating ? '서명 없이 수수료 계산 중…' :
      picked?.reserved ? '예상 비용과 여유분으로 남긴 수량은 ' + formatUnits(picked.reserved, funds.decimals) + ' ' + symbol + '입니다.' :
        note || '최대 선택 시 예상 비용과 가스비 여유분을 남깁니다.'}</small>}
    {error && <small role="alert">{error}</small>}
  </div>
}
