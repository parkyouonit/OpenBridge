import { useCatalogSync } from './CatalogSync'
import { BalanceAmount } from './BalanceAmount'
import { canRelease, signingLock } from '../lib/ccipPending'
import { useEffect, useRef, useState } from 'react'
import { getWallets } from '@wallet-standard/app'
import { formatUnits, keccak256, encodeAbiParameters, toHex, type Hex, type Address } from 'viem'
import { APP_CONFIG } from '../config'
import { useBridgeWallet, useWalletTarget, connectionTest } from './BridgeWallet'

import { choices, loadCatalog, ethSelector, solSelector, type Catalog } from '../lib/ccipNetworks'
import {
  intent,
  ccipFunds,
  unavailable,
  checkWallets,
  reviewed,
  reviewNetwork,
  submitNetwork,
  type NetworkReview,
} from '../lib/ccipTransfer'
import { evmNetwork, useEvmReader, rpc } from '../lib/ccipEvm'
import { pathUsd } from '../lib/bridgeFees'
import { aptosAccount, aptosWallets, type AptosWallet } from '../lib/ccipAptos'
import { identify } from '../lib/assetIdentity'
import { Provenance, useUnverified } from './AssetStatus'
import { CcipPicker } from './CcipPicker'
import { RecentRoutes } from './RecentRoutes'
import { resolveCcip, type ShortcutProps } from '../lib/recentRoutes'
import { BridgeHistoryPanel } from './BridgeHistoryPanel'
import { reserveRequest, subscribeHistory } from '../lib/bridgeHistorySync'
import { newBatchId, sendBatch, batchReceipt } from '../lib/ccipBatch'
import { savedForm, saveForm, approvedForm } from '../lib/ccipResume'
import { onWalletReturn, completeMinedApproval } from '../lib/ccipMobile'
import { findSubmittedApproval } from '../lib/findApproval'
import { active, networkDraft, history, save, track, type RecordItem } from '../lib/zetaHistory'
import './ZetaBridgePage.css'

const note = (e: unknown) => (e instanceof Error ? e.message : String(e))
function digest(to: string, data: string, value: bigint) {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'bytes' }, { type: 'uint256' }],
      [to as Address, data as Hex, value],
    ),
  )
}
const aliases: Record<string, string> = {
  Ethereum: '이더리움 eth',
  Solana: '솔라나 sol',
  Base: '베이스',
  Arbitrum: '아비트럼',
  Polygon: '폴리곤',
  Avalanche: '아발란체',
  Optimism: '옵티미즘',
  Aptos: '앱토스',
  BNB: '바이낸스 비앤비',
  ZETA: '제타',
  LINK: '체인링크',
  USDT: '테더',
  USDC: '유에스디씨',
}
const searchTerms = (name: string) =>
  Object.entries(aliases)
    .filter(([k]) => name.toLowerCase().includes(k.toLowerCase()))
    .map(([, v]) => v)
    .join(' ')
export default function ZetaBridgePage({ request, openRoute }: ShortcutProps) {
  const testConnections = connectionTest()
  const { evm: connection, evmName, solName, wallet, jupiter, working, setSigning, prompt } = useBridgeWallet()
  const provider = connection?.provider
  const rabby = provider ? connection?.address : undefined,
    chain = provider ? connection?.chain : undefined
  const [catalog, setCatalog] = useState<Catalog>(),
    [directoryError, setDirectoryError] = useState(''),
    [directoryAttempt, setDirectoryAttempt] = useState(0)
  const [initial] = useState(savedForm)
  const [approvalId, setApprovalId] = useState(initial.approvalId)
  const [sourceId, setSource] = useState(initial.source || ethSelector),
    [destId, setDest] = useState(initial.dest || solSelector),
    [symbol, setSymbol] = useState(initial.symbol || 'ZETA')
  const [aptWallet, setAptWallet] = useState<AptosWallet>(),
    [aptAddress, setAptAddress] = useState<string>()
  const [aptChoices, setAptChoices] = useState<AptosWallet[]>([]),
    [aptName, setAptName] = useState('')
  const [input, setInput] = useState(request && !initial.approvalId ? '' : initial.input || '')
  useEffect(
    () => saveForm({ source: sourceId, dest: destId, symbol, input, approvalId }),
    [sourceId, destId, symbol, input, approvalId],
  )
  const [review, setReview] = useState<NetworkReview>(),
    [busy, setBusy] = useState(''),
    [message, setMessage] = useState('')
  const selectedRef=useRef({catalog,sourceId,destId,symbol})
  selectedRef.current={catalog,sourceId,destId,symbol}
  const sync=useCatalogSync({
    scope:'ccip:'+directoryAttempt,
    paused:!!busy||!!working||!!prompt||!!review,
    read:async()=>{
      const next=await loadCatalog()
      if(!next.networks.size||!next.routes.size||!Object.keys(next.tokens).length)throw Error('CCIP 공식 목록이 비어 있습니다.')
      return ()=>{
        const {catalog,sourceId,destId,symbol}=selectedRef.current
        if(catalog){
          const old=choices(catalog,sourceId,destId)
          const prev=old.find(t=>t.symbol===symbol)||old[0]
          const fresh=choices(next,sourceId,destId)
          const match=fresh.find(t=>t.symbol===prev?.symbol)
          if(prev&&(prev.sendToken.tokenAddress!==match?.sendToken.tokenAddress||prev.receiveToken.tokenAddress!==match?.receiveToken.tokenAddress)){
            setInput('');setApprovalId(undefined);setSymbol('ZETA')
            setMessage('토큰 목록이 변경됐습니다. 주소와 수량을 다시 확인하세요.')
          }else if(prev&&symbol!==prev.symbol)setSymbol(prev.symbol)
        }
        setCatalog(next);setDirectoryError('')
      }
    },
    failed:e=>setDirectoryError(catalog?'':note(e)),
  })
  const networks = catalog
    ? Array.from(catalog.networks.values()).sort((a, b) => a.name.localeCompare(b.name))
    : []
  const source = catalog?.networks.get(sourceId),
    dest = catalog?.networks.get(destId)
  const destinations = networks.filter((n) => catalog?.routes.has(sourceId + '>' + n.selector))
  const showUnknown=useUnverified()
  const networkKey=(n:{family:string;chainId:string|number})=>n.family==='evm'?'evm:'+n.chainId:n.family
  const tokens = catalog ? choices(catalog, sourceId, destId) : [],
    visible=tokens.filter(t=>showUnknown||identify({chain:networkKey(t.source),address:t.sendToken.tokenAddress}).kind!=='unknown'),
    asset = visible.find((a) => a.symbol === symbol) || (tokens.some(t=>t.symbol===symbol)?undefined:visible[0])
  const evm = source?.family === 'evm' ? source : dest?.family === 'evm' ? dest : undefined
  const target = {
    id: Number(evm?.chainId || 1),
    name: evm?.name || 'Ethereum',
    add: async () => {
      const config = evm && evmNetwork(evm)
      if (!evm || !config?.rpc.length || (await rpc(evm).getChainId()) !== Number(evm.chainId))
        throw Error('공식 출발 네트워크를 확인할 수 없습니다.')
      return {
        nativeCurrency: { name: config.symbol, symbol: config.symbol, decimals: config.decimals },
        rpcUrls: config.rpc,
        blockExplorerUrls: config.explorer ? [config.explorer] : undefined,
      }
    },
  }
  const walletName = (family?: string) =>
    ({ evm: evmName, solana: solName, aptos: 'Aptos' })[family || ''] || family
  const accounts = { evm: rabby, solana: jupiter, aptos: aptAddress }
  const owner = (family?: string) => accounts[family as keyof typeof accounts]
  const reason = asset
    ? unavailable(asset)
    : catalog
      ? destinations.length
        ? '이 방향에 등록된 전송 토큰이 없습니다.'
        : '이 체인에서 출발하는 공식 경로를 확인할 수 없습니다.'
      : ''
  const usesAptos = source?.family === 'aptos' || dest?.family === 'aptos'
  function resetPair(a: string, b: string) {
    invalidate()
    setApprovalId(undefined)
    setSource(a)
    setDest(b)
    setSymbol('ZETA')
    setInput('')
  }
  const [items, setItems] = useState<RecordItem[]>([]),
    [storageOk, setStorageOk] = useState(true)
  const serial = useRef(0),
    locking = useRef(false),
    mounted = useRef(false)
  const currency = source?.family === 'evm' ? evmNetwork(source) : undefined
  const native = currency?.symbol || (source?.family === 'aptos' ? 'APT' : 'SOL'),
    dec = currency?.decimals ?? (source?.family === 'aptos' ? 8 : 9)
  function invalidate() {
    serial.current++
    setReview(undefined)
    setMessage('')
  }
  function reload() {
    try {
      setItems(history())
      setStorageOk(true)
    } catch {
      setStorageOk(false)
    }
  }
  useEffect(() => {
    mounted.current = true
    const wallets = getWallets(),
      detect = () => setAptChoices(aptosWallets())
    detect()
    const add = wallets.on('register', detect),
      del = wallets.on('unregister', detect)
    reload()
    const unsubscribe = subscribeHistory(reload)
    window.addEventListener('storage', reload)
    return () => {
      mounted.current = false
      serial.current++
      add()
      del()
      unsubscribe()
      window.removeEventListener('storage', reload)
    }
  }, [])
  useEffect(() => {
    invalidate()
    useEvmReader(provider)
    return () => useEvmReader(undefined)
  }, [provider, rabby, chain, jupiter, wallet])
  useEffect(() => {
    let current = true,
      timer: ReturnType<typeof setTimeout>,
      running = false
    const poll = async () => {
      if (running || !current) return
      running = true
      clearTimeout(timer)
      try {
        for (let item of history().filter(active)) {
          try {
            if (
              !item.tx &&
              item.batchId &&
              provider &&
              item.sender === rabby &&
              item.route &&
              Number(item.route.source.chainId) === chain
            ) {
              const res = await batchReceipt(provider, item.batchId, chain!)
              if (!current) return
              if (res?.failed) {
                save({ ...item, source: 'failed' })
                continue
              }
              if (res?.tx) {
                item = { ...item, tx: res.tx, source: 'submitted' }
                save(item)
              }
            }
            if (!item.tx) continue
            const next = await track(item)
            if (current && JSON.stringify(next) !== JSON.stringify(item)) save(next)
          } catch {
            /* An RPC outage leaves the item pending. */
          }
        }
      } finally {
        running = false
        if (current) {
          reload()
          timer = setTimeout(poll, 6000)
        }
      }
    }
    const wake = () => {
      if (!document.hidden) void poll().catch(() => {})
    }
    wake()
    const off = onWalletReturn(wake)
    return () => {
      current = false
      clearTimeout(timer)
      off()
    }
  }, [provider, chain, rabby])
  useEffect(() => {
    if (!review?.plan) return
    const timer = setTimeout(
      () => {
        setReview(undefined)
        setMessage('견적이 만료됐습니다. 다시 조회하세요.')
      },
      Math.max(0, 90000 - (Date.now() - review.checked)),
    )
    return () => clearTimeout(timer)
  }, [review])
  async function connectAptos() {
    const w = aptChoices.find((x) => x.name === aptName) || aptChoices[0]
    if (!w) throw Error('Aptos Wallet Standard 지갑을 감지하지 못했습니다.')
    if ((await w.features['aptos:connect'].connect()).status !== 'Approved') throw Error('연결이 취소되었습니다.')
    const a = await aptosAccount(w)
    invalidate()
    setAptWallet(w)
    setAptAddress(a.address)
  }
  const both =
    !!source &&
    !!dest &&
    !!owner(source.family) &&
    !!owner(dest.family) &&
    (source.family !== 'evm' || chain === Number(source.chainId))
  const pendingSource = (r: RecordItem) =>
    ['signing', 'unknown', 'submitted'].includes(r.source) &&
    (r.route?.source.selector || (r.direction === 'eth-sol' ? ethSelector : solSelector)) === sourceId &&
    (source?.family === 'evm' ? r.sender.toLowerCase() === rabby?.toLowerCase() : r.sender === owner(source?.family)) &&
    (source?.family === 'evm'
      ? r.token?.toLowerCase() === asset?.sendToken.tokenAddress.toLowerCase()
      : r.token === asset?.sendToken.tokenAddress)
  const pending = items.find(pendingSource)
  const locked = !!pending
  const sender = owner(source?.family)
  const aptGas = source?.family === 'aptos' && /^0x0*a$/i.test(asset?.sendToken.tokenAddress || '')
  function editQuantity(value: string) {
    invalidate()
    setApprovalId(undefined)
    setInput(value)
  }
  const previousPending = useRef<string | undefined>(undefined)
  useEffect(() => {
    const id = previousPending.current
    previousPending.current = pending?.id
    if (!id || pending?.id === id || !items.some(r => r.id === id && r.source === 'dismissed')) return
    invalidate()
    setApprovalId(undefined)
    setRecoveryHash('')
    setMessage('대기를 해제했습니다. 다시 진행하려면 잔고와 수수료를 새로 조회하세요.')
  }, [pending?.id, items])
  async function action(label: string, fn: () => Promise<void>) {
    if (locking.current) return
    locking.current = true
    setBusy(label)
    setMessage('')
    try {
      await fn()
    } catch (e) {
      if (mounted.current) setMessage(note(e))
    } finally {
      locking.current = false
      if (mounted.current) setBusy('')
    }
  }
  async function quote() {
    invalidate()
    const id = serial.current
    if (!asset) throw Error('공식 토큰 경로를 선택하세요.')
    const t = intent(asset, input, accounts)
    await checkWallets(t, provider, wallet, aptWallet)
    const result = await reviewNetwork(t, provider)
    if (serial.current === id) setReview(result)
  }
  const approval = items.find((r) => r.id === approvalId)
  const continuing = approvedForm(
    approval,
    { source: sourceId, dest: destId, symbol: asset?.symbol || '', input, approvalId },
    owner(source?.family),
    owner(dest?.family),
    asset?.sendToken.tokenAddress,
  )
  const resumeKey = useRef('')
  const [wakeId, setWakeId] = useState(0)
  useEffect(() => onWalletReturn(() => setWakeId((v) => v + 1)), [])
  const signArea = useRef<HTMLDivElement>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  const scrollKey = useRef('')
  useEffect(() => {
    if (
      !continuing ||
      !review?.plan ||
      review.reason ||
      locked ||
      review.plan.kind !== 'eth-send' ||
      !approvalId ||
      scrollKey.current === approvalId
    )
      return
    scrollKey.current = approvalId
    if (matchMedia('(max-width: 680px)').matches) signArea.current?.scrollIntoView({ block: 'center' })
  }, [review, continuing, approvalId, locked])
  useEffect(() => {
    const key = [approvalId, wakeId, chain, rabby, jupiter].join(':')
    if (
      !continuing ||
      !both ||
      locked ||
      !asset ||
      busy ||
      working ||
      review ||
      resumeKey.current === key ||
      document.hidden
    )
      return
    resumeKey.current = key
    void action('승인 완료 · 브릿지 수수료 확인 중', quote)
  }, [continuing, both, locked, asset, busy, review, approvalId, working, wakeId, chain, rabby, jupiter])
  // The OS can discard the web tab after the wallet broadcasts an approval.
  // Reconcile one exact mined approval without resubmitting any call.
  useEffect(() => {
    if (
      !approval ||
      approval.tx ||
      approval.kind !== 'approve' ||
      !approval.callDigest ||
      !approval.route ||
      !['unknown', 'signing'].includes(approval.source) ||
      (busy && (!prompt || prompt.pairing || prompt.app !== 'Rabby' || document.hidden)) ||
      working ||
      !both ||
      !asset ||
      !source ||
      !dest ||
      source.family !== 'evm' ||
      source.selector !== approval.route.source.selector ||
      dest.selector !== approval.route.dest.selector ||
      !source.router ||
      source.router.toLowerCase() !== approval.route.source.router?.toLowerCase() ||
      approval.sender !== rabby ||
      approval.recipient !== owner(dest.family) ||
      approval.amount !== input ||
      !approval.token ||
      approval.token.toLowerCase() !== asset.sendToken.tokenAddress.toLowerCase()
    )
      return
    let alive = true,
      timer: ReturnType<typeof setTimeout>
    const lookup = async (attempt = 0) => {
      try {
        const tx = await findSubmittedApproval(
          rpc(source),
          approval,
          source.router as Address,
          asset.sendToken.decimals,
        )
        if (!alive) return
        if (tx) {
          if (busy) {
            completeMinedApproval(Number(source.chainId), approval.sender, approval.callDigest!, tx)
            return
          }
          const latest = history().find((r) => r.id === approval.id)
          if (latest && !latest.tx && ['signing', 'unknown'].includes(latest.source)) {
            save({ ...latest, tx, source: 'success' })
            reload()
          }
          return
        }
      } catch {
        /* The existing manual receipt check remains available. */
      }
      if (alive && attempt < 3) timer = setTimeout(() => void lookup(attempt + 1), [4000, 10000, 18000][attempt])
    }
    void lookup()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [
    approval?.id,
    approval?.source,
    approval?.tx,
    prompt,
    busy,
    working,
    both,
    asset?.sendToken.tokenAddress,
    source,
    dest,
    rabby,
    jupiter,
    input,
    wakeId,
  ])
  async function recover(item: RecordItem, hash: string) {
    if (!item.route || !item.callDigest || !/^0x[0-9a-f]{64}$/i.test(hash))
      throw Error('출발 거래 해시 전체를 입력하세요.')
    const tx = await rpc(item.route.source).getTransaction({ hash: hash as Hex })
    const block =
      tx.blockNumber !== null ? await rpc(item.route.source).getBlock({ blockNumber: tx.blockNumber }) : undefined
    if (
      !block ||
      Number(block.timestamp) * 1000 < item.time - 90000 ||
      history().some((r) => r.id !== item.id && r.tx === hash)
    )
      throw Error('이 요청 이후에 제출된 확정 거래의 해시가 필요합니다.')
    if (
      !tx.to ||
      tx.from.toLowerCase() !== item.sender.toLowerCase() ||
      digest(tx.to, tx.input, tx.value) !== item.callDigest
    )
      throw Error('이 서명 요청의 계정·토큰·수량·거래 내용과 일치하지 않습니다.')
    save({ ...item, tx: tx.hash, source: 'submitted' })
    reload()
  }
  const [recoveryHash, setRecoveryHash] = useState('')
  const unresolved = items.find((r) => pendingSource(r) && canRelease(r) && r.callDigest)
  async function sign() {
    if (working || testConnections || !review?.plan || !APP_CONFIG.enableMainnetBridge || !navigator.locks)
      throw Error('전송 조건을 다시 확인하세요.')
    const id = serial.current,
      t = review.transfer
    setSigning(true)
    try {
      await navigator.locks.request(signingLock, { ifAvailable: true }, async (lock) => {
        if (!lock || history().some(pendingSource)) throw Error('진행 중인 지갑 요청 또는 출발 거래가 있습니다.')
        await checkWallets(t, provider, wallet, aptWallet)
        const fresh = await reviewNetwork(t, provider)
        if (serial.current !== id || location.hash !== '#ccip') return
        setReview(fresh)
        const plan = reviewed(review, fresh)
        await checkWallets(t, provider, wallet, aptWallet)
        if (serial.current !== id || location.hash !== '#ccip') return
        const record = networkDraft(t, plan.kind === 'batch' ? 'eth-send' : plan.kind, fresh.ramps!.onRampAddress)
        if (plan.kind === 'batch') record.batchId = newBatchId()
        if (plan.kind === 'eth-send' || plan.kind === 'approve')
          record.callDigest = digest(plan.request.to, plan.request.data, plan.request.value)
        await reserveRequest(record)
        save(record)
        if (plan.kind === 'approve') {
          setApprovalId(record.id)
          saveForm({
            source: sourceId,
            dest: destId,
            symbol: t.path.symbol,
            input: t.input,
            approvalId: record.id,
          })
        }
        reload()
        let submitted: string | undefined
        try {
          if (serial.current !== id || location.hash !== '#ccip') {
            save({ ...record, source: 'failed' })
            return
          }
          if (plan.kind === 'batch') {
            await checkWallets(t, provider, wallet, aptWallet)
            await sendBatch(provider!, t.sender, Number(t.path.source.chainId), plan, record.batchId!)
            save({ ...record, source: 'submitted' })
            setMessage('묶음 요청 제출 · 브릿지 출발 영수증을 확인하고 있습니다.')
          } else {
            const tx = (submitted = await submitNetwork(t, plan, provider, wallet, aptWallet))
            save({ ...record, tx, source: 'submitted' })
            setMessage(
              plan.kind === 'approve'
                ? '사용 승인 제출 · 확인되면 브릿지 서명이 이어집니다.'
                : '브릿지 출발 거래를 제출했습니다.',
            )
          }
          if (plan.kind !== 'approve') {
            setApprovalId(undefined)
            setInput('')
          }
        } catch (e) {
          if (submitted) {
            setStorageOk(false)
            throw Error('지갑이 제출한 거래의 기록 저장 실패 · 출발 거래 ID를 보관하세요. ' + submitted)
          }
          const denied = (e as { code?: number })?.code === 4001 || /user rejected|user denied/i.test(note(e))
          save({ ...record, source: denied ? 'failed' : 'unknown' })
          throw e
        } finally {
          serial.current++
          setReview(undefined)
          reload()
        }
      })
    } finally {
      setSigning(false)
    }
  }
  const tempo=source?.family==='evm'&&Number(source.chainId)===4217
  const feeApproval=tempo&&review?.plan?.kind==='approve'&&review.plan.request.to===pathUsd
  const fee = (value: bigint | undefined,unit=native) =>
    value === undefined ? '확인 전' : formatUnits(value, dec) + ' ' + unit
  useWalletTarget(evm ? target : undefined, !!busy)
  const capacity = (n: bigint | null | undefined, d: number) =>
    n === undefined ? '확인 전' : n === null ? '제한 없음' : formatUnits(n, d) + ' ' + asset?.symbol
  return (
    <>
      <div className="protocol-tools">
        <h2>CCIP 브릿지</h2>
        <button
          disabled={!!busy || !catalog?.routes.has(destId + '>' + sourceId)}
          onClick={() => resetPair(destId, sourceId)}
        >
          ⇅ 방향 바꾸기
        </button>
      </div>
      <RecentRoutes current="ccip" request={request} openRoute={openRoute}
        disabled={!!busy || !!working || !!prompt} waiting={!catalog && !directoryError}
        apply={r=>{
          if (!catalog) return '공식 CCIP 목록을 불러온 뒤 다시 선택하세요.'
          if (approval && ['submitted','unknown','signing'].includes(approval.source))
            return '진행 중인 사용 승인 결과를 먼저 확인하세요.'
          const exact = resolveCcip(r,catalog)
          invalidate()
          if (!exact) return '기록과 일치하는 공식 토큰 주소와 체인 경로를 찾지 못해 적용하지 않았습니다.'
          setSource(exact.source.selector)
          setDest(exact.dest.selector)
          setSymbol(exact.symbol)
          setInput('')
          setApprovalId(undefined)
          requestAnimationFrame(()=>amountRef.current?.scrollIntoView({block:'nearest'}))
        }} />
      <div className="zeta-main">
        {sync}
        <section className="zeta-form bridge-transfer-card" aria-label="CCIP 메인넷 경로">
          <div className="ccip-pair">
            <CcipPicker
              label="출발 체인"
              disabled={!!busy || !catalog}
              value={sourceId}
              options={networks.map((n) => ({
                value: n.selector,
                label: n.name,
                chain: n.name,
                terms: [n.key, n.chainId, n.selector, searchTerms(n.name)].join(' '),
              }))}
              onChange={(a) => {
                const ds = networks.filter((n) => catalog?.routes.has(a + '>' + n.selector))
                resetPair(
                  a,
                  ds.find((n) => n.selector === destId)?.selector ||
                    ds.find((n) => n.selector === sourceId)?.selector ||
                    ds.find((n) => n.selector === ethSelector)?.selector ||
                    ds[0]?.selector ||
                    '',
                )
              }}
            />
            <CcipPicker
              label="도착 체인"
              disabled={!!busy || !destinations.length}
              value={destId}
              options={destinations.map((n) => ({
                value: n.selector,
                label: n.name,
                chain: n.name,
                terms: [n.key, n.chainId, n.selector, searchTerms(n.name)].join(' '),
              }))}
              onChange={(a) => resetPair(sourceId, a)}
            />
          </div>
          {directoryError && (
            <p role="alert">
              {directoryError} <button onClick={() => setDirectoryAttempt((n) => n + 1)}>목록 다시 조회</button>
            </p>
          )}
          {!catalog && !directoryError && <p>공식 CCIP 경로 조회 중…</p>}
        </section>
        {usesAptos && (
          <article className="zeta-form bridge-transfer-card">
            <h2>Aptos 지갑</h2>
            <p>{aptAddress ? 'Aptos Mainnet' : 'Aptos · 연결 대기'}</p>
            <code>{aptAddress}</code>
            {aptChoices.length > 1 && (
              <select
                aria-label="Aptos 지갑 선택"
                value={aptName || aptChoices[0]?.name}
                onChange={(e) => {
                  invalidate()
                  setAptName(e.target.value)
                  setAptAddress(undefined)
                  setAptWallet(undefined)
                }}
              >
                {aptChoices.map((w) => (
                  <option key={w.name}>{w.name}</option>
                ))}
              </select>
            )}
            <button disabled={!!busy} onClick={() => void action('Aptos 연결', connectAptos)}>
              Aptos 지갑 연결
            </button>
          </article>
        )}
        <section className="zeta-form bridge-transfer-card">
          <CcipPicker
            label="토큰"
            disabled={!!busy || !tokens.length}
            value={asset?.symbol || ''}
            options={tokens.map((t) => ({
              value: t.symbol,
              label: t.symbol,
              token: t.symbol, chain: t.source.name,
              asset:{chain:networkKey(t.source),address:t.sendToken.tokenAddress},
              detail:t.sendToken.tokenAddress.slice(0,8)+'…'+t.sendToken.tokenAddress.slice(-6),
              terms: [t.sendToken.tokenAddress, t.receiveToken.tokenAddress, searchTerms(t.symbol)].join(' '),
            }))}
            onChange={(s) => {
              invalidate()
              setApprovalId(undefined)
              setInput('')
              setSymbol(s)
            }}
          />
          {asset&&<Provenance prefix={'도착 · '+asset.dest.name} asset={{chain:networkKey(asset.dest),address:asset.receiveToken.tokenAddress}}/>}
          <label>
            {asset ? '수량 (' + asset.symbol + ')' : '수량'}
            <input
              ref={amountRef}
              value={input}
              inputMode="decimal"
              placeholder="0.00"
              disabled={!!busy || !!request}
              onChange={(e) => editQuantity(e.target.value)}
            />
          </label>
          <BalanceAmount owner={sender} assetKey={asset && sourceId + ':' + asset.sendToken.tokenAddress} symbol={asset?.symbol} amount={input} onChange={editQuantity}
            scope={[sourceId, destId, asset?.sendToken.tokenAddress, asset?.receiveToken.tokenAddress, chain,
              pending?.id, owner(dest?.family)].join('|')}
            disabled={!!busy || !!working || locked}
            read={asset && sender ? () => ccipFunds(asset, sender) : undefined}
            estimate={aptGas && asset ? async raw => {
              const check = await reviewNetwork(intent(asset, formatUnits(raw, asset.sendToken.decimals), accounts))
              if (check.plan?.kind !== 'aptos-send' || !check.fee) throw Error('APT 수수료를 조회할 수 없습니다.')
              return { network: check.plan.networkFee, extra: check.fee }
            } : undefined}/>
          <h2>전송 검토</h2>
          <dl>
            {review?.plan && 'balance' in review.plan && review.plan.balance !== undefined && (
              <>
                <dt>출발 지갑 보유 수량</dt>
                <dd>{capacity(review.plan.balance, asset!.sendToken.decimals)}</dd>
                <dt>기존 사용 승인 잔여량</dt>
                <dd>{capacity(review.plan.allowance, asset!.sendToken.decimals)}</dd>
              </>
            )}
            <dt>브릿지 전송 수량</dt>
            <dd>{input && asset ? input + ' ' + asset.symbol : '수량 입력 대기'}</dd>
            {review?.plan && source?.family === 'evm' && (
              <>
                <dt>이번 사용 승인</dt>
                <dd>
                  {feeApproval?fee(review.fee,'pathUSD')+' · 수수료만':['batch', 'approve'].includes(review.plan.kind)
                    ? input + ' ' + asset?.symbol + ' · 정확한 수량만'
                    : '기존 승인 사용'}
                </dd>
                <dt>승인 대상 라우터</dt>
                <dd>
                  <code>{source.router}</code>
                </dd>
              </>
            )}
            <dt>출발 토큰</dt>
            <dd>
              {asset?.symbol} <code>{asset?.sendToken.tokenAddress}</code>
            </dd>
            <dt>도착 토큰</dt>
            <dd>
              <code>{asset?.receiveToken.tokenAddress}</code>
            </dd>
            <dt>도착 지갑</dt>
            <dd>
              <code>{owner(dest?.family) || '연결 대기'}</code>
            </dd>
            <dt>{review?.capacity?.minting ? '도착 풀 발행 검사' : '도착 풀 잔고'}</dt>
            <dd>
              {review?.capacity?.minting
                ? review.capacity.reserve >= review.transfer.receiveAmount
                  ? '요청 수량 발행 가능'
                  : '발행 가능량 부족'
                : capacity(review?.capacity?.reserve, asset?.receiveToken.decimals || 0)}
            </dd>
            <dt>현재 출발 / 도착 한도</dt>
            <dd>
              {capacity(review?.capacity?.outbound, asset?.sendToken.decimals || 0)} /{' '}
              {capacity(review?.capacity?.inbound, asset?.receiveToken.decimals || 0)}
            </dd>
            <dt>CCIP 수수료</dt>
            <dd>{fee(review?.fee,tempo?'pathUSD':native)}</dd>
            {tempo&&<><dt>수수료 토큰</dt><dd><code>{pathUsd}</code></dd></>}
            <dt>이번 서명 네트워크 수수료 (예상)</dt>
            <dd>{fee(review?.plan?.networkFee,review?.plan?.gasSymbol)}</dd>
          </dl>
          <div className="ccip-sign-steps" aria-live="polite">
            {tempo&&review?.plan?.kind==='approve'?
              (feeApproval?'pathUSD 수수료만 승인합니다.':'보낼 토큰만 승인합니다.')+' 승인 후 최신 수수료와 다음 서명 내용을 확인하세요.':
            review?.plan?.kind === 'batch'
              ? '묶음 서명 · ' + evmName + '에서 사용 수량 승인과 브릿지 전송을 함께 확인하세요.'
              : review?.plan?.kind === 'approve'
                ? '1 / 2 · 입력한 수량을 라우터가 사용할 수 있도록 승인합니다. 승인 후 이 탭으로 돌아오면 전송 수수료를 다시 확인합니다.'
                : continuing
                  ? (tempo?'':'2 / 2 · ')+'사용 승인 완료. 아래에서 브릿지 전송에 서명하면 출발합니다.'
                  : review?.plan
                    ? '브릿지 전송 · 출발 지갑에서 수량, 수수료, 도착 주소를 확인하고 서명하세요.'
                    : approval && ['submitted', 'signing', 'unknown'].includes(approval.source)
                      ? (tempo?'':'1 / 2 · ')+'사용 승인 결과를 기다리고 있습니다.'
                      : '잔고와 수수료를 조회하면 필요한 서명 단계가 표시됩니다.'}
          </div>
          <div className="zeta-actions" ref={signArea}>
            <button
              className="bridge-primary-cta"
              disabled={!!working || !both || !input || !!busy || !asset || !!reason}
              onClick={() => void action('조회 중', quote)}
            >
              잔고·한도·수수료 조회
            </button>
            <button
              className="bridge-primary-cta"
              disabled={
                !!working ||
                testConnections ||
                !both ||
                !!reason ||
                !!busy ||
                !review?.plan ||
                !!review.reason ||
                locked ||
                !storageOk ||
                !APP_CONFIG.enableMainnetBridge ||
                !navigator.locks
              }
              onClick={() => void action('서명 전 재검사', sign)}
            >
              {feeApproval?fee(review?.fee,'pathUSD')+' 수수료 사용 승인':review?.plan?.kind === 'batch'
                ? evmName + '에서 승인 + 브릿지 함께 서명'
                : review?.plan?.kind === 'approve'
                  ? (tempo?'':'1 / 2 · ') + evmName + '에서 ' + input + ' ' + asset?.symbol + ' 사용 승인'
                  : (continuing&&!tempo ? '2 / 2 · ' : '') +
                    (walletName(source?.family) || '출발 지갑') +
                    '에서 브릿지 전송 서명'}
            </button>
          </div>
          <p role="status">
            {busy ||
              message ||
              review?.reason ||
              reason ||
              (!APP_CONFIG.enableMainnetBridge
                ? '메인넷 전송 잠금'
                : !storageOk
                  ? '전송 기록 저장 불가'
                  : !navigator.locks
                    ? '이 브라우저에서 전송 잠금 확인 불가'
                    : locked
                      ? canRelease(pending)
                        ? '이전 지갑 요청이 남아 있습니다. 아래 기록에서 제출 여부를 확인하세요.'
                        : '제출된 거래의 결과를 확인하고 있습니다.'
                      : !both
                        ? source?.family === 'evm' && rabby && chain !== Number(source.chainId)
                          ? evmName + ' 네트워크를 ' + source.name + '으로 전환하세요.'
                          : '선택한 출발·도착 체인의 지갑을 연결하세요.'
                        : !review
                          ? '전송 전 현재 경로와 잔고를 조회하세요.'
                          : '공식 경로와 도착 풀 잔고 확인 완료')}
          </p>
          {pending && canRelease(pending) && (
            <button type="button" onClick={() => document.getElementById('request-' + pending.id)?.scrollIntoView({block:'center'})}>
              {pending.amount} {pending.symbol || 'ZETA'} 대기 기록 보기
            </button>
          )}
        </section>
        {unresolved && (
          <section className="zeta-form">
            <h2>지갑 거래 확인</h2>
            <p>앱에서 이미 제출했다면 연결한 지갑 거래 내역의 해시로 이 요청을 이어가세요.</p>
            <input
              aria-label="제출한 출발 거래 해시"
              value={recoveryHash}
              onChange={(e) => setRecoveryHash(e.target.value)}
            />
            <button
              disabled={!!busy}
              onClick={() => void action('거래 대조 중', () => recover(unresolved, recoveryHash.trim()))}
            >
              기존 거래 확인
            </button>
          </section>
        )}
      </div>
      <BridgeHistoryPanel aptos={aptAddress} />
    </>
  )
}
