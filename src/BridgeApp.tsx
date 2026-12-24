import { lazy, Suspense, useEffect, useState } from 'react'
import { BridgeWalletProvider, useBridgeWallet, connectionTest, WalletBar } from './components/BridgeWallet'
import { BridgeFinder } from './components/BridgeFinder'
import { initialSelection, type Launch } from './lib/bridgeFinder'
import { BridgePage } from './components/BridgePage'
import { WrapPage } from './components/WrapPage'

import { startHistory } from './lib/bridgeHistorySync'
import type { Shortcut } from './lib/recentRoutes'

const ZetaBridgePage = lazy(async () => {
  const { Buffer } = await import('buffer')
  Object.assign(globalThis, { Buffer })
  return import('./components/ZetaBridgePage')
})

const WormholePage = lazy(()=>import('./components/WormholePage'))
const ChilizPage = lazy(async()=>{
  const { Buffer } = await import('buffer')
  Object.assign(globalThis,{Buffer})
  return import('./components/ChilizPage')
})
const LiBridgePage = lazy(() => import('./components/LiBridgePage'))
const labels = {
  layerzero: 'LayerZero', ccip: 'CCIP', lifi: 'LI.FI · deBridge · 체인 공식 브릿지',
  wormhole: 'Wormhole', wrap: '랩·언랩',
  chiliz:'브릿지 전송',
}
type Page = keyof typeof labels | 'finder'
type Extra = Exclude<Launch,{type:'transfer'}> | 'claim' | 'evm' | 'manual'
function currentPage(): Page {
  const hash = location.hash.slice(1)
  if (hash === 'bridge') return 'layerzero'
  if (['l1l2','official'].includes(hash)) return 'lifi'
  if (hash === 'on-ccip') return 'wrap'
  return Object.hasOwn(labels,hash) ? hash as keyof typeof labels : 'finder'
}

export function BridgeApp() {
  return (
    <BridgeWalletProvider>
      <BridgeShell />
    </BridgeWalletProvider>
  )
}
function BridgeShell() {
  const { prompt, working, signing, scope } = useBridgeWallet()
  const [page,setPage] = useState(currentPage)
  const [selection,setSelection] = useState(initialSelection)
  const [request,setRequest] = useState<Shortcut>()
  const [extra,setExtra] = useState<Extra>()
  const [guided,setGuided] = useState(false)
  useEffect(startHistory, [])
  const locked = !!prompt || !!working || signing || !!scope?.disabled

  function navigate(next: Page, route?: Shortcut, options?: Extra, guided = false) {
    if (locked) return
    setRequest(route)
    setExtra(options)
    setGuided(guided)
    if (currentPage() !== next) location.hash = next === 'finder' ? '' : next
    setPage(next)
  }
  function openRoute(route?: Shortcut) {
    if (!route) return setRequest(undefined)
    navigate(route.protocol,route)
  }
  function start(item: Launch) {
    if (item.type === 'transfer') navigate(item.route.protocol,item.route,undefined,true)
    else navigate(item.type==='chiliz' ? 'chiliz' : item.type === 'plus' ? 'wormhole' : 'wrap',undefined,item,true)
  }

  useEffect(() => {
    if (locked) return
    const handleHashChange = () => {
      const next = currentPage()
      if (next === page) return
      setRequest(undefined)
      setExtra(undefined)
      setGuided(false)
      setPage(next)
    }
    handleHashChange()
    window.addEventListener('hashchange',handleHashChange)
    return () => window.removeEventListener('hashchange',handleHashChange)
  },[locked,page])
  useEffect(()=>{window.scrollTo(0,0)},[page])

  const tools = <details className="finder-tools">
    <summary>도착 수령 · 기존 거래 확인 · 직접 입력</summary>
    <div>
      <button disabled={locked} onClick={()=>{location.hash='official'}}>체인 공식 브릿지 수령</button>
      <button disabled={locked} onClick={()=>navigate('wormhole',undefined,'evm')}>Wormhole EVM 수령</button>
      <button disabled={locked} onClick={()=>navigate('wormhole',undefined,'claim')}>Wormhole 수령·기록</button>
      <button disabled={locked} onClick={()=>navigate('ccip')}>CCIP 거래 확인</button>
      <button disabled={locked} onClick={()=>navigate('layerzero')}>LayerZero 주소·거래 조회</button>
      <button disabled={locked} onClick={()=>navigate('lifi')}>LI.FI 기존 거래 확인</button>
      <button disabled={locked} onClick={()=>navigate('wormhole',undefined,'manual')}>Wormhole 주소 직접 입력</button>
      <button disabled={locked} onClick={()=>navigate('wrap')}>랩·언랩 및 ON 거래 확인</button>
      <button disabled={locked} onClick={()=>navigate('chiliz')}>Chiliz · OFT · Stargate · CCTP 기록</button>
    </div>
  </details>
  const props = { request, openRoute, guided }
  return (
    <div className="bridge-page bridge-shell">
      <div className="bridge-starfield" aria-hidden="true" />
      <header className="shell-head">
        <h1>
          <span className="bridge-emblem" aria-hidden="true" />
          OpenBridge<span>·</span>
        </h1>
      </header>
      <main className="bridge-content">
        {page !== 'finder' && <div className="finder-return">
          <button type="button" disabled={locked} onClick={()=>navigate('finder')}>← 경로 다시 선택</button>
          <span>{labels[page]}</span>
        </div>}
        {connectionTest() && (
          <p role="note" className="test-note">
            지갑 연결 확인 모드 · 거래 서명 잠금
          </p>
        )}
        <WalletBar />
        <details className="public-notice">
          <summary>지갑 서명과 기록 보관 안내</summary>
          <p>연결한 지갑에서 직접 서명합니다. 개인키나 복구 문구는 입력하지 마세요.
            전송 전에 네트워크, 토큰 주소, 수량, 수수료와 도착 주소를 확인하세요.</p>
          <p>거래 기록은 이 브라우저에 저장됩니다. 다른 기기에는 동기화되지 않으며 연결을 해제해도
            기록과 기존 토큰 승인은 유지됩니다. 공용 기기에서는 이용을 피하세요.</p>
          <p>잔고와 전송 상태를 확인할 때 지갑 주소나 거래 해시가 해당 네트워크의 RPC 및 탐색기로 전달됩니다.
            deBridge 주문은 연결된 지갑 주소, 거래 조건과 거래 해시를 deBridge에 보냅니다. LI.FI 경로에서는 연결된 공개 지갑 주소와 거래 조건 또는 거래 해시를 LI.FI로 보냅니다. 체인 공식 브릿지에서는 해당 체인의 RPC를 사용하며 Scroll은 거래 해시로 공식 중계 내역을 조회합니다. Wormhole에서는 공개 주소와 거래 번호로 체인 RPC를 조회하고 수령 증명은 메시지 번호로 Wormholescan에서 확인합니다.
            지원하는 확장 지갑 또는 지갑 앱의 내장 브라우저에서 연결하세요.</p>
        </details>
        <Suspense fallback={<p>브릿지 불러오는 중…</p>}>
          {page === 'finder' ? <BridgeFinder value={selection} change={setSelection} start={start}
            locked={locked} openRoute={openRoute} tools={tools}/> :
           page === 'chiliz' ? <ChilizPage route={typeof extra==='object' && extra.type==='chiliz' ? extra : undefined}/> :
           page === 'wormhole' ? <WormholePage {...props} initial={typeof extra==='string' || extra?.type==='plus' ? extra : undefined}/> :
           page === 'lifi' ? <LiBridgePage {...props}/> :
           page === 'ccip' ? <ZetaBridgePage {...props}/> :
           page === 'wrap' ? <WrapPage initial={typeof extra==='object' && extra.type==='conversion' ? extra : undefined}/> :
           <BridgePage {...props}/>}
        </Suspense>
      </main>
    </div>
  )
}
