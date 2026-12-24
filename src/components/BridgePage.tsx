import { chainKey, identify, rank } from '../lib/assetIdentity'
import { Badge, Provenance, Visibility, useUnverified } from './AssetStatus'
import { useCatalogSync } from './CatalogSync'
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatUnits, parseUnits, type Address } from 'viem'
import { APP_CONFIG } from '../config'
import { BRIDGE_CHAINS, DEFAULT_BRIDGE_FROM, DEFAULT_BRIDGE_TO, getBridgeChain, installBridgeChains, type BridgeChainConfig, type BridgeChainKey } from '../bridge'
import { BalanceAmount } from './BalanceAmount'
import { evmFunds } from '../lib/amountBalance'
import { oftAbi } from '../abi'
import { VERIFIED_BRIDGE_DEPLOYMENTS } from '../bridgeAssets'
import { Mark } from './Mark'
import { RecentRoutes } from './RecentRoutes'
import { resolveLayer, type ShortcutProps, type Shortcut } from '../lib/recentRoutes'
import { assetId, directAssets, matchedToken, layerTerms, type DirectoryChoice, type LayerAsset } from '../lib/layerDirectory'
import { LayerDirectory } from './LayerDirectory'
import type { BridgeBackendChain } from '../lib/stargateBackend'
import {
  isValidBridgeAddress,
  getWorkingBridgePublicClient,
  type ApprovalStep,
  layerZeroScanUrl,
  quoteBridgeTransfer,
  readBridgeTokenInfo,
  sendBridgeTransfer,
  sendStargateBackendTransfer,
  type BridgeQuote,
  type BridgeTokenInfo,
} from '../lib/bridgeAdapter'
import {
  fetchBridgeTokens,
  fetchBridgeChains,
  fetchBridgeTransactionStatus,
  getBridgeBackendInfo,
  requestBridgeQuote,
  type BridgeBackendInfo,
  type BridgeBackendQuote,
  type BridgeBackendToken,
  type BridgeTransactionStatus,
} from '../lib/stargateBackend'
import {
  findBridgeMetadata,
  loadBridgeMetadata,
  relatedBridgeDeployments,
  type BridgeMetadataRow,
} from '../lib/bridgeMetadata'
import { BridgeHistoryPanel } from './BridgeHistoryPanel'
import { historyChanged,layerKey,type LayerRecord as BridgeHistoryItem } from '../lib/bridgeHistorySync'
import { shortAddress } from '../lib/format'
import { useWalletTarget,useBridgeWallet,connectionTest } from './BridgeWallet'
import { androidBrowser,onWalletReturn } from '../lib/ccipMobile'
import {layerForm,saveLayerForm,type LayerForm,type LayerTarget} from '../lib/layerResume'
import {checkLayerSelection} from '../lib/bridgeFinder'
import { discoverBridgeAsset, type DiscoveredBridgeAsset } from '../lib/bridgeDiscovery'

type BridgeStatus = 'idle' | 'detecting' | 'discovering' | 'quoting' | 'sending' | 'success' | 'error'

const BRIDGE_METADATA: BridgeMetadataRow[] = [...VERIFIED_BRIDGE_DEPLOYMENTS]
const BRIDGE_HISTORY_KEY = layerKey
const FINAL_HISTORY_STATUSES = new Set(['DELIVERED', 'FAILED', 'BLOCKED'])

function loadBridgeHistory(): BridgeHistoryItem[] {
  if (typeof window === 'undefined') return []
  try {
    const value = JSON.parse(window.localStorage.getItem(BRIDGE_HISTORY_KEY) || '[]')
    if (!Array.isArray(value)) return []
    return value.filter(item => item && typeof item === 'object' && /^0x[0-9a-fA-F]{64}$/.test(String(item.hash))) as BridgeHistoryItem[]
  } catch {
    return []
  }
}

function displayRawAmount(raw: string | undefined, decimals: number, fallback = '0.00'): string {
  if (!raw || !/^\d+$/.test(raw)) return fallback
  try {
    const value = formatUnits(BigInt(raw), decimals)
    return Number(value).toLocaleString('en-US', { maximumFractionDigits: 6 })
  } catch {
    return fallback
  }
}

function routeTime(seconds: number | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s`
  return `${Math.round(seconds / 60)}m`
}

export function BridgePage({request,openRoute}:ShortcutProps) {
  const [directory,setDirectory]=useState<DirectoryChoice>()
  const [chainList,setChainList]=useState<BridgeBackendChain[]>([])
  const [assets,setAssets]=useState<LayerAsset[]>([])
  const [manualOverride,setManualOverride]=useState(false)
  const [catalogReady,setCatalogReady]=useState(false)
  const amountRef=useRef<HTMLInputElement>(null)
  const { evm, connect, working, signing, setSigning } = useBridgeWallet()
  const walletAddress = evm?.address
  const [initial]=useState(layerForm)
  const [expected,setExpected]=useState<LayerTarget|undefined>(initial?.expected)
  const [progress,setProgress]=useState(initial)
  const [waiting,setWaiting]=useState('')
  const [fromChainKey, setFromChainKey] = useState<BridgeChainKey>(initial?.from||DEFAULT_BRIDGE_FROM)
  const [toChainKey, setToChainKey] = useState<BridgeChainKey>(initial?.to||DEFAULT_BRIDGE_TO)
  const [chainCatalog, setChainCatalog] = useState<BridgeChainConfig[]>(() => [...BRIDGE_CHAINS])
  const [chainStatus, setChainStatus] = useState(`${BRIDGE_CHAINS.length} chains · RPC 자동 연결`)
  const [metadataSearch, setMetadataSearch] = useState('')
  const [remoteMetadata, setRemoteMetadata] = useState<BridgeMetadataRow[]>([])
  const [metadataStatus, setMetadataStatus] = useState('metadata 연결 중…')
  const [backendInfo, setBackendInfo] = useState<BridgeBackendInfo>()
  const [backendTokens, setBackendTokens] = useState<BridgeBackendToken[]>([])
  const [backendStatus, setBackendStatus] = useState('Direct OFT 우선 · route backend 준비 중…')
  const [transferMode, setTransferMode] = useState<'direct' | 'route'>(initial?.mode||'direct')
  const [tokenAddress, setTokenAddress] = useState<string>(initial?.token||'')
  const [tokenSymbol, setTokenSymbol] = useState('')
  const [oftAddress, setOftAddress] = useState(initial?.adapter||'')
  const [customRpc, setCustomRpc] = useState('')
  const [destinationCustomRpc, setDestinationCustomRpc] = useState('')
  const [sourceAddress, setSourceAddress] = useState(walletAddress || '')
  const [recipient, setRecipient] = useState<string>(initial?.recipient||'')
  const [customRecipient, setCustomRecipient] = useState(!!initial&&initial.recipient!==initial.account)
  const [amount, setAmount] = useState(initial?.amount||'')
  const [decimals, setDecimals] = useState('18')
  const [slippage, setSlippage] = useState(initial?.slippage||'0.5')
  const [lzReceiveEnabled, setLzReceiveEnabled] = useState(initial?.receive??true)
  const [gasLimit, setGasLimit] = useState(initial?.gasLimit||'80000')
  const [nativeDropEnabled, setNativeDropEnabled] = useState(initial?.nativeDrop??false)
  const [nativeDropAmount, setNativeDropAmount] = useState(initial?.dropAmount||'')
  const [tokenInfo, setTokenInfo] = useState<BridgeTokenInfo>()
  const [backendQuote, setBackendQuote] = useState<BridgeBackendQuote>()
  const [directQuote, setDirectQuote] = useState<BridgeQuote>()
  const [status, setStatus] = useState<BridgeStatus>('idle')
  const [statusMessage, setStatusMessage] = useState('')
  const [txHash, setTxHash] = useState('')
  const [assetFinderOpen, setAssetFinderOpen] = useState(false)
  const [assetPickerTarget, setAssetPickerTarget] = useState<'source' | 'destination' | null>(null)
  const [chainPickerTarget, setChainPickerTarget] = useState<'source' | 'destination' | null>(null)
  const [chainSearch, setChainSearch] = useState('')
  const [assetLimit,setAssetLimit]=useState(40)
  const [filterKey, setFilterKey] = useState('')
  const [selectedAssetGroup, setSelectedAssetGroup] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [trackingHash, setTrackingHash] = useState('')
  const [transactionHistory, setTransactionHistory] = useState<BridgeHistoryItem[]>(loadBridgeHistory)
  const [, setHistoryRefreshing] = useState(false)
  useEffect(() => {
    const update = () => setTransactionHistory(loadBridgeHistory())
    window.addEventListener('bridge-layer-history',update)
    return () => window.removeEventListener('bridge-layer-history',update)
  }, [])
  const detectRequestRef = useRef(0)
  const [detectAgain,setDetectAgain]=useState(0)
  const [discoveredMetadata, setDiscoveredMetadata] = useState<BridgeMetadataRow[]>([])
  const [adapterCandidates, setAdapterCandidates] = useState<DiscoveredBridgeAsset[]>([])
  const detectedContextRef = useRef('')
  const discoveryKey = (token = tokenAddress, adapter = oftAddress) =>
    [transferMode, fromChainKey, toChainKey, token.toLowerCase(), adapter.toLowerCase(), sourceAddress.toLowerCase(), customRpc, destinationCustomRpc].join('|')
  const currentDiscoveryKey = discoveryKey()
  const discoveryContextRef = useRef(currentDiscoveryKey)
  discoveryContextRef.current = currentDiscoveryKey

  const fromChain = getBridgeChain(fromChainKey)
  const toChain = getBridgeChain(toChainKey)
  const selectedTarget = expected && expected.from === fromChainKey && expected.to === toChainKey &&
    String(expected.token).toLowerCase() === tokenAddress.toLowerCase() &&
    String(expected.adapter).toLowerCase() === oftAddress.toLowerCase() ? expected : undefined
  function verifyTarget(token: string, adapter: string) {
    if (selectedTarget && !checkLayerSelection(selectedTarget,fromChain,toChain,{token,adapter}))
      throw Error('선택한 경로와 도착 토큰 또는 어댑터가 다릅니다. 경로를 다시 확인하세요.')
  }
  function verifySource(info: BridgeTokenInfo) {
    if (selectedTarget && transferMode === 'direct' && (info.address.toLowerCase() !== tokenAddress.toLowerCase() ||
        info.oftAddress?.toLowerCase() !== oftAddress.toLowerCase()))
      throw Error('선택한 출발 토큰과 어댑터가 계약에 등록된 주소와 다릅니다.')
  }
  const evmSide = directory ? chainCatalog.find(c=>c.key===directory.from) || chainCatalog.find(c=>c.key===directory.to) || fromChain : fromChain
  const target = {
    id: evmSide.chainId,
    name: evmSide.name,
    add: async () => ({
      nativeCurrency: { name: evmSide.nativeSymbol, symbol: evmSide.nativeSymbol, decimals: evmSide.nativeDecimals },
      rpcUrls: [...evmSide.rpcUrls],
      blockExplorerUrls: evmSide.explorerUrl ? [evmSide.explorerUrl] : undefined,
    }),
  }
  const correctNetwork = evm?.chain === fromChain.chainId
  const resolvedRecipient = (customRecipient ? recipient : sourceAddress).trim()
  const quote = backendQuote || directQuote
  const busy = signing || status === 'detecting' || status === 'discovering' || status === 'quoting' || status === 'sending'
  const routeApiAvailable = Boolean(backendInfo?.valueTransferApiConfigured || backendInfo?.legacyApiAvailable)
  const backendLabel = transferMode === 'direct'
    ? 'Direct contract · quoteSend'
    : routeApiAvailable
      ? backendInfo?.quoteBackend === 'layerzero-value-transfer' ? 'LayerZero Value Transfer API' : 'Stargate route API'
      : 'Route quote API key required'
  const destinationToken = backendTokens.find(item => item.chainKey === toChainKey && item.isBridgeable !== false)
  const detectedDestination = discoveredMetadata.find(row => row.group === selectedAssetGroup && row.chainKey === toChainKey)
  const destinationSymbol = destinationToken?.symbol || detectedDestination?.symbol || tokenSymbol || ''
  const destinationLabel = destinationSymbol || '도착 체인 선택'
  const destinationDecimals = destinationToken?.decimals ?? Number(decimals)
  const pendingHistoryKey = useMemo(() => transactionHistory
    .filter(item => !FINAL_HISTORY_STATUSES.has(item.status))
    .map(item => item.hash.toLowerCase())
    .join('|'), [transactionHistory])

  const allMetadata = useMemo(() => {
    const seen = new Set<string>()
    return [...discoveredMetadata, ...BRIDGE_METADATA, ...remoteMetadata].filter(row => {
      const key = `${row.chainKey}:${row.address.toLowerCase()}:${row.innerTokenAddress?.toLowerCase() || ''}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [remoteMetadata, discoveredMetadata])

  const metadataResults = useMemo(() => {
    const query = metadataSearch.trim().toLowerCase()
    return query ? findBridgeMetadata(allMetadata, query) : []
  }, [allMetadata, metadataSearch])

  useEffect(()=>{setAssetLimit(40)},[filterKey,metadataSearch,assetPickerTarget])
  const chainResults = useMemo(() => {
    const query = chainSearch.trim().toLowerCase()
    return chainCatalog
      .filter(chain => chain.key !== (chainPickerTarget === 'source' ? toChainKey : fromChainKey))
      .filter(chain => !query || layerTerms(chain).includes(query))
  }, [chainCatalog, chainPickerTarget, chainSearch, fromChainKey, toChainKey])

  const pickerResults = useMemo(() => {
    if (assetPickerTarget === 'destination') {
      const related = allMetadata.filter(row => row.group === selectedAssetGroup && row.chainKey !== fromChainKey)
      const query = metadataSearch.trim()
      const destinations = related.length || !isValidBridgeAddress(tokenAddress)
        ? related
        : chainCatalog.filter(chain => chain.key !== fromChainKey).map(chain => ({
          source: 'local' as const,
          group: selectedAssetGroup,
          symbol: tokenSymbol || 'TOKEN',
          name: chain.name,
          chainKey: chain.key,
          type: 'CHAIN',
          address: tokenAddress as Address,
        } as BridgeMetadataRow))
      return (query ? findBridgeMetadata(destinations, query) : destinations)
        .filter(row => chainCatalog.some(chain => chain.key === row.chainKey))
        .slice(0, 40)
    }
    if (!assetPickerTarget) return []
    const networks=new Set(chainCatalog.map(c=>c.key))
    const term=metadataSearch.trim().toLowerCase()
    return allMetadata.filter(row => (!filterKey || filterKey===row.chainKey) && networks.has(row.chainKey) &&
        (!term || [row.symbol,row.name,row.address,row.innerTokenAddress,row.chainKey,getBridgeChain(row.chainKey).name].join(' ').toLowerCase().includes(term)))
      .sort((a,b)=>Number(b.symbol.toLowerCase()===term)-Number(a.symbol.toLowerCase()===term) ||
        Number(b.chainKey===fromChainKey)-Number(a.chainKey===fromChainKey))
  }, [allMetadata, assetPickerTarget, chainCatalog, fromChainKey, filterKey, metadataResults, metadataSearch, selectedAssetGroup, tokenAddress, tokenSymbol])

  const sync=useCatalogSync({
    scope:'layerzero',
    paused:busy||!!working||!!directQuote||!!backendQuote,
    read:async()=>{
      const [metadataResult,backendResult,chainResult]=await Promise.allSettled([loadBridgeMetadata(),getBridgeBackendInfo(),fetchBridgeChains()])
      return ()=>{
        const partial=metadataResult.status==='rejected'||chainResult.status==='rejected'||!chainResult.value.assets?.length||chainResult.value.saved
        if(catalogReady&&assets.length&&partial)throw Error('이전 목록 유지')
      setCatalogReady(true)
      if (metadataResult.status === 'fulfilled') {

        setMetadataStatus(`metadata ${metadataResult.value.rows.length}개 · snapshot/activity 자동 갱신`)
      } else {
        setMetadataStatus('metadata 원본 연결 실패 · RPC 감지로 계속')
      }
      if (backendResult.status === 'fulfilled') {
        setBackendInfo(backendResult.value)
        const routeReady = backendResult.value.valueTransferApiConfigured || backendResult.value.legacyApiAvailable
        setBackendStatus(routeReady
          ? `Direct OFT 우선 · ${backendResult.value.quoteBackend === 'layerzero-value-transfer' ? 'Value Transfer' : 'Stargate'} route 연결됨`
          : 'Direct OFT 연결됨 · Route quote API 키 없음')
      } else {
        setBackendStatus('route backend 연결 대기 중')
      }
      if (chainResult.status === 'fulfilled' && chainResult.value.chains.length) {
        const list = chainResult.value.chains
        const registered = chainResult.value.assets || []
        setChainList(list)
        setAssets(registered)
        const installed = installBridgeChains(list.filter(c=>c.family==='evm' || !c.family))
        const extra = metadataResult.status === 'fulfilled' ? metadataResult.value.rows : []
        setRemoteMetadata([...directAssets(registered), ...extra])
        setChainCatalog(installed)
        setChainStatus(`${list.length}개 메인넷 · EVM ${installed.length}개`)
      } else {
        if (metadataResult.status==='fulfilled') setRemoteMetadata(metadataResult.value.rows)
        setChainStatus(`전체 목록 확인 실패 · 저장된 EVM 체인 ${BRIDGE_CHAINS.length}개`)
      }
        if(chainResult.status==='rejected'||!chainResult.value.assets?.length)throw Error('경로 목록 조회 실패')
        return {partial:!!partial,note:partial?'저장 목록 포함':''}
      }
    }
  })

  useEffect(() => {
    try {
      setCustomRpc(window.localStorage.getItem(`bstocker-bridge-rpc:${fromChainKey}`) || '')
    } catch { setCustomRpc('') }
  }, [fromChainKey])

  useEffect(() => {
    try {
      setDestinationCustomRpc(window.localStorage.getItem(`bstocker-bridge-rpc:${toChainKey}`) || '')
    } catch { setDestinationCustomRpc('') }
  }, [toChainKey])

  function updateCustomRpc(value: string, chainKey: BridgeChainKey, destination = false) {
    if (destination) setDestinationCustomRpc(value)
    else setCustomRpc(value)
    try {
      if (value.trim()) window.localStorage.setItem(`bstocker-bridge-rpc:${chainKey}`, value.trim())
      else window.localStorage.removeItem(`bstocker-bridge-rpc:${chainKey}`)
    } catch { /* private browsing can disable storage */ }
    clearQuote()
  }

  useEffect(() => {
    detectedContextRef.current = ''
    setSourceAddress(walletAddress || '')
    if (!customRecipient) setRecipient(walletAddress || '')
    clearQuote()
    setTokenInfo(undefined)
  }, [customRecipient, walletAddress, evm?.provider, evm?.chain])

  useEffect(() => {
    try { window.localStorage.setItem(BRIDGE_HISTORY_KEY, JSON.stringify(transactionHistory)); historyChanged() } catch { /* storage unavailable */ }
  }, [transactionHistory])

  useEffect(() => {
    if (!pendingHistoryKey) return
    const hashes = pendingHistoryKey.split('|')
    void refreshHistoryItems(hashes)
    const timer = window.setInterval(() => { void refreshHistoryItems(hashes) }, 30_000)
    return () => window.clearInterval(timer)
  }, [pendingHistoryKey])

  const quoteRevision = useRef(0)
  const [continued,setContinued]=useState(false)
  function clearQuote() {
    quoteRevision.current++
    setContinued(false)
    setBackendQuote(undefined)
    setDirectQuote(undefined)
    if (status === 'success' || status === 'error' || status === 'quoting') setStatus('idle')
    setStatusMessage('')
  }

  function rememberTransaction(hash: string, tracked = false) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return
    setTransactionHistory(current => {
      const existing = current.find(item => item.hash.toLowerCase() === hash.toLowerCase())
      if (existing) return [existing, ...current.filter(item => item !== existing)]
      return [{
        hash,
        fromChainKey,
        fromChainName: fromChain.name,
        toChainKey,
        toChainName: toChain.name,
        tokenSymbol: tracked ? 'TOKEN' : tokenSymbol || 'TOKEN',
        mode: tracked ? 'tracked' : transferMode,
        tokenAddress: tracked ? undefined : tokenAddress,
        oftAddress: !tracked && transferMode === 'direct' ? oftAddress : undefined,
        amount: amount || '—',
        sender: sourceAddress,
        recipient: resolvedRecipient,
        submittedAt: Date.now(),
        status: 'SUBMITTED',
      }, ...current]
    })
  }

  async function refreshHistoryItems(hashes?: string[]) {
    const targets = (hashes?.length ? hashes : transactionHistory.map(item => item.hash))
      .filter((hash, index, values) => values.indexOf(hash) === index)
      .slice(0, 40)
    if (!targets.length) return
    setHistoryRefreshing(true)
    try {
      const results = await Promise.allSettled(targets.map(async hash => ({
        hash: hash.toLowerCase(),
        value: await fetchBridgeTransactionStatus(hash),
      })))
      const updates = new Map<string, BridgeTransactionStatus>()
      results.forEach(result => { if (result.status === 'fulfilled') updates.set(result.value.hash, result.value.value) })
      if (!updates.size) return
      setTransactionHistory(current => current.map(item => {
        const update = updates.get(item.hash.toLowerCase())
        if (!update) return item
        const sourceEid = update.srcEid && update.srcEid < 30_000 ? update.srcEid + 30_000 : update.srcEid
        const destinationEid = update.dstEid && update.dstEid < 30_000 ? update.dstEid + 30_000 : update.dstEid
        const detectedSource = chainCatalog.find(chain => chain.eid === sourceEid)
        const detectedDestination = chainCatalog.find(chain => chain.eid === destinationEid)
        return {
          ...item,
          fromChainKey: detectedSource?.key || item.fromChainKey,
          fromChainName: detectedSource?.name || item.fromChainName,
          toChainKey: detectedDestination?.key || item.toChainKey,
          toChainName: detectedDestination?.name || item.toChainName,
          status: update.status || item.status,
          statusUpdatedAt: update.updatedAt || item.statusUpdatedAt,
          destinationHash: update.dstTxHash || item.destinationHash,
        }
      }))
    } finally {
      setHistoryRefreshing(false)
    }
  }

  async function discoverRoutes(sourceTokenAddress: string, sourceChain = fromChainKey) {
    if (!isValidBridgeAddress(sourceTokenAddress)) return []
    setStatus('discovering')
    setBackendStatus(`${fromChain.name} → 지원 토큰 경로를 찾는 중…`)
    try {
      const result = await fetchBridgeTokens({ srcChainKey: sourceChain, srcToken: sourceTokenAddress })
      setBackendTokens(result.tokens)
      const destination = result.tokens.find(item => item.chainKey === toChainKey && item.isBridgeable !== false)
      if (destination) {
        setBackendStatus(`${result.tokens.length}개 destination · ${toChain.name} 경로 확인`)
      } else {
        setBackendStatus(`${result.tokens.length}개 destination · ${toChain.name} 경로 없음`)
      }
      return result.tokens
    } catch (cause) {
      setBackendTokens([])
      setBackendStatus('route discovery 실패 · quote에서 다시 확인')
      throw cause
    } finally {
      setStatus(current => current === 'discovering' ? 'idle' : current)
    }
  }

  function applyDiscoveredAsset(result: DiscoveredBridgeAsset) {
    const { info, rows } = result
    verifySource(info)
    verifyTarget(rows[1].innerTokenAddress || rows[1].address,rows[1].address)
    detectedContextRef.current = discoveryKey(info.address, info.oftAddress || '')
    setTokenInfo(info)
    setTokenAddress(info.address)
    setOftAddress(info.oftAddress || '')
    setTokenSymbol(info.symbol)
    setDecimals(String(info.decimals))
    setSelectedAssetGroup(rows[0].group)
    setDiscoveredMetadata(previous => [...rows, ...previous.filter(old => !rows.some(row => row.chainKey === old.chainKey && row.address.toLowerCase() === old.address.toLowerCase()))])
    setAdapterCandidates([])
    setStatus('idle')
    setStatusMessage(info.oftType === 'OFT_ADAPTER'
      ? info.symbol + ' 어댑터 자동 연결 · 토큰과 양쪽 체인 경로 검증 완료'
      : info.symbol + ' OFT 연결 · 양쪽 체인 경로 검증 완료')
  }

  async function handleDetect(_silent = false) {
    const requestId = ++detectRequestRef.current
    const context = currentDiscoveryKey
    const address = tokenAddress.trim()
    clearQuote()
    setTokenInfo(undefined)
    setAdapterCandidates([])
    if (!isValidBridgeAddress(address)) {
      setStatus('idle')
      return
    }
    if (oftAddress.trim() && !isValidBridgeAddress(oftAddress.trim())) {
      setStatus('error')
      setStatusMessage('OFT / Adapter 주소를 올바르게 입력하세요.')
      return
    }
    setStatus('detecting')
    setStatusMessage('토큰과 어댑터를 검색하고 양쪽 체인 경로를 검증하는 중…')
    try {
      if (transferMode === 'route') {
        const info = await readBridgeTokenInfo({ chainKey: fromChainKey, tokenAddress: address,
          owner: isValidBridgeAddress(sourceAddress) ? sourceAddress : undefined, customRpc })
        if (requestId !== detectRequestRef.current || context !== discoveryContextRef.current) return
        detectedContextRef.current = discoveryKey(info.address)
        setTokenInfo(info)
        setTokenAddress(info.address)
        setTokenSymbol(info.symbol)
        setDecimals(String(info.decimals))
        setStatus('idle')
        setStatusMessage(`${info.symbol} 토큰 확인 완료 · Stargate 경로는 견적에서 확인합니다.`)
        return
      }
      const results = await discoverBridgeAsset({ fromChain, toChain, tokenAddress: address,
        owner: isValidBridgeAddress(sourceAddress) ? sourceAddress : undefined,
        oftAddress: isValidBridgeAddress(oftAddress.trim()) ? oftAddress.trim() as Address : undefined,
        customRpc, destinationCustomRpc })
      if (requestId !== detectRequestRef.current || context !== discoveryContextRef.current) return
      if (results.length === 1) applyDiscoveredAsset(results[0])
      else {
        setAdapterCandidates(results)
        setStatus('idle')
        setStatusMessage('연결 가능한 어댑터가 여러 개입니다. 사용할 경로를 선택하세요.')
      }
    } catch (cause) {
      if (requestId !== detectRequestRef.current || context !== discoveryContextRef.current) return
      setStatus('error')
      setStatusMessage(cause instanceof Error ? cause.message : '어댑터 자동 검색에 실패했습니다.')
    }
  }

  useEffect(() => {
    detectRequestRef.current += 1
    setAdapterCandidates([])
    if (directory) return
    if (detectedContextRef.current === currentDiscoveryKey) return
    setTokenInfo(undefined)
    setBackendQuote(undefined)
    setDirectQuote(undefined)
    if (!isValidBridgeAddress(tokenAddress)) { setStatus('idle'); return }
    const timer = window.setTimeout(() => { void handleDetect(true) }, 650)
    return () => { window.clearTimeout(timer); detectRequestRef.current += 1 }
  }, [currentDiscoveryKey,detectAgain,directory,evm?.provider,evm?.chain,customRecipient])

  async function handleTransferMode(nextMode: 'direct' | 'route') {
    if (nextMode === 'route' && !routeApiAvailable) {
      setStatus('error')
      setStatusMessage('Stargate 일반 자산 route 견적은 LayerZero Value Transfer API 키가 필요합니다. OFT 토큰은 Direct OFT로 바로 전송할 수 있습니다.')
      return
    }
    setTransferMode(nextMode)
    clearQuote()
    if (nextMode === 'route' && isValidBridgeAddress(tokenAddress)) {
      try { await discoverRoutes(tokenAddress) } catch { /* the quote action shows the exact backend error */ }
    }
  }

  async function handleQuote() {
    if (!walletAddress) {
      await connect(target)
      return
    }
    if (fromChain.key !== fromChainKey || toChain.key !== toChainKey) {
      setStatus('error')
      setStatusMessage('현재 확인할 수 없는 체인입니다. 출발·도착 체인을 다시 선택하세요.')
      return
    }
    if (fromChainKey === toChainKey) {
      setStatus('error')
      setStatusMessage('출발 체인과 도착 체인은 달라야 합니다.')
      return
    }
    if (!isValidBridgeAddress(tokenAddress) || !isValidBridgeAddress(sourceAddress) || !isValidBridgeAddress(resolvedRecipient)) {
      setStatus('error')
      setStatusMessage('토큰 주소와 지갑 주소를 올바르게 입력하세요.')
      return
    }
    if (!amount.trim()) {
      setStatus('error')
      setStatusMessage('브릿지 수량을 입력하세요.')
      return
    }
    setStatus('quoting')
    setStatusMessage(`${backendLabel}에서 지원 경로와 수수료를 조회하는 중…`)
    const revision = ++quoteRevision.current
    const quoteContext = currentDiscoveryKey
    try {
      if (!oftAddress && transferMode === 'direct') throw new Error('어댑터 자동 검색을 완료하거나 후보를 먼저 선택하세요.')
      const info = await readBridgeTokenInfo({
        chainKey: fromChainKey,
        tokenAddress,
        owner: sourceAddress,
        oftAddress: isValidBridgeAddress(oftAddress) ? oftAddress : undefined,
        customRpc,
      })
      if (revision !== quoteRevision.current || quoteContext !== discoveryContextRef.current) throw new Error('입력이 변경되었습니다. 새 견적을 조회하세요.')
      verifySource(info)
      setTokenInfo(info)
      setTokenAddress(info.address)
      setTokenSymbol(info.symbol)
      setDecimals(String(info.decimals))
      if (!/^\d+(?:\.\d+)?$/.test(amount) || amount.length > 80 || (amount.split('.')[1]?.length || 0) > info.decimals)
        throw Error('토큰 수량과 소수 자릿수를 확인하세요.')
      const amountRaw = parseUnits(amount, info.decimals)
      if (amountRaw <= 0n) throw new Error('브릿지 수량을 입력하세요.')
      const slippageBps = Math.round(Math.max(0, Math.min(50, Number(slippage || 0.5))) * 100)
      const minAmountRaw = amountRaw * BigInt(10_000 - slippageBps) / 10_000n
      if (transferMode === 'direct') {
        if (!info.oftAddress) throw new Error('출발 체인에서 OFT/Adapter 컨트랙트를 찾지 못했습니다. Stargate route 모드로 전환하세요.')
        const direct = await quoteBridgeTransfer({
          fromChain,
          toChain,
          tokenAddress: info.address,
          oftAddress: info.oftAddress,
          sender: sourceAddress,
          recipient: resolvedRecipient,
          amount,
          decimals: info.decimals,
          slippagePercent: Number(slippage || 0),
          gasLimit: Math.max(1, Math.round(Number(gasLimit || 0))),
          lzReceiveEnabled,
          nativeDropEnabled: nativeDropEnabled && lzReceiveEnabled,
          nativeDropAmount,
          customRpc,
          destinationCustomRpc,
        })
        if (revision !== quoteRevision.current || quoteContext !== discoveryContextRef.current) throw new Error('입력이 변경되었습니다. 새 견적을 조회하세요.')
        verifyTarget(direct.destinationToken,direct.destinationOft)
        setDirectQuote(direct)
        setBackendQuote(undefined)
        setBackendStatus('Direct OFT quote 준비됨')
        setStatus('success')
        setStatusMessage('OFT 컨트랙트 quoteSend가 준비되었습니다. 전송 시 연결한 EVM 지갑에서 사용 승인과 전송을 직접 서명합니다.')
        return
      }
      const routes = backendTokens.length ? backendTokens : await discoverRoutes(info.address)
      const dstToken = routes.find(item => item.chainKey === toChainKey && item.isBridgeable !== false) || destinationToken
      if (!dstToken) throw new Error(`${toChain.name}에서 ${info.symbol} Stargate 지원 경로를 찾지 못했습니다.`)
      const nextQuote = await requestBridgeQuote({
        srcChainKey: fromChainKey,
        dstChainKey: toChainKey,
        srcToken: info.address,
        dstToken: dstToken.address,
        srcAddress: sourceAddress,
        dstAddress: resolvedRecipient,
        srcAmount: amountRaw.toString(),
        dstAmountMin: minAmountRaw.toString(),
        slippagePercent: Number(slippage || 0.5),
      })
      if (revision !== quoteRevision.current || quoteContext !== discoveryContextRef.current) throw new Error('입력이 변경되었습니다. 새 견적을 조회하세요.')
      setBackendQuote(nextQuote)
      setDirectQuote(undefined)
      setBackendStatus(`${nextQuote.route} · ${nextQuote.steps.length}단계 서명 준비`)
      setStatus('success')
      setStatusMessage(`Stargate ${nextQuote.route} 견적이 준비되었습니다.`)
    } catch (cause) {
      if (revision !== quoteRevision.current || quoteContext !== discoveryContextRef.current) return
      setBackendQuote(undefined)
      if (transferMode === 'route' && isValidBridgeAddress(oftAddress)) {
        try {
          const direct = await quoteBridgeTransfer({
            fromChain,
            toChain,
            tokenAddress,
            oftAddress,
            sender: sourceAddress,
            recipient: resolvedRecipient,
            amount,
            decimals: Number(decimals),
            slippagePercent: Number(slippage || 0),
            gasLimit: Math.max(1, Math.round(Number(gasLimit || 0))),
            lzReceiveEnabled,
            nativeDropEnabled: nativeDropEnabled && lzReceiveEnabled,
            nativeDropAmount,
            customRpc,
            destinationCustomRpc,
          })
          if (revision !== quoteRevision.current || quoteContext !== discoveryContextRef.current) return
          verifyTarget(direct.destinationToken,direct.destinationOft)
          setDirectQuote(direct)
          setStatus('success')
          setStatusMessage('Stargate 경로가 없어 직접 OFT quote로 전환했습니다.')
          return
        } catch { /* preserve the Stargate error below */ }
      }
      setDirectQuote(undefined)
      setStatus('error')
      setStatusMessage(cause instanceof Error ? cause.message : 'Stargate 견적 생성에 실패했습니다.')
    }
  }

  const cta=useRef<HTMLButtonElement>(null)
  const matching=progress&&progress.from===fromChainKey&&progress.to===toChainKey&&progress.account===walletAddress&&progress.recipient===resolvedRecipient&&progress.amount===amount&&progress.token.toLowerCase()===tokenAddress.toLowerCase()&&progress.adapter.toLowerCase()===oftAddress.toLowerCase()&&progress.mode===transferMode&&progress.slippage===slippage&&progress.receive===lzReceiveEnabled&&progress.gasLimit===gasLimit&&progress.nativeDrop===nativeDropEnabled&&progress.dropAmount===nativeDropAmount
  useEffect(()=>{
    if(!matching||!progress||busy||working||!correctNetwork||!tokenInfo||fromChain.key!==fromChainKey||toChain.key!==toChainKey)return
    let alive=true,running=false,timer:ReturnType<typeof setTimeout>
    const poll=async()=>{
      if(running||!alive||document.hidden)return
      running=true
      clearTimeout(timer)
      try{
        setWaiting('사용 승인 영수증을 확인하고 있습니다.')
        const {client}=await getWorkingBridgePublicClient(fromChainKey,customRpc)
        if(progress.hash){
          const receipt=await client.getTransactionReceipt({hash:progress.hash})
          if(!alive)return
          if(receipt.status!=='success'||receipt.from.toLowerCase()!==progress.account.toLowerCase()||receipt.to?.toLowerCase()!==progress.token.toLowerCase()){
            saveLayerForm();setProgress(undefined);setWaiting('이전 승인을 확인할 수 없어 다음 서명을 중단했습니다.');return
          }
        }
        if(progress.mode==='direct'){
          const updated=await readBridgeTokenInfo({chainKey:fromChainKey,tokenAddress:progress.token,owner:progress.account,oftAddress:progress.adapter as Address,customRpc})
          if(!alive)return
          if(progress.reset?updated.allowanceRaw!==0n:updated.allowanceRaw<parseUnits(progress.amount,updated.decimals))throw Error('승인 확인 중')
        }else if(!progress.hash)throw Error('거래 확인 필요')
        if(!alive)return
        saveLayerForm();setProgress(undefined);setWaiting('');setContinued(!progress.reset)
        void handleQuote().then(()=>cta.current?.scrollIntoView({block:'center'}))
      }catch{
        if(alive){setWaiting('승인 결과 대기 중 · 이미 서명했다면 다시 제출하지 마세요.');timer=setTimeout(()=>void poll(),6500)}
      }finally{running=false}
    }
    void poll()
    const stop=onWalletReturn(()=>void poll())
    return ()=>{alive=false;clearTimeout(timer);stop()}
  },[matching,progress,busy,working,correctNetwork,tokenInfo,fromChain.key,toChain.key,customRpc])

  async function handleSend() {
    if (!quote || !isValidBridgeAddress(sourceAddress) || !isValidBridgeAddress(resolvedRecipient)) return
    if (connectionTest() || !evm || !correctNetwork || !APP_CONFIG.enableMainnetBridge || working || signing) {
      setStatus('error')
      setStatusMessage('메인넷 전송은 안전 잠금 상태입니다. 경로·수수료·서명 단계는 확인할 수 있으며, 운영 전송은 별도 활성화가 필요합니다.')
      return
    }
    if(matching||!isValidBridgeAddress(tokenAddress))return
    const onApproval:ApprovalStep|undefined=androidBrowser()?(reset,hash)=>{
      const draft:LayerForm={expected:selectedTarget,from:fromChainKey,to:toChainKey,account:sourceAddress,recipient:resolvedRecipient,token:tokenAddress,adapter:oftAddress,amount,mode:transferMode,slippage,gasLimit,receive:lzReceiveEnabled,nativeDrop:nativeDropEnabled,dropAmount:nativeDropAmount,time:Date.now(),reset,hash}
      saveLayerForm(draft)
      setProgress(draft)
    }:undefined
    setSigning(true)
    setDirectQuote(undefined)
    setBackendQuote(undefined)
    setStatus('sending')
    setStatusMessage('출발 지갑에서 브릿지 서명 단계를 순서대로 확인하세요…')
    try {
      if (backendQuote) {
        const hashes = await sendStargateBackendTransfer({ fromChain, sender: sourceAddress, quote: backendQuote, provider: evm.provider,onApproval })
        if(!hashes.length){setStatus('idle');setStatusMessage('승인 제출 · 확인 후 수수료를 다시 조회합니다.');return}
        const lastHash = hashes[hashes.length - 1]
        setTxHash(lastHash)
        rememberTransaction(lastHash)
        setStatus('success')
        setStatusMessage('Stargate 출발 트랜잭션이 제출되었습니다. 상태 추적에서 진행 상황을 확인하세요.')
      } else if (directQuote && isValidBridgeAddress(tokenAddress) && isValidBridgeAddress(oftAddress)) {
        verifyTarget(directQuote.destinationToken,directQuote.destinationOft)
        const hash = await sendBridgeTransfer({
          fromChain,
          toChain,
          tokenAddress,
          oftAddress,
          sender: sourceAddress,
          recipient: resolvedRecipient,
          amount,
          decimals: Number(decimals),
          slippagePercent: Number(slippage || 0),
          gasLimit: Math.max(1, Math.round(Number(gasLimit || 0))),
          lzReceiveEnabled,
          nativeDropEnabled: nativeDropEnabled && lzReceiveEnabled,
          nativeDropAmount,
          customRpc,
          destinationCustomRpc,
        }, directQuote, evm.provider,onApproval)
        if(!hash){setStatus('idle');setStatusMessage('승인 제출 · 확인 후 수수료를 다시 조회합니다.');return}
        setTxHash(hash)
        rememberTransaction(hash)
        setStatus('success')
        setStatusMessage('출발 체인 OFT 트랜잭션이 제출되었습니다.')
      }
    } catch (cause) {
      setStatus('error')
      if((cause as any)?.code===4001||/user rejected|user denied/i.test(String(cause))){saveLayerForm();setProgress(undefined)}
      setStatusMessage(cause instanceof Error ? cause.message : '브릿지 전송에 실패했습니다.')
    } finally {
      setSigning(false)
    }
  }

  function handleManualAddressSelect() {
    const address = metadataSearch.trim()
    if (!isValidBridgeAddress(address)) return
    detectRequestRef.current += 1
    setTokenAddress(address)
    setTokenSymbol('TOKEN')
    setOftAddress('')
    setSelectedAssetGroup(`custom:${address.toLowerCase()}`)
    setTokenInfo(undefined)
    setBackendTokens([])
    setAssetPickerTarget(null)
    setAssetFinderOpen(false)
    clearQuote()
  }

  function handleAssetSelect(asset: BridgeMetadataRow, target: 'source' | 'destination' = assetPickerTarget || 'source') {
    if (target === 'destination') {
      if (asset.group !== selectedAssetGroup) return
      const destinationChain = chainCatalog.find(chain => chain.key === asset.chainKey)
      if (!destinationChain || destinationChain.key === fromChainKey) return
      setToChainKey(destinationChain.key)
      setAssetPickerTarget(null)
      setAssetFinderOpen(false)
      clearQuote()
      return
    }
    detectRequestRef.current += 1
    const isDeployment = asset.source !== 'local'
    const sourceChain = chainCatalog.find(chain => chain.key === asset.chainKey)
    if (isDeployment && !sourceChain) return
    if (sourceChain) setFromChainKey(sourceChain.key)
    setTokenAddress(isDeployment ? asset.innerTokenAddress || asset.address : asset.address)
    setOftAddress(isDeployment ? asset.address : '')
    setTokenSymbol(asset.symbol)
    setManualOverride(false)
    setSelectedAssetGroup(asset.group)
    setTokenInfo(undefined)
    setBackendTokens([])
    if (asset.localDecimals != null) setDecimals(String(asset.localDecimals))
    const destination = relatedBridgeDeployments(allMetadata, asset)
      .find(row => row.chainKey !== asset.chainKey && chainCatalog.some(chain => chain.key === row.chainKey))
    if (destination) setToChainKey(destination.chainKey as BridgeChainKey)
    setAssetFinderOpen(false)
    setAssetPickerTarget(null)
    clearQuote()
  }

  function handleChainSelect(chain: BridgeChainConfig) {
    const target = chainPickerTarget || 'destination'
    setChainPickerTarget(null)
    setChainSearch('')
    if (target === 'destination') {
      if (chain.key === fromChainKey) return
      setToChainKey(chain.key)
      clearQuote()
      setStatusMessage(chain.rpcUrls.length
        ? `${chain.name} 도착 체인을 선택했습니다.`
        : `${chain.name}을 선택했습니다. 견적 검증에는 Advanced Settings의 목적지 RPC가 필요합니다.`)
      return
    }
    if (chain.key === toChainKey) return
    const matchingDeployment = allMetadata.find(row => row.group === selectedAssetGroup && row.chainKey === chain.key)
    if (matchingDeployment) {
      handleAssetSelect(matchingDeployment, 'source')
      return
    }
    setFromChainKey(chain.key)
    detectRequestRef.current += 1
    setTokenAddress('')
    setTokenSymbol('')
    setOftAddress('')
    setSelectedAssetGroup('')
    setTokenInfo(undefined)
    setBackendTokens([])
    clearQuote()
    setStatusMessage(`${chain.name} 출발 체인을 선택했습니다. 이 체인의 토큰 또는 OFT 주소를 검색하세요.`)
  }

  function handleSwap() {
    const destinationDeployment = allMetadata.find(row => row.group === selectedAssetGroup && row.chainKey === toChainKey)
    if (destinationDeployment) {
      handleAssetSelect(destinationDeployment, 'source')
      return
    }
    clearQuote()
    const nextFrom = toChainKey
    setToChainKey(fromChainKey)
    setFromChainKey(nextFrom)
    setCustomRpc(destinationCustomRpc)
    setDestinationCustomRpc(customRpc)
    if (directQuote?.destinationOft) {
      setTokenAddress(directQuote.destinationOft)
      setOftAddress(directQuote.destinationOft)
      setTokenInfo(undefined)
    } else if (tokenAddress) {
      setTokenAddress('')
      setTokenSymbol('')
      setOftAddress('')
      setSelectedAssetGroup('')
      setTokenInfo(undefined)
      setBackendTokens([])
      setStatusMessage('체인을 뒤집었습니다. 새 출발 체인의 토큰을 검색하세요.')
    }
  }

  function handleTrack() {
    if (!/^0x[0-9a-fA-F]{64}$/.test(trackingHash.trim())) {
      setStatus('error')
      setStatusMessage('64자리 트랜잭션 해시를 입력하세요.')
      return
    }
    rememberTransaction(trackingHash.trim(),true)
    void refreshHistoryItems([trackingHash.trim()])
    setStatus('success')
    setStatusMessage('LayerZero Scan 상태를 조회하고 전송 내역에 저장했습니다.')
  }

  function freshForm() {
    setManualOverride(false)
    detectRequestRef.current++
    detectedContextRef.current = ''
    clearQuote()
    setTxHash('')
    setAmount('')
    setCustomRecipient(false)
    setRecipient(walletAddress || '')
    setNativeDropEnabled(false)
    setNativeDropAmount('')
    setLzReceiveEnabled(true)
    setGasLimit('80000')
    setSlippage('0.5')
    setAdapterCandidates([])
    setBackendTokens([])
    setTokenInfo(undefined)
    setAdvancedOpen(false)
    setAssetPickerTarget(null)
    setChainPickerTarget(null)
    setStatus('idle')
  }
  function applyShortcut(r: Shortcut) {
    const route = resolveLayer(r, [...BRIDGE_METADATA,...remoteMetadata])
    if (!route?.token) return '출발 토큰의 주소를 하나로 확인할 수 없습니다. 토큰을 직접 선택하세요.'
    if (![route.from,route.to].every(k=>chainCatalog.some(c=>c.key===k)))
      return '저장된 체인이 현재 목록에 없습니다. 다른 경로를 선택하세요.'
    if (!checkLayerSelection(route,getBridgeChain(route.from),getBridgeChain(route.to)))
      return '선택한 체인의 ID가 현재 목록과 다릅니다. 경로를 다시 확인하세요.'
    if (route.mode === 'route' && !routeApiAvailable) return '이 경로의 Stargate 견적 API가 연결되어 있지 않습니다.'
    freshForm()
    setExpected(route.receiveToken ? route : undefined)
    setDirectory(undefined)
    setFromChainKey(route.from)
    setToChainKey(route.to)
    setTransferMode(route.mode || 'direct')
    setTokenAddress(route.token)
    setTokenSymbol(route.symbol)
    setOftAddress(route.adapter || '')
    const row = allMetadata.find(a=>a.chainKey===route.from && a.address.toLowerCase()===route.adapter?.toLowerCase())
    setSelectedAssetGroup(row?.group || 'custom:'+route.token.toLowerCase())
    setDetectAgain(n=>n+1)
    requestAnimationFrame(()=>amountRef.current?.scrollIntoView({block:'nearest'}))
  }
  const directoryDisabled = busy || !!working || !!progress
  const advancedChanged = !!(manualOverride || customRecipient || customRpc || destinationCustomRpc || slippage!=='0.5' ||
    gasLimit!=='80000' || !lzReceiveEnabled || nativeDropEnabled || transferMode!=='direct')
  function openDirectory(first?:boolean, key='solana') {
    if (directoryDisabled) return
    const from=first===true ? key : fromChainKey
    const to=first===false ? key : toChainKey
    const token=from===fromChainKey && tokenAddress ? matchedToken(assets,from,to,tokenAddress) : undefined
    freshForm()
    setDirectory({from,to,token})
  }
  const otherChains = chainList.filter(c=>c.family && c.family!=='evm')
    .sort((a,b)=>Number(b.key==='solana')-Number(a.key==='solana'))
  const externalResults=useMemo(()=>{
    if (!assetPickerTarget) return []
    const query=metadataSearch.trim().toLowerCase()
    const names=new Map(chainList.map(c=>[c.key,layerTerms(c)]))
    const keys=new Set(pickerResults.map(a=>a.chainKey+':'+(a.innerTokenAddress || a.address).toLowerCase()))
    return assets.filter(a=>(!filterKey || filterKey===a.chain) && !keys.has(a.chain+':'+a.address.toLowerCase()) &&
      (!query || [a.symbol,a.name,a.address,names.get(a.chain)].join(' ').toLowerCase().includes(query)))
      .sort((a,b)=>Number(b.symbol.toLowerCase()===query)-Number(a.symbol.toLowerCase()===query) ||
        Number(b.chain===fromChainKey)-Number(a.chain===fromChainKey))
  },[assetPickerTarget,metadataSearch,chainList,pickerResults,assets,filterKey,fromChainKey])
  const showUnknown=useUnverified()
  const metadataIdentity=(a:BridgeMetadataRow|LayerAsset)=>{
    const key='chain' in a?a.chain:a.chainKey
    const chain=chainKey(chainList.find(n=>n.key===key))
    return identify({chain,address:'chain' in a?(a.native?'native':a.address):a.innerTokenAddress||a.address})
  }
  const orderedAssets=useMemo(()=>{
    const query=metadataSearch.trim().toLowerCase()
    return [...pickerResults,...externalResults].filter(t=>showUnknown||metadataIdentity(t).kind!=='unknown').sort((a,b)=>{
      const score=(t:BridgeMetadataRow|LayerAsset)=>Number(t.symbol.toLowerCase()===query)*8 +
        Number(('chain' in t?t.chain:t.chainKey)===fromChainKey)*4 + Number('native' in t && t.native)*2+
        Number('confidence' in t && t.confidence==='onchain-verified')
      return rank[metadataIdentity(a).kind]-rank[metadataIdentity(b).kind]||score(b)-score(a)
    })
  },[metadataSearch,fromChainKey,pickerResults,externalResults,showUnknown,chainList])
  function chooseListedToken(a:LayerAsset) {
    if(directoryDisabled)return
    freshForm()
    const to=assets.some(t=>t.mesh===a.mesh && t.chain!==a.chain && t.chain===toChainKey) ? toChainKey : ''
    setDirectory({from:a.chain,to,token:assetId(a)})
  }
  const moreChains=otherChains.filter(c=>layerTerms(c).includes(chainSearch.trim().toLowerCase()))
  const solanaSearch='solana sol 솔라나 30168'
  const filters=Array.from(new Set([fromChainKey,'ethereum','bsc','arbitrum','base','hyperliquid','optimism','polygon']))
    .map(key=>chainCatalog.find(c=>c.key===key)).filter((c): c is BridgeChainConfig=>!!c)

  function editQuantity(value: string) {
    setAmount(value)
    clearQuote()
  }
  const selectedInfo = tokenInfo && tokenInfo.address.toLowerCase() === tokenAddress.toLowerCase() &&
    sourceAddress === walletAddress && fromChain.key === fromChainKey ? tokenInfo : undefined
  async function layerBalance() {
    if (!walletAddress || !selectedInfo) throw Error('출발 토큰을 확인하세요.')
    const { client } = await getWorkingBridgePublicClient(fromChainKey, customRpc)
    const [funds, shared] = await Promise.all([
      evmFunds(client, fromChain.chainId, walletAddress, selectedInfo.address, selectedInfo.decimals),
      transferMode === 'direct' && selectedInfo.oftAddress ?
        client.readContract({ address: selectedInfo.oftAddress, abi: oftAbi, functionName: 'sharedDecimals' }) :
        selectedInfo.decimals,
    ])
    return { ...funds, precision: Math.min(Number(shared), funds.decimals) }
  }
  const destinationAmount = backendQuote
    ? displayRawAmount(backendQuote.dstAmount, destinationDecimals)
    : directQuote?.minAmountUi || '0.00'
  const minimumAmount = backendQuote
    ? displayRawAmount(backendQuote.dstAmountMin, destinationDecimals)
    : directQuote?.minAmountUi || '—'
  const quoteFee = backendQuote?.feeUsd ? `$${backendQuote.feeUsd}` : directQuote ? `${formatUnits(directQuote.nativeFee, 18)} ${fromChain.nativeSymbol}` : '—'
  useWalletTarget(directory ? undefined : target,busy)
  const canSendCurrentQuote = !connectionTest() && APP_CONFIG.enableMainnetBridge && Boolean(quote)

  return (
    <>
      <div className="protocol-tools">
        <h2>LayerZero 브릿지</h2>
        {!directory && <div className="layer-tools">
          <button type="button" disabled={directoryDisabled || !chainList.length} onClick={()=>openDirectory()}>전체 경로</button>
          <button type="button" id="advanced-trigger" aria-controls="layer-advanced" aria-expanded={advancedOpen}
            className={'advanced-toggle'+(advancedChanged?' changed':'')} onClick={()=>setAdvancedOpen(v=>!v)}>
            고급 설정 <span>{advancedOpen?'열림 ⌃':advancedChanged?'변경됨 ⌄':'닫힘 ⌄'}</span>
          </button>
        </div>}
      </div>
        {advancedOpen && <section className="bridge-advanced-drawer" id="layer-advanced" aria-label="고급 설정">
          <div className="bridge-section-title">
          <span>고급 설정 · 열림</span>
          <small>입력 즉시 적용 · 접어도 유지</small>
          </div>
          <div className="bridge-advanced-grid">
          <div>
          <label htmlFor="bridge-token-address">출발 토큰 주소</label>
          <div className="bridge-input-action compact">
          <input id="bridge-token-address" aria-label="브릿지 토큰 주소" value={tokenAddress} onChange={event => { detectRequestRef.current += 1; setTokenAddress(event.target.value); setManualOverride(true); setOftAddress(''); setTokenInfo(undefined); setBackendTokens([]); clearQuote() }} placeholder="0x…" />
          <button type="button" onClick={() => { void handleDetect() }} disabled={busy}>확인</button>
          </div>
          </div>
          <div>
          <label htmlFor="bridge-oft-address">OFT / 어댑터 주소 (선택)</label>
          <input id="bridge-oft-address" value={oftAddress} onChange={event => { detectRequestRef.current += 1; setOftAddress(event.target.value); setManualOverride(true); setTokenInfo(undefined); clearQuote() }} placeholder="0x…" />
          </div>
          <div>
          <label htmlFor="bridge-source-address">출발 지갑 (연결된 계정)</label>
          <input id="bridge-source-address" value={sourceAddress} readOnly placeholder="0x…" />
          </div>
          <div>
          <label htmlFor="bridge-recipient-address">수신 주소</label>
          <input id="bridge-recipient-address" value={recipient} onChange={event => { setRecipient(event.target.value); setCustomRecipient(true); clearQuote() }} placeholder="0x…" />
          </div>
          <div>
          <label htmlFor="bridge-custom-rpc">출발 RPC · {fromChain.shortName}</label>
          <input id="bridge-custom-rpc" value={customRpc} onChange={event => updateCustomRpc(event.target.value, fromChainKey)} placeholder={fromChain.rpcUrl || 'https://…'} />
          </div>
          <div>
          <label htmlFor="bridge-destination-rpc">도착 RPC · {toChain.shortName}</label>
          <input id="bridge-destination-rpc" value={destinationCustomRpc} onChange={event => updateCustomRpc(event.target.value, toChainKey, true)} placeholder={toChain.rpcUrl || 'https://…'} />
          </div>
          <div>
          <label htmlFor="bridge-decimals">소수 자릿수</label>
          <input id="bridge-decimals" type="number" min="0" max="36" value={decimals} onChange={event => { setDecimals(event.target.value); setManualOverride(true); clearQuote() }} />
          </div>
          <div>
          <label htmlFor="bridge-slippage">슬리피지 %</label>
          <input id="bridge-slippage" type="number" min="0" max="50" step="0.1" value={slippage} onChange={event => { setSlippage(event.target.value); clearQuote() }} />
          </div>
          <div>
          <label htmlFor="bridge-gas-limit">도착 가스 한도</label>
          <input id="bridge-gas-limit" type="number" min="1" value={gasLimit} onChange={event => { setGasLimit(event.target.value); clearQuote() }} />
          </div>
          </div>
          <div className="bridge-advanced-toggles">
          <label>
          <input type="checkbox" checked={lzReceiveEnabled} onChange={event => { setLzReceiveEnabled(event.target.checked); clearQuote() }} /> 도착 가스 설정</label>
          <label>
          <input type="checkbox" checked={nativeDropEnabled} onChange={event => { setNativeDropEnabled(event.target.checked); clearQuote() }} /> 도착 체인 가스 전달</label>{nativeDropEnabled && <input aria-label="목적지 네이티브 가스 드롭" value={nativeDropAmount} onChange={event => { setNativeDropAmount(event.target.value); clearQuote() }} placeholder={`0.001 ${toChain.nativeSymbol}`} />}</div>
          <button className="close-advanced" type="button" onClick={()=>{setAdvancedOpen(false);document.getElementById('advanced-trigger')?.focus()}}>설정 접기 ⌃</button>
        </section>}
        <RecentRoutes current="layerzero" request={request} openRoute={openRoute}
          disabled={busy || !!working || !!progress} apply={applyShortcut}
          waiting={!catalogReady && !!request && (!request.token || request.mode === 'route' ||
            ![request.from,request.to].every(key=>chainCatalog.some(c=>c.key===key)))}/>
        {sync}
        {directory ? <LayerDirectory selection={directory} setSelection={setDirectory} chains={chainList}
          assets={assets} loading={!catalogReady} disabled={busy||!!working} close={()=>setDirectory(undefined)}
          direct={r=>openRoute(r)}/> : <>

        <section className="bridge-transfer-stack">
          <div className="bridge-transfer-card">
            <div className="bridge-card-topline"><span className={'bridge-connection-state' + (correctNetwork ? ' online' : '')}><i />{correctNetwork ? '연결됨' : walletAddress ? '체인 전환 필요' : '연결 대기'}</span><button type="button" className="bridge-chain-open" onClick={() => { setChainSearch(''); setChainPickerTarget('source') }}>출발 · {fromChain.shortName} · eid {fromChain.eid} ⌄</button></div>
            <button type="button" className="bridge-token-selector" onClick={() => { setMetadataSearch(''); setFilterKey(''); setAssetPickerTarget('source') }}><Mark token={tokenSymbol} chain={fromChain.key}/><span className="bridge-token-copy"><strong>{tokenSymbol || '토큰 선택'}</strong><small>{fromChain.name}</small></span><span className="bridge-token-chevron">⌄</span></button>
            {tokenAddress&&<Provenance prefix="출발" asset={{chain:'evm:'+fromChain.chainId,address:tokenAddress}}/>}
            <div className="bridge-amount-row">
              <input ref={amountRef} aria-label="출발 수량" type="text" inputMode="decimal" autoComplete="off"
                value={amount} disabled={signing || !!matching}
                onChange={event => editQuantity(event.target.value.trim().replace(',', '.'))} placeholder="0.00" />
            </div>
            <BalanceAmount scope={[currentDiscoveryKey, txHash, pendingHistoryKey, selectedInfo?.decimals, evm?.chain].join('|')}
              owner={walletAddress} assetKey={fromChainKey + ':' + tokenAddress.toLowerCase()} symbol={selectedInfo?.symbol || tokenSymbol} amount={amount}
              onChange={editQuantity} disabled={busy || !!working || !!matching} read={selectedInfo ? layerBalance : undefined}/>
          </div>

          <button type="button" className="bridge-swap-button bridge-swap-overlay" onClick={handleSwap} aria-label="출발 도착 체인 바꾸기">⇅</button>

          <div className="bridge-transfer-card destination">
            <div className="bridge-card-topline"><span>도착</span><label className="bridge-custom-toggle"><span>수신 주소 지정</span><input type="checkbox" checked={customRecipient} onChange={event => { setCustomRecipient(event.target.checked); clearQuote() }} /><i /></label></div>
            <button type="button" className="bridge-token-selector" onClick={() => { setChainSearch(''); setChainPickerTarget('destination') }}><Mark token={destinationSymbol} chain={toChain.key}/><span className="bridge-token-copy"><strong>{destinationLabel}</strong><small>{toChain.name} · eid {toChain.eid}</small></span><span className="bridge-token-chevron">⌄</span></button>
            <Provenance prefix="도착" asset={{chain:'evm:'+toChain.chainId,address:directQuote?.destinationToken||selectedTarget?.receiveToken||destinationToken?.address||detectedDestination?.innerTokenAddress||detectedDestination?.address||''}}/>
            <div className="bridge-amount-row"><input aria-label="도착 예상 수량" readOnly value={destinationAmount} placeholder="0.00" /><span className="bridge-output-note">예상 수령</span></div>
            <div className="bridge-balance-row"><span>최소 수령 {minimumAmount} {destinationSymbol}</span><span>{backendQuote ? 'Quote ready' : '—'}</span></div>
            {customRecipient && <input className="bridge-recipient-inline" aria-label="커스텀 수신 주소" value={recipient} onChange={event => { setRecipient(event.target.value); clearQuote() }} placeholder="0x… 수신 주소" />}
          </div>
        </section>

        {!walletAddress || !correctNetwork ? <button type="button" className="bridge-primary-cta" onClick={()=>void connect(target)} disabled={busy || !!working}>
          {walletAddress?fromChain.name+' 네트워크로 전환':'출발 지갑 연결'}
        </button> : <button ref={cta} type="button" className="bridge-primary-cta" onClick={quote ? handleSend : handleQuote} disabled={busy || !!working || !!matching || (Boolean(quote) && !canSendCurrentQuote)}>
          {busy ? status==='sending'?'지갑에서 서명 확인 중…':'조회 중…' : matching?'승인 결과 확인 중':quote ? (canSendCurrentQuote ? (androidBrowser()&&directQuote?.approvalRequired&&tokenInfo&&tokenInfo.allowanceRaw<directQuote.sendParam.amountLD?tokenInfo.allowanceRaw>0n?'기존 승인 초기화 서명':'1 / 2 · '+amount+' '+tokenSymbol+' 사용 승인':(continued?'2 / 2 · ':'')+(tokenSymbol || '토큰')+' 브릿지 전송 서명') : '전송 잠금') : '경로·수수료 조회'}
        </button>}
        {progress&&!signing&&<div className="bridge-status-message" role="status">{matching?waiting||'기존 승인 확인 중':'기존 승인과 계정 또는 입력이 달라 이어가기를 중지했습니다.'} <button type="button" disabled={busy} onClick={()=>{saveLayerForm();setWaiting('');setProgress(undefined);clearQuote()}}>이어가기 닫기</button></div>}
        {statusMessage && <div className={`bridge-status-message ${status === 'error' ? 'error' : status === 'sending' || status === 'quoting' || status === 'detecting' || status === 'discovering' ? 'pending' : ''}`}>{statusMessage}</div>}

        {adapterCandidates.length > 1 && <section className="bridge-route-summary" aria-label="어댑터 후보 선택">
          <strong>사용할 어댑터를 선택하세요</strong>
          {adapterCandidates.map(candidate => <button type="button" className="bridge-quick-route" key={candidate.info.oftAddress}
            disabled={busy} onClick={() => {
              clearQuote()
              try { applyDiscoveredAsset(candidate) }
              catch (e) { setStatus('error'); setStatusMessage(e instanceof Error ? e.message : '경로를 확인하세요.') }
            }}>
            <span>{candidate.info.symbol} · {fromChain.name} → {toChain.name}<br />{candidate.info.oftAddress}<br />수령 토큰: {candidate.rows[1].innerTokenAddress}</span>
          </button>)}
        </section>}

        <section className="bridge-route-summary">
          <div className="bridge-route-summary-head"><div><span className="section-label">전송 검토</span><strong>{backendQuote?.route || (directQuote ? 'Direct OFT' : '토큰과 수량을 선택하세요')}</strong></div><span className="bridge-backend-badge">{backendLabel}</span></div>
          <div className="bridge-route-metrics"><div><span>경로</span><strong>{backendQuote?.route || (directQuote ? 'OFT' : '—')}</strong></div><div><span>수수료</span><strong>{quoteFee}</strong></div><div><span>예상 시간</span><strong>{routeTime(backendQuote?.durationSeconds)}</strong></div><div><span>서명 단계</span><strong>{backendQuote ? `${backendQuote.steps.length} sign` : '—'}</strong></div></div>
          {backendQuote && <details className="bridge-quote-details"><summary>견적 상세</summary><code>{JSON.stringify({ id: backendQuote.id, src: backendQuote.srcAmount, dst: backendQuote.dstAmount, dstMin: backendQuote.dstAmountMin, route: backendQuote.route, steps: backendQuote.steps.map(step => ({ type: step.type, description: step.description, chainKey: step.chainKey, to: step.transaction?.to })) }, null, 2)}</code></details>}
          {txHash && <div className="bridge-tx-success">출발 트랜잭션 <a href={layerZeroScanUrl(txHash)} target="_blank" rel="noreferrer">{shortAddress(txHash)} · LayerZero Scan ↗</a></div>}
        </section>



        <section className="bridge-finder-panel">
          <div className="bridge-finder-heading"><div><span className="section-label">LAYERZERO OFT FINDER</span><strong>Supported routes</strong><p>기본은 OFT 컨트랙트 직접 실행이며, 일반 Stargate 지원 자산은 route API를 보조로 사용합니다.</p></div><div className="bridge-finder-tabs"><button type="button" className={transferMode === 'direct' ? 'active' : ''} onClick={() => { void handleTransferMode('direct') }}>Direct OFT</button><button type="button" className={transferMode === 'route' ? 'active' : ''} onClick={() => { void handleTransferMode('route') }} disabled={!routeApiAvailable}>Stargate Route</button></div></div>
          <div className="bridge-finder-meta"><span>{metadataStatus}</span><span>{chainStatus}</span><span>{backendStatus}</span><button type="button" onClick={() => setAssetFinderOpen(value => !value)}>{assetFinderOpen ? 'Hide assets' : 'Find asset'}</button></div>
          {assetFinderOpen && <div className="bridge-finder-search"><input aria-label="브릿지 자산 검색" value={metadataSearch} onChange={event => setMetadataSearch(event.target.value)} placeholder="심볼, 이름 또는 0x 컨트랙트 주소" /><div className="bridge-metadata-results">{metadataResults.length ? metadataResults.map(asset => { const supported = chainCatalog.some(chain => chain.key === asset.chainKey); return <button type="button" className="bridge-metadata-item" key={`${asset.chainKey}:${asset.address}:${asset.innerTokenAddress || ''}`} onClick={() => handleAssetSelect(asset)} disabled={!supported}><span><Mark token={asset.symbol} chain={asset.chainKey}/><strong>{asset.symbol}</strong><small>{asset.name} · {asset.chainKey} · {asset.type}</small></span><code>{shortAddress(asset.address)}</code><em>{supported ? (asset.source === 'activity' ? 'activity' : asset.source === 'metadata' ? 'deployment' : 'custom') : 'unsupported chain'}</em></button> }) : <div className="bridge-empty">{metadataSearch.trim() ? '메타데이터 결과가 없습니다. 컨트랙트 주소라면 자동 감지를 사용할 수 있습니다.' : '토큰 심볼·이름·컨트랙트 주소를 검색하세요.'}</div>}</div></div>}
        </section>

        </>}
        <BridgeHistoryPanel onRefresh={() => refreshHistoryItems()} />

        <section className="bridge-tracker-panel"><div className="bridge-section-title"><span>TRANSACTION STATUS</span><small>LayerZero Scan · 기존 tx도 내역에 저장</small></div><div className="bridge-input-action"><input aria-label="LayerZero 트랜잭션 해시" value={trackingHash} onChange={event => setTrackingHash(event.target.value)} placeholder="0x transaction hash" /><button type="button" onClick={handleTrack}>조회 및 저장</button></div>{trackingHash && /^0x[0-9a-fA-F]{64}$/.test(trackingHash) && <a className="bridge-scan-link" href={layerZeroScanUrl(trackingHash)} target="_blank" rel="noreferrer">Open LayerZero Scan ↗</a>}</section>

        {!APP_CONFIG.enableMainnetBridge && <div className="bridge-lock-note"><strong>MAINNET WRITE LOCKED</strong><span>메인넷 전송 잠금이 켜져 있습니다.</span></div>}
      {chainPickerTarget && <div className="bridge-picker-backdrop" role="presentation"
        onMouseDown={e=>{if(e.target===e.currentTarget)setChainPickerTarget(null)}}>
        <section className="bridge-asset-picker bridge-chain-picker" role="dialog" aria-modal="true"
          aria-label={chainPickerTarget==='source'?'출발 체인 선택':'도착 체인 선택'}
          onKeyDown={e=>{if(e.key==='Escape')setChainPickerTarget(null)}}>
          <div className="bridge-picker-head"><strong>{chainPickerTarget==='source'?'출발':'도착'} 체인 선택</strong>
            <button type="button" aria-label="체인 선택 닫기" onClick={()=>setChainPickerTarget(null)}>×</button></div>
          <input autoFocus aria-label="체인 검색" value={chainSearch} onChange={e=>setChainSearch(e.target.value)}
            placeholder="체인 이름, 티커 또는 EID 검색"/>
          <div className="bridge-picker-list">
            {moreChains.map(chain=><button type="button" className="bridge-picker-item" key={chain.key} disabled={directoryDisabled}
              onClick={()=>openDirectory(chainPickerTarget==='source',chain.key)}>
              <Mark chain={chain.key}/><span><strong>{chain.name}</strong><small>{chain.nativeSymbol} · EID {chain.eid}</small></span>
              <em>{progress?'기존 승인 확인 중':'외부 경로 ↗'}</em></button>)}
            {chainResults.map(chain => <button type="button" className="bridge-picker-item" key={chain.key}
              onClick={()=>handleChainSelect(chain)}>
              <Mark chain={chain.key}/><span><strong>{chain.name}</strong><small>{chain.shortName} · EID {chain.eid}</small></span>
              {!chain.rpcUrls.length && <em>RPC 필요</em>}</button>)}
            {!moreChains.length && !chainResults.length && <div className="bridge-empty">검색 결과가 없습니다.</div>}
          </div>
        </section>
      </div>}
      {assetPickerTarget && <div className="bridge-picker-backdrop" role="presentation"
        onMouseDown={e=>{if(e.target===e.currentTarget)setAssetPickerTarget(null)}}>
        <section className="bridge-asset-picker" role="dialog" aria-modal="true" aria-label="출발 토큰 선택"
          onKeyDown={e=>{if(e.key==='Escape')setAssetPickerTarget(null)}}>
          <div className="bridge-picker-head"><strong>출발 토큰 선택</strong>
            <button type="button" aria-label="토큰 선택 닫기" onClick={()=>setAssetPickerTarget(null)}>×</button></div>
          <input autoFocus aria-label="토큰 선택 검색" value={metadataSearch} onChange={e=>setMetadataSearch(e.target.value)}
            placeholder="토큰, 체인 또는 컨트랙트 주소 검색"/>
          <div className="asset-filter"><span>공식 발행 우선</span><Visibility disabled={directoryDisabled}/></div>
          <div className="asset-filters" aria-label="체인별 토큰">
            <button type="button" aria-pressed={!filterKey} onClick={()=>setFilterKey('')}>전체</button>
            <button type="button" aria-label="Solana 출발 토큰" title="Solana" disabled={directoryDisabled || !otherChains.some(c=>c.key==='solana')} onClick={()=>openDirectory(true)}><Mark chain="Solana"/></button>
            {filters.map(c=><button type="button" key={c.key} title={c.name} aria-label={c.name}
              aria-pressed={filterKey===c.key} onClick={()=>setFilterKey(c.key)}><Mark chain={c.key}/></button>)}
          </div>
          <div className="bridge-picker-list">
            {!filterKey && metadataSearch.trim() && solanaSearch.includes(metadataSearch.trim().toLowerCase()) &&
              <button type="button" className="bridge-picker-item" disabled={directoryDisabled || !otherChains.some(c=>c.key==='solana')} onClick={()=>openDirectory(true)}>
                <Mark chain="Solana"/><span><strong>Solana</strong><small>SOL · 출발 토큰 선택</small></span><em>Stargate ↗</em>
              </button>}
            {orderedAssets.slice(0,assetLimit).map(a=>'chain' in a ?
              <button type="button" className="bridge-picker-item" key={a.chain+assetId(a)} disabled={directoryDisabled}
                onClick={()=>chooseListedToken(a)}>
                {metadataIdentity(a).kind!=='unknown'&&<Mark token={a.symbol} chain={a.chain}/>}
                <span><strong>{a.symbol}</strong> <Badge info={metadataIdentity(a)}/><small>{chainList.find(c=>c.key===a.chain)?.name} · {a.name}</small></span>
                <code>{a.native?'네이티브':shortAddress(a.address)}</code>
              </button> : <button type="button" className="bridge-picker-item" key={[a.group,a.chainKey,a.address].join(':')}
              onClick={()=>handleAssetSelect(a,assetPickerTarget)}>
              {metadataIdentity(a).kind!=='unknown'&&<Mark token={a.symbol} chain={a.chainKey}/>}
              <span><strong>{a.symbol}</strong> <Badge info={metadataIdentity(a)}/><small>{getBridgeChain(a.chainKey).name} · {a.name}</small></span>
              <code>{shortAddress(a.innerTokenAddress || a.address)}</code>
            </button>)}
            {orderedAssets.length>assetLimit && <button type="button" className="bridge-picker-manual" onClick={()=>setAssetLimit(n=>n+60)}>더 보기 · {assetLimit} / {orderedAssets.length}</button>}
            {!orderedAssets.length && !(metadataSearch.trim() && !filterKey && solanaSearch.includes(metadataSearch.trim().toLowerCase())) &&
              <div className="bridge-empty">검색 결과가 없습니다. 다른 체인이나 토큰을 선택하세요.</div>}
          </div>
          {isValidBridgeAddress(metadataSearch.trim()) && <button type="button" className="bridge-picker-detect" onClick={handleManualAddressSelect}>이 컨트랙트 주소 자동 감지</button>}
          <button type="button" className="bridge-picker-manual" onClick={()=>{setAssetPickerTarget(null);setAdvancedOpen(true)}}>고급 설정에서 직접 입력</button>
        </section>
      </div>}
    </>
  )
}
