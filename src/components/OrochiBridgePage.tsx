import { Provenance } from './AssetStatus'
import { BalanceAmount } from './BalanceAmount'
import { useLayoutEffect, useEffect, useRef, useState } from 'react'
import { formatEther, getAddress, isAddress, type Address, type Hash } from 'viem'
import { APP_CONFIG } from '../config'
import { connectionTest, useBridgeWallet, useWalletTarget } from './BridgeWallet'
import { walletErrorMessage } from '../lib/wallet'
import {
  OROCHI,
  onAmount,
  onBalances,
  onMessageId,
  onReceipt,
  quoteOn,
  submitOn,
  type OnAction,
  type OnMode,
  type OnQuote,
} from '../lib/orochiCcip'
import { BridgeHistoryPanel } from './BridgeHistoryPanel'
import { archiveOn } from '../lib/bridgeHistorySync'
import './OrochiBridgePage.css'

function loadAmount(mode: OnMode) {
  try {
    return sessionStorage.getItem('bridge:on:amount:' + mode) || ''
  } catch {
    return ''
  }
}
function loadMode() {
  try {
    const saved = sessionStorage.getItem('bridge:on:mode')
    if (saved === 'bridge' || saved === 'wrap' || saved === 'unwrap') return saved
  } catch {}
}
const storageKey = 'bridge:orochi:last-transaction:v1'
const isHash = (v: unknown): v is Hash => typeof v === 'string' && /^0x[0-9a-f]{64}$/i.test(v)
interface Entry {
  action: OnAction
  account: Address
  amount: string
  hash: Hash
  ramp?: Address
  messageId?: Hash
  status: 'pending' | 'confirmed' | 'failed' | 'replaced'
}

function loadEntry(): Entry | undefined {
  try {
    const entry = JSON.parse(localStorage.getItem(storageKey) || 'null')
    if (
      entry &&
      ['approve', 'approve-wrap', 'bridge', 'wrap', 'unwrap'].includes(entry.action) &&
      ['pending', 'confirmed', 'failed', 'replaced'].includes(entry.status) &&
      isAddress(entry.account) &&
      isHash(entry.hash) &&
      typeof entry.amount === 'string' &&
      onAmount(entry.amount) > 0n &&
      (!entry.ramp || isAddress(entry.ramp)) &&
      (!entry.messageId || isHash(entry.messageId))
    )
      return entry
  } catch {
    /* An unavailable browser store does not prevent balance checks. */
  }
}

function storeEntry(entry: Entry) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(entry))
    archiveOn(entry)
  } catch {
    /* Keep the in-memory receipt. */
  }
}

const actionLabel = {
  approve: '브릿지용 ON 사용 승인',
  'approve-wrap': '랩용 ON 사용 승인',
  bridge: 'CCIP 전송',
  wrap: 'ON 랩',
  unwrap: 'wON 언랩',
}
function entryMode(action?: OnAction): OnMode {
  if (action === 'wrap' || action === 'approve-wrap') return 'wrap'
  return action === 'unwrap' ? 'unwrap' : 'bridge'
}
const confirmedLabel = {
  'approve-wrap': '사용 승인 완료 · 랩할 수량을 확인하고 랩에 서명하세요.',
  wrap: 'Ethereum에서 ON을 wON으로 랩했습니다.',
  approve: '승인이 확인됐습니다. 수수료를 다시 조회한 뒤 CCIP 전송을 진행하세요.',
  bridge: 'BNB Chain에서 전송이 확인됐습니다. Ethereum에 wON이 도착하면 언랩할 수 있습니다.',
  unwrap: 'Ethereum에서 언랩이 완료됐습니다.',
}
type Balances = Awaited<ReturnType<typeof onBalances>>

export function OrochiBridgePage({ picker, initial }: { picker?: React.ReactNode; initial?: OnMode }) {
  const { evm, connect, working, setSigning } = useBridgeWallet()
  const account = evm?.address
  const [entry, setEntry] = useState(loadEntry)
  const [mode, setMode] = useState<OnMode>(() =>
    entry?.status === 'pending' ? entryMode(entry.action) : initial || loadMode() || entryMode(entry?.action),
  )
  const [amount, setAmount] = useState(
    initial && entry?.status !== 'pending' ? '' : entry &&
      entryMode(entry.action) === mode &&
      (entry.status === 'pending' || entry.action === 'approve' || entry.action === 'approve-wrap')
      ? entry.amount
      : loadAmount(mode),
  )
  const [balances, setBalances] = useState<Balances>()
  const [quote, setQuote] = useState<OnQuote>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [receiptError, setReceiptError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [receiptRetry, setReceiptRetry] = useState(0)
  const active = useRef<AbortController | null>(null)
  const bridge = mode === 'bridge'
  const symbol = mode === 'unwrap' ? 'wON' : 'ON'
  const target = bridge ? { id: 56, name: 'BNB Chain' } : { id: 1, name: 'Ethereum' }
  const networkReady = evm?.chain === target.id
  const actionTitle = bridge
    ? 'BNB Chain ON → Ethereum wON'
    : mode === 'wrap'
      ? 'Ethereum ON → wON'
      : 'Ethereum wON → ON'
  useEffect(() => {
    try {
      sessionStorage.setItem('bridge:on:mode', mode)
      sessionStorage.setItem('bridge:on:amount:' + mode, amount)
    } catch {}
  }, [mode, amount])
  useEffect(() => {
    setQuote(undefined)
    setError('')
  }, [account, evm?.chain, evm?.provider])
  const pending = entry?.status === 'pending'
  const locked = busy || pending || !!working

  useEffect(() => () => active.current?.abort(), [])

  useLayoutEffect(() => {
    let current = true
    setBalances(undefined)
    setReadError('')
    if (account) {
      onBalances(mode, account)
        .then((value) => {
          if (current) setBalances(value)
        })
        .catch((cause) => {
          if (current) setReadError(walletErrorMessage(cause))
        })
    }
    return () => {
      current = false
    }
  }, [account, mode, refresh])

  useEffect(() => {
    if (!entry || entry.status !== 'pending') return
    let current = true
    setReceiptError('')
    onReceipt(entryMode(entry.action), entry.hash)
      .then(({ receipt, superseded }) => {
        if (!current) return
        const updated: Entry = {
          ...entry,
          hash: receipt.transactionHash,
          status: superseded ? 'replaced' : receipt.status === 'success' ? 'confirmed' : 'failed',
          messageId: !superseded && entry.action === 'bridge' ? onMessageId(receipt, entry.ramp) : undefined,
        }
        storeEntry(updated)
        setEntry(updated)
        setRefresh((n) => n + 1)
      })
      .catch(() => {
        if (current) setReceiptError('아직 영수증을 확인하지 못했습니다. 탐색기에서 거래를 확인하세요.')
      })
    return () => {
      current = false
    }
  }, [entry, receiptRetry])

  function select(next: OnMode, quantity = '') {
    setMode(next)
    setAmount(quantity)
    setQuote(undefined)
    setError('')
    setRefresh((n) => n + 1)
  }

  async function act() {
    if (active.current || locked) return
    if (!account || !evm || !networkReady) return connect(target)
    const control = new AbortController()
    active.current = control
    setBusy(true)
    setError('')
    try {
      if (!quote) {
        const checked = await quoteOn(mode, account, onAmount(amount))
        control.signal.throwIfAborted()
        setQuote(checked)
      } else {
        if (
          connectionTest() ||
          quote.account !== account ||
          quote.mode !== mode ||
          quote.amount !== onAmount(amount)
        )
          throw Error('지갑과 수량을 다시 확인하세요.')
        setSigning(true)
        const hash = await submitOn(quote, control.signal, evm.provider)
        const sent: Entry = {
          account,
          action: quote.action,
          amount: formatEther(quote.amount),
          hash,
          ramp: quote.ramp,
          status: 'pending',
        }
        storeEntry(sent)
        setEntry(sent)
        setAmount(sent.action.startsWith('approve') ? sent.amount : '')
        setQuote(undefined)
      }
    } catch (cause) {
      setQuote(undefined)
      if (!control.signal.aborted) setError(walletErrorMessage(cause))
    } finally {
      if (quote) setSigning(false)
      active.current = null
      setBusy(false)
    }
  }

  const resumed = useRef('')
  useEffect(() => {
    if (
      !entry ||
      entry.status !== 'confirmed' ||
      !['approve', 'approve-wrap'].includes(entry.action) ||
      entryMode(entry.action) !== mode ||
      entry.account !== account ||
      entry.amount !== amount ||
      !networkReady ||
      locked ||
      quote ||
      resumed.current === entry.hash
    )
      return
    resumed.current = entry.hash
    void act().then(() =>
      document.querySelector('.orochi-page .bridge-primary-cta')?.scrollIntoView({ block: 'center' }),
    )
  }, [entry, account, networkReady, mode, amount, locked, quote])
  useWalletTarget(target,busy)
  const available =
    balances && mode === 'unwrap' && balances.reserve < balances.balance ? balances.reserve : balances?.balance
  return (
    <>
      {picker}
      <div className="protocol-tools">
        <h2>ON 브릿지 · 랩 · 언랩</h2>
      </div>
      <Provenance prefix="출발" asset={{chain:bridge?'evm:56':'evm:1',address:bridge?OROCHI.bscOn:mode==='wrap'?OROCHI.ethOn:OROCHI.won}}/>
      <Provenance prefix="도착" asset={{chain:'evm:1',address:mode==='unwrap'?OROCHI.ethOn:OROCHI.won}}/>
      <div className="orochi-page">
        <div className="bridge-transfer-mode" aria-label="ON 작업 선택">
          {(['bridge', 'wrap', 'unwrap'] as const).map((v) => (
            <button
              key={v}
              aria-pressed={mode === v}
              className={mode === v ? 'active' : ''}
              disabled={locked}
              onClick={() => {
                if (v !== mode) select(v)
              }}
            >
              {{ bridge: 'BNB 브릿지', wrap: '랩', unwrap: '언랩' }[v]}
            </button>
          ))}
        </div>
        <section className="bridge-transfer-card">
          <strong>{actionTitle}</strong>
          <div className="bridge-amount-row">
            <input
              aria-label={symbol + ' 수량'}
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              disabled={locked}
              onChange={(e) => {
                setAmount(e.target.value)
                setQuote(undefined)
                setError('')
              }}
            />
            <span>{symbol}</span>
          </div>
          <BalanceAmount scope={[mode, refresh, evm?.chain].join('|')} symbol={symbol} amount={amount}
            owner={account} disabled={locked}
            fixed={balances && { raw: balances.balance, cap: available, decimals: 18 }}
            onChange={v => { setAmount(v); setQuote(undefined); setError('') }}
            refresh={() => { setQuote(undefined); setRefresh(v => v + 1) }}/>
          {account && (
            <div className="orochi-details">
              <div>
                Ethereum ON 준비금 <b>{balances ? formatEther(balances.reserve) : '—'} ON</b>
              </div>
              <div>
                수령 지갑 <code>{account}</code>
              </div>
            </div>
          )}
        </section>
        {quote && (
          <section className="bridge-route-summary orochi-details" aria-label="거래 확인">
            <div>
              {bridge ? '브릿지 수량' : mode === 'wrap' ? '랩 수량' : '언랩 수량'}{' '}
              <b>
                {formatEther(quote.amount)} {symbol}
              </b>
            </div>
            {bridge && (
              <div>
                CCIP 수수료 <b>{formatEther(quote.fee)} BNB</b>
              </div>
            )}
            <div>
              네트워크 가스비 <b>{bridge ? 'BNB' : 'ETH'} · 지갑에서 확인</b>
            </div>
            {quote.action === 'approve-wrap' && (
              <p>
                1 / 2 · Ethereum wON 계약에 입력한 ON 수량만 승인합니다. 승인 후 랩 서명이 필요합니다.
                <code>{OROCHI.won}</code>
              </p>
            )}
            {quote.action === 'approve' && (
              <p>CCIP 라우터에 입력한 수량만 승인합니다. 승인 후 전송을 진행하세요.</p>
            )}
            {bridge && balances && balances.reserve < quote.amount && (
              <p>현재 Ethereum 준비금으로는 이 수량 전체를 언랩할 수 없습니다.</p>
            )}
          </section>
        )}
        {balances?.paused && <p role="alert">Ethereum wON 계약이 일시 정지됐습니다.</p>}
        {!APP_CONFIG.enableMainnetBridge && <p>메인넷 전송 잠금이 켜져 있습니다.</p>}
        <button
          className="bridge-primary-cta"
          disabled={
            locked ||
            Boolean(account && networkReady && !amount.trim()) ||
            Boolean(quote && (!APP_CONFIG.enableMainnetBridge || connectionTest()))
          }
          onClick={() => void act()}
        >
          {busy
            ? '확인 중…'
            : pending
              ? '거래 영수증 대기 중'
              : !account
                ? '출발 지갑 연결'
                : !networkReady
                  ? target.name + ' 네트워크로 전환'
                  : quote
                    ? (quote.action === 'approve' || quote.action === 'approve-wrap'
                        ? '1 / 2 · '
                        : entry?.status === 'confirmed' &&
                            entry.account === account &&
                            entry.amount === amount &&
                            entryMode(entry.action) === mode &&
                            entry.action.startsWith('approve')
                          ? '2 / 2 · '
                          : '') +
                      actionLabel[quote.action] +
                      ' 서명'
                    : bridge
                      ? '수수료 · 승인 상태 조회'
                      : mode === 'wrap'
                        ? '랩 수량 · 승인 상태 조회'
                        : '언랩 가능 수량 확인'}
        </button>
        {(error || readError) && (
          <p className="bridge-status-message error" role="alert">
            {error || readError}
          </p>
        )}
        {entry && (
          <section className="bridge-route-summary orochi-details" aria-live="polite">
            <strong>
              {actionLabel[entry.action]} · {entry.amount} {entry.action === 'unwrap' ? 'wON' : 'ON'}
            </strong>
            <p>
              {entry.status === 'confirmed'
                ? confirmedLabel[entry.action]
                : entry.status === 'pending'
                  ? '거래를 제출했습니다. 영수증을 확인하고 있습니다.'
                  : entry.status === 'replaced'
                    ? '다른 거래로 교체됐습니다.'
                    : '거래가 되돌려졌습니다.'}
            </p>
            <a
              href={`https://${entryMode(entry.action) === 'bridge' ? 'bscscan.com' : 'etherscan.io'}/tx/${entry.hash}`}
              target="_blank"
              rel="noreferrer"
            >
              거래 영수증 ↗
            </a>
            {entry.action === 'bridge' && entry.status === 'confirmed' && (
              <>
                <a
                  href={
                    entry.messageId
                      ? `https://ccip.chain.link/#/side-drawer/msg/${entry.messageId}`
                      : 'https://ccip.chain.link/'
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  CCIP 배송 조회 ↗
                </a>
                {!entry.messageId && (
                  <small>
                    CCIP Explorer에서 출발 거래 해시로 검색하세요. <code>{entry.hash}</code>
                  </small>
                )}
                {bridge && account?.toLowerCase() === entry.account.toLowerCase() && (
                  <button disabled={locked} onClick={() => select('unwrap', entry.amount)}>
                    도착한 wON 언랩하기 →
                  </button>
                )}
              </>
            )}
            {pending && receiptError && (
              <>
                <p>{receiptError}</p>
                <button onClick={() => setReceiptRetry((n) => n + 1)}>영수증 다시 확인</button>
              </>
            )}
          </section>
        )}
      </div>
      <BridgeHistoryPanel />
    </>
  )
}
