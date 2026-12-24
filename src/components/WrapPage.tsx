import { useCatalogSync } from './CatalogSync'
import { BalanceAmount } from './BalanceAmount'
import { useLayoutEffect, useEffect, useRef, useState } from 'react'
import { formatUnits, parseUnits, getAddress } from 'viem'
import { APP_CONFIG } from '../config'
import { connectionTest, useBridgeWallet, useWalletTarget } from './BridgeWallet'
import { BridgeHistoryPanel } from './BridgeHistoryPanel'
import { OrochiBridgePage } from './OrochiBridgePage'
import { CcipPicker } from './CcipPicker'
import { archiveWrap } from '../lib/bridgeHistorySync'
import type { Launch } from '../lib/bridgeFinder'
import {
  conversions, stEth,
  type Conversion,
  type Direction,
  type WrapReceipt,
  type WrapPlan,
  type Balances,
} from '../lib/wrapCatalog'
import { Provenance } from './AssetStatus'
import { wrapBalances, quoteWrap, submitWrap, wrapStatus } from '../lib/evmWrap'
import { onWalletReturn } from '../lib/ccipMobile'
import './ZetaBridgePage.css'
async function sol() {
  const { Buffer } = await import('buffer')
  Object.assign(globalThis, { Buffer })
  return import('../lib/solWrap')
}
const options = () => [
  { value: 'on', label: 'ON ↔ wON · Ethereum', token:'ON', chain:'Ethereum', terms: '오로치 이더리움 BNB BSC CCIP 브릿지' },
  ...conversions.map((p) => ({
    value: p.id,
    token: p.token, chain: p.name,
    label: p.token + ' ↔ ' + p.wrapped + ' · ' + p.name,
    terms:
      p.address +
      ' ' +
      p.id +
      ' ' +
      (
        {
          Ethereum: '이더리움',
          'BNB Chain': 'BSC 바이낸스 스마트 체인',
          Solana: '솔라나',
          Arbitrum: '아비트럼',
          Optimism: '옵티미즘',
          Base: '베이스',
          Avalanche: '아발란체',
          Polygon: '폴리곤',
          HyperEVM: '하이퍼',
        } as Record<string, string>
      )[p.name],
  })),
]
const choiceKey = 'bridge:wrap:choice'
function choice() {
  try {
    if (location.hash === '#on-ccip') return 'on'
    const id = sessionStorage.getItem(choiceKey)
    if (options().some((o) => o.value === id)) return id!
    if (localStorage.getItem('bridge:orochi:last-transaction:v1')) return 'on'
  } catch {}
  return '1-WETH'
}
export function WrapPage({initial}: {initial?: Extract<Launch,{type:'conversion'}>}) {
  const { working, signing, prompt } = useBridgeWallet()
  const [id, setId] = useState(()=>initial?.pair || choice())
  useEffect(()=>{if(initial)try{sessionStorage.setItem(choiceKey,initial.pair)}catch{}},[initial])
  const [checking, setChecking] = useState(false)
  const pair = conversions.find((p) => p.id === id)
  function select(value: string) {
    if (location.hash === '#on-ccip') window.history.replaceState(null, '', '#wrap')
    try {
      sessionStorage.setItem(choiceKey, value)
    } catch {}
    setId(value)
  }
  useEffect(() => {
    const changed = () => {
      if (location.hash === '#on-ccip') setId('on')
    }
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [])
  const sync=useCatalogSync({
    scope:'wrap',
    paused:checking||!!working||signing||!!prompt,
    read:async signal=>(await import('../lib/wrapSync')).syncWrap(signal),
  })
  const picker = (
    <div className="zeta-main wrap-choices">
      {sync}
      <CcipPicker
        label="변환 토큰 · 체인"
        value={id}
        options={options()}
        disabled={checking || !!working || signing || !!prompt}
        onChange={select}
      />
    </div>
  )
  const requested = initial?.pair === id ? initial.mode : undefined
  if (!pair) return <OrochiBridgePage picker={picker} initial={requested}/>
  return <Convert key={id} pair={pair} picker={picker} check={setChecking}
    initial={requested === 'bridge' ? undefined : requested}/>
}
function saved<T>(key: string, initial: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? initial
  } catch {
    return initial
  }
}
function Convert({
  pair,
  picker,
  check,
  initial,
}: {
  pair: Conversion
  picker: React.ReactNode
  check: (busy: boolean) => void
  initial?: Direction
}) {
  const { evm, jupiter, wallet, working, setSigning, signing } = useBridgeWallet()
  const eth = 'chain' in pair
  const account = eth ? evm?.address : jupiter
  const ready = !!account && (!eth || evm?.chain === pair.chain.id)
  const decimals = eth ? 18 : 9
  const format = (v: bigint) => formatUnits(v, decimals)
  const gasUnit = eth ? (pair.chain.id === 137 ? 'POL' : pair.chain.nativeCurrency.symbol) : 'SOL'
  const formKey = 'bridge:wrap:form:' + pair.id
  const [draft] = useState(() => initial ? {amount:'',mode:initial} : saved(formKey, { amount: '', mode: 'wrap' as Direction }))
  const [mode, setMode] = useState<Direction>(draft.mode === 'unwrap' ? 'unwrap' : 'wrap')
  const [amount, setAmount] = useState(draft.amount)
  const wrap = mode === 'wrap',
    input = wrap ? pair.token : pair.wrapped,
    output = wrap ? pair.wrapped : pair.token
  const allOnly = !eth && !wrap
  const [b, setBalance] = useState<Balances>()
  const [plan, setPlan] = useState<WrapPlan>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [entry, setEntry] = useState<WrapReceipt>()
  const [receiptError, setReceiptError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const scope = account ? 'bridge:wrap:active:' + pair.id + ':' + account : ''
  const active = useRef<AbortController | null>(null)
  const pending = entry?.status === 'pending'
  const locked = busy || signing || !!working || pending || uncertain
  const sign = useRef<HTMLButtonElement>(null)
  const resumed = useRef('')
  useEffect(() => {
    try {
      localStorage.setItem(formKey, JSON.stringify({ amount, mode }))
    } catch {}
  }, [amount, mode, formKey])
  useEffect(() => onWalletReturn(() => setRefresh((n) => n + 1)), [])
  useEffect(() => {
    setPlan(undefined)
    setError('')
    setReceiptError('')
    const last = saved<WrapReceipt | undefined>(scope, undefined)
    setUncertain(!!scope && !!localStorage.getItem(scope + ':signing') && !last?.hash)
    setEntry(last?.account === account && last?.pair === pair.id ? last : undefined)
    return () => active.current?.abort()
  }, [account, evm?.chain, evm?.provider, wallet, scope])
  useLayoutEffect(() => {
    let alive = true
    setBalance(undefined)
    if (account) {
      const load = eth ? wrapBalances(pair, getAddress(account)) : sol().then((m) => m.solBalance(account))
      load
        .then((v) => {
          if (alive) {
            setBalance(v)
            if (allOnly) setAmount(format(v.wrapped))
          }
        })
        .catch(() => {
          if (alive) setError('잔액 또는 래퍼 계약을 확인할 수 없습니다. 다시 조회하세요.')
        })
    }
    return () => {
      alive = false
    }
  }, [account, refresh, allOnly])
  useEffect(() => {
    if (!entry || !pending || !scope) return
    let alive = true,
      timer: ReturnType<typeof setTimeout>
    const poll = async (n = 0) => {
      try {
        const status = eth ? await wrapStatus(pair, entry.hash) : await (await sol()).solStatus(entry.hash)
        if (!alive) return
        if (status !== 'pending') {
          const next = { ...entry, status }
          localStorage.setItem(scope, JSON.stringify(next))
          archiveWrap(next)
          setEntry(next)
          setReceiptError('')
          setRefresh((v) => v + 1)
          if (status === 'confirmed' && entry.action !== 'approve') setAmount('')
          return
        }
      } catch {}
      if (alive) {
        if (n > 12) setReceiptError('영수증 확인 대기 중입니다. 기존 거래를 지갑에서 확인하세요.')
        timer = setTimeout(() => void poll(n + 1), n < 10 ? 3500 : 15000)
      }
    }
    void poll()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [entry, scope, refresh])
  useEffect(() => {
    if (!plan) return
    const t = setTimeout(
      () => {
        setPlan(undefined)
        setError('견적이 만료됐습니다. 다시 조회하세요.')
      },
      Math.max(0, plan.checked + 90000 - Date.now()),
    )
    return () => clearTimeout(t)
  }, [plan])
  async function act() {
    if (active.current || !ready || !account || locked) return
    const ctrl = new AbortController()
    active.current = ctrl
    setBusy(true)
    check(true)
    setError('')
    try {
      if (!/^\d+(\.\d+)?$/.test(amount) || (amount.split('.')[1]?.length || 0) > decimals || amount.length > 80)
        throw Error('수량을 소수점 이하 ' + decimals + '자리까지 입력하세요.')
      const raw = parseUnits(amount, decimals)
      if (raw <= 0n) throw Error('0보다 큰 수량을 입력하세요.')
      if (!plan) {
        const q = eth
          ? await quoteWrap(pair, getAddress(account), mode, raw)
          : await (await sol()).quoteSol(account, mode, raw)
        ctrl.signal.throwIfAborted()
        setPlan(q)
        return
      }
      if (
        connectionTest() ||
        !APP_CONFIG.enableMainnetBridge ||
        plan.account !== account ||
        plan.amount !== raw ||
        plan.pair !== pair.id ||
        !navigator.locks
      )
        throw Error('서명 조건을 다시 확인하세요.')
      setSigning(true)
      await navigator.locks.request(scope, { ifAvailable: true }, async (lock) => {
        if (
          !lock ||
          localStorage.getItem(scope + ':signing') ||
          saved<WrapReceipt | undefined>(scope, undefined)?.status === 'pending'
        )
          throw Error('기존 지갑 요청 결과를 확인하세요.')
        let requested = false
        const beforeSend = () => {
          ctrl.signal.throwIfAborted()
          localStorage.removeItem(scope)
          localStorage.setItem(scope + ':signing', '1')
          requested = true
        }
        try {
          const hash = eth
            ? await submitWrap(pair, plan, evm!.provider, ctrl.signal, beforeSend)
            : await (await sol()).submitSol(plan, wallet!, ctrl.signal, beforeSend)
          const record: WrapReceipt = {
            hash,
            account,
            action: plan.action,
            amount: format(raw),
            time: Date.now(),
            status: 'pending',
            pair: pair.id,
          }
          setEntry(record)
          if (record.action === 'approve') setAmount(record.amount)
          localStorage.setItem(scope, JSON.stringify(record))
          localStorage.removeItem(scope + ':signing')
          archiveWrap(record)
        } catch (e) {
          if (requested) {
            if ((e as { code?: number }).code === 4001) localStorage.removeItem(scope + ':signing')
            else setUncertain(true)
          }
          throw e
        }
      })
    } catch (e) {
      if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : '변환을 확인하지 못했습니다.')
    } finally {
      if (plan) {
        setSigning(false)
        setPlan(undefined)
      }
      active.current = null
      setBusy(false)
      check(false)
    }
  }
  useEffect(() => {
    if (
      !entry ||
      entry.status !== 'confirmed' ||
      entry.action !== 'approve' ||
      entry.account !== account ||
      entry.amount !== amount ||
      !ready ||
      !wrap ||
      locked ||
      plan ||
      resumed.current === entry.hash ||
      Date.now() - entry.time > 3600000
    )
      return
    resumed.current = entry.hash
    void act().then(() => sign.current?.scrollIntoView({ block: 'center' }))
  }, [entry, account, ready, amount, mode, locked, plan])
  function edit(v: string) {
    setAmount(v)
    setPlan(undefined)
    setError('')
  }
  const action = wrap ? '랩' : '언랩'
  useWalletTarget(eth ? { id:pair.chain.id, name:pair.name } : undefined,busy)
  const available = wrap ? b?.token : b?.wrapped
  const chain='chain' in pair?'evm:'+pair.chain.id:'solana'
  const base=pair.wrapped==='wstETH'?stEth:'native'
  return (
    <>
      {picker}
      <div className="protocol-tools">
        <h2>
          {pair.name} · {input} → {output}
        </h2>
        <Provenance prefix="출발" asset={{chain,address:wrap?base:pair.address}}/>
        <Provenance prefix="도착" asset={{chain,address:wrap?pair.address:base}}/>
      </div>
      <section className="orochi-page">
        <div className="bridge-transfer-mode wrap-switch">
          {(['wrap', 'unwrap'] as const).map((v) => (
            <button
              key={v}
              disabled={locked}
              className={mode === v ? 'active' : ''}
              aria-pressed={mode === v}
              onClick={() => {
                if (v !== mode) {
                  setMode(v)
                  edit('')
                }
              }}
            >
              {v === 'wrap' ? '랩' : '언랩'}
            </button>
          ))}
        </div>
        <div className="bridge-transfer-card">
          <strong>{input} 수량</strong>
          <div className="bridge-amount-row">
            <input
              inputMode="decimal"
              aria-label={input + ' 수량'}
              placeholder="0.00"
              value={amount}
              disabled={locked || allOnly}
              onChange={(e) => edit(e.target.value)}
            />
            <span>{input}</span>
          </div>
          <BalanceAmount scope={[pair.id, mode, refresh, evm?.chain].join('|')} symbol={input} amount={amount}
            owner={account} onChange={edit} disabled={locked} allOnly={allOnly}
            fixed={available === undefined ? undefined : { raw: available, decimals }}
            refresh={() => { setError(''); setPlan(undefined); setRefresh(v => v + 1) }}
            estimate={account && wrap && pair.wrapped !== 'wstETH' ? async raw => {
              const probe = eth ? await quoteWrap(pair, getAddress(account), mode, raw) :
                await (await sol()).quoteSol(account, mode, raw)
              return { network: probe.fee, extra: probe.rent }
            } : undefined}/>
          <div className="orochi-details">
            <div>
              {output} 잔액<b>{b ? format(wrap ? b.wrapped : b.token) : '—'}</b>
            </div>
            <div>
              수령 지갑<code>{account || '지갑 연결 대기'}</code>
            </div>
            <details>
              <summary>{eth ? '래퍼 계약' : 'WSOL 민트'} 주소</summary>
              <code>{pair.address}</code>
            </details>
            {allOnly && <p>기본 WSOL 계정을 닫아 전액과 계정 예치금을 같은 Solana 주소로 돌려받습니다.</p>}
          </div>
        </div>
        {plan && (
          <section className="bridge-route-summary orochi-details">
            <div>
              변환 수량
              <b>
                {format(plan.amount)} {input}
              </b>
            </div>
            <div>
              예상 수령
              <b>
                {format(plan.expected)} {output}
              </b>
            </div>
            <div>
              이번 예상 네트워크 수수료
              <b>
                {format(plan.fee)} {gasUnit}
              </b>
            </div>
            {!!plan.rent && (
              <div>
                계정 예치금<b>{format(plan.rent)} SOL</b>
              </div>
            )}
            {plan.action === 'approve' && (
              <p>
                먼저 {format(plan.amount)} stETH만 승인합니다. 승인 확인 후 랩 서명이 이어집니다.
                <code>{pair.address}</code>
              </p>
            )}
          </section>
        )}
        <button
          ref={sign}
          className="bridge-primary-cta"
          onClick={() => void act()}
          disabled={
            !ready ||
            locked ||
            !amount ||
            (!!plan && (connectionTest() || !APP_CONFIG.enableMainnetBridge || !navigator.locks))
          }
        >
          {pending
            ? '영수증 확인 중'
            : busy
              ? '확인 중…'
              : !ready
                ? '위에서 지갑과 네트워크 확인'
                : plan
                  ? plan.action === 'approve'
                    ? '1 / 2 · stETH 사용 승인'
                    : (entry?.action === 'approve' && wrap ? '2 / 2 · ' : '') + action + ' 서명'
                  : action + ' 수량 · 수수료 조회'}
        </button>
        {uncertain && (
          <p role="alert">
            제출 여부를 지갑에서 확인하세요. 중복 제출을 방지하기 위해 잠갔습니다.{' '}
            <button
              onClick={() => {
                localStorage.removeItem(scope + ':signing')
                setUncertain(false)
              }}
            >
              지갑에서 미제출 확인함
            </button>
          </p>
        )}
        {(error || receiptError) && <p role="alert">{error || receiptError}</p>}
        {entry && (
          <p className="bridge-status-message" role="status">
            {{ approve: '사용 승인', wrap: '랩', unwrap: '언랩' }[entry.action]} ·{' '}
            {{ pending: '영수증 대기', confirmed: '완료', failed: '실패' }[entry.status]}{' '}
            <a href={pair.explorer + '/tx/' + entry.hash} target="_blank" rel="noreferrer">
              거래 확인 ↗
            </a>
          </p>
        )}
      </section>
      <BridgeHistoryPanel />
    </>
  )
}
