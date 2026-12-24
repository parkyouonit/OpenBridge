import { useBridgeWallet } from './BridgeWallet'
import { myRecords } from '../lib/browserRecords'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { subscribeHistory, readSharedHistory } from '../lib/bridgeHistorySync'
import { recentRoutes, routeId, type Shortcut, type ShortcutProps } from '../lib/recentRoutes'
import { Badge, recentIdentity, useUnverified } from './AssetStatus'
import { Mark } from './Mark'

type Props = ShortcutProps & {
  current: Shortcut['protocol'] | 'finder'
  disabled: boolean
  waiting?: boolean
  apply?: (r: Shortcut) => string | undefined
}
export function RecentRoutes({ current, request, openRoute, disabled, waiting, apply }: Props) {
  const { rows: saved } = useSyncExternalStore(subscribeHistory, readSharedHistory, readSharedHistory)
  const {evm,jupiter}=useBridgeWallet()
  const rows = myRecords(saved, [evm?.address, jupiter])
  const [expanded, setExpanded] = useState(false)
  const [notice, setNotice] = useState('')
  const handled = useRef<Shortcut | undefined>(undefined)
  const showUnknown=useUnverified()
  const routes = recentRoutes(rows).filter(r=>showUnknown||recentIdentity(r).kind!=='unknown')
  const visible = expanded ? routes : routes.slice(0,3)
  useEffect(() => {
    if (!apply || !request || request.protocol !== current || handled.current === request || waiting) return
    handled.current = request
    const problem = disabled ? '현재 진행 중인 지갑 요청을 먼저 확인하세요.' : apply(request)
    openRoute()
    setExpanded(false)
    setNotice(problem || request.symbol+' · '+request.fromName+' → '+request.toName+' 선택됨. 새 수량을 입력하세요.')
  }, [request, current, disabled, waiting, openRoute, apply])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(()=>setNotice(''), 7500)
    return () => clearTimeout(timer)
  },[notice])
  function button(r: Shortcut) {
    const method = r.protocol === 'ccip' ? 'CCIP' : r.protocol === 'wormhole' ? 'Wormhole' : r.protocol === 'lifi' ? (r.official?'공식':r.dln?'deBridge':'LI.FI') : 'LayerZero'
    return <button type="button" key={routeId(r)} className="bridge-quick-route recent-route"
      disabled={disabled || !!request} onClick={() => openRoute(r)}
      aria-label={method+' '+r.symbol+' '+r.fromName+' → '+r.toName+' 경로 선택'}
      title={[method,r.symbol,r.fromName+' → '+r.toName,r.token].filter(Boolean).join(' · ')}>
      <b>{recentIdentity(r).kind!=='unknown'&&<Mark token={r.symbol} chain={r.fromName} />}{r.symbol}</b>
      <span>{r.fromName} → {r.toName}<br/><Badge info={recentIdentity(r)}/></span>
      <small>{method}<i aria-hidden="true">↗</i></small>
    </button>
  }
  if (!routes.length && !notice && !request) return null
  return <section className="recent-routes" aria-label="브릿지 바로가기">
    {routes.length > 0 && <header><strong>최근 이용 경로</strong>
      {routes.length > 3 && <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>
        {expanded ? '접기' : '전체 '+routes.length+'개 보기'}</button>}
    </header>}
    {visible.map(r=>button(r))}
    {request && waiting ? <p role="status">경로 목록 확인 중… <button type="button" onClick={()=>openRoute()}>취소</button></p> :
      notice && <p role="status">{notice}</p>}
  </section>
}
