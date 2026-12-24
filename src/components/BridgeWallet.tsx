import { walletBrand, walletImage, walletLetters, walletLogo } from '../lib/walletLogos'
import { siteRelayId } from '../lib/siteWallet'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { getWallets } from '@wallet-standard/app'
import { getAddress, toHex, type Address } from 'viem'
import { BRIDGE_CHAINS } from '../bridge'
import { getRabbyExtension, walletErrorMessage, type WalletProvider } from '../lib/wallet'
import { solanaWallets, registeredSolana, jupiterAccount, type Jupiter } from '../lib/zetaWallets'
import {
  androidBrowser,
  samsungInternet,
  cancelMobilePair,
  disconnectMobile, mobileSolApp, mobileSolana, solApps, type SolApp,
  mobilePrompt,
  mobileRabby,
  onMobilePrompt,
  restoreMobileRabby,
  onWalletReturn,
  wakeRelay,
  type MobilePrompt,
} from '../lib/ccipMobile'

import { browserLink, publicPage, chromeMobile, choice, choiceKey, cleanName, mwaName, registerAndroidWallets, remember, solAppChoice, solId,
  watchInjected, type Family, type Injection } from '../lib/walletChoice'

type Connection = { provider: WalletProvider; address: Address; chain: number }
export type EvmTarget = {
  id: number
  name: string
  add?: () => Promise<{
    nativeCurrency: { name: string; symbol: string; decimals: number }
    rpcUrls: string[]
    blockExplorerUrls?: string[]
  }>
}
export const connectionTest = () => new URLSearchParams(location.search).get('walletTest') === '1'
async function readConnection(provider: WalletProvider): Promise<Connection | undefined> {
  const [accounts, network] = await Promise.all([
    provider.request({ method: 'eth_accounts' }),
    provider.request({ method: 'eth_chainId' }),
  ])
  if (!Array.isArray(accounts) || !accounts[0] || !Number.isSafeInteger(Number(network)) || Number(network) <= 0)
    return
  return { provider, address: getAddress(accounts[0]), chain: Number(network) }
}
async function selectNetwork(provider: WalletProvider, target: EvmTarget) {
  const chainId = toHex(target.id)
  const switchNetwork = () => provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] })
  try {
    await switchNetwork()
  } catch (error) {
    if ((error as { code?: number }).code !== 4902 || !target.add) throw error
    const params = await target.add()
    if (!params.rpcUrls.length) throw Error('이 체인의 RPC 정보를 확인할 수 없습니다.')
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{ chainId, chainName: target.name, ...params }],
    })
    await switchNetwork()
  }
}
type WalletScope = { target?: EvmTarget; disabled: boolean }
function useConnections() {
  const [scope, setScope] = useState<WalletScope>()
  const [evm, setEvm] = useState<Connection>()
  const [wallet, setWallet] = useState<Jupiter>()
  const [jupiter, setJupiter] = useState<string>()
  const [working, setWorking] = useState('')
  const [error, setError] = useState('')
  const [prompt, setPrompt] = useState<MobilePrompt>()
  const [signing, setSigning] = useState(false)
  const connecting = useRef(false)
  const revision = useRef(0)
  useEffect(() => {
    const sync = () => setPrompt(mobilePrompt())
    sync()
    return onMobilePrompt(sync)
  }, [])
  const [injections, setInjections] = useState<Injection[]>([])
  const [available, setAvailable] = useState<Jupiter[]>([])
  const [notice, setNotice] = useState('')
  const busyFamily = useRef<Family | undefined>(undefined)
  const evmName = evm?.provider.isRabby ? 'Rabby' :
    cleanName(evm?.provider.bridgeName || injections.find(i => i.provider === evm?.provider)?.label || 'EVM 지갑')
  const solName = wallet?.name === mwaName ? 'Solana 앱' : cleanName(wallet?.name || 'Solana 지갑')
  useEffect(() => watchInjected(setInjections), [])
  useEffect(() => {
    const selected = choice('evm')
    if (!selected?.startsWith('injected:') || evm || busyFamily.current === 'evm') return
    const matches = injections.filter(i => i.id === selected)
    if (matches.length !== 1) return
    let alive = true
    void readConnection(matches[0].provider).then(next => {
      if (alive && next && choice('evm') === selected && busyFamily.current !== 'evm') setEvm(prev => prev ?? next)
    }).catch(() => {})
    return () => { alive = false }
  }, [injections, evm])
  useEffect(() => {
    let alive = true, running = false
    const wallets = getWallets()
    const detect = () => {
      const list = solanaWallets()
      setAvailable(list)
      const chosen = choice('solana')
      const matches = list.filter(w => chosen === null ? w.name === 'Jupiter' : solId(w) === chosen)
      const preferred = matches.length === 1 ? matches[0] : undefined
      setWallet(prev => {
        if (prev && list.includes(prev)) return prev
        return busyFamily.current !== 'solana' && preferred && jupiterAccount(preferred) ? preferred : undefined
      })
    }
    const added = wallets.on('register', detect), removed = wallets.on('unregister', detect)
    detect()
    async function restore() {
      const id = choice('evm')
      if (id === null || id === 'rabby') {
        const ext = await getRabbyExtension()
        const active = ext && (await readConnection(ext).catch(() => undefined))
        if (active) return active
      }
      if (siteRelayId && androidBrowser() && (id === null || id === 'app:Rabby')) {
        const p = await restoreMobileRabby()
        if (p) return readConnection(p)
      }
      if (siteRelayId && (id === 'reown' || (id === null && Object.keys(localStorage).some(k => k.startsWith('@appkit') || k.includes('appkit:'))))) {
        const { restoreReownWallet } = await import('../lib/reown')
        const previous = await restoreReownWallet()
        if (previous) return readConnection(previous)
      }
    }
    const silentAttempt = new WeakSet<Jupiter>()
    const restoreSol = async () => {
      if (busyFamily.current === 'solana') return
      const id = choice('solana')
      if (id === 'off') return
      const app = id === null ? 'Jupiter' : solAppChoice(id)
      if (siteRelayId && androidBrowser() && app) await mobileSolana(app, false)
      if (id?.startsWith('standard:')) {
        if (id === 'standard:' + mwaName) await registerAndroidWallets()
        const matches = solanaWallets().filter(w => solId(w) === id)
        if (matches.length === 1 && !matches[0].accounts.length && alive && choice('solana') === id && !busyFamily.current && !silentAttempt.has(matches[0])) {
          silentAttempt.add(matches[0])
          await matches[0].features['standard:connect'].connect({ silent: true })
        }
      }
    }
    let retry: ReturnType<typeof setTimeout> | undefined
    async function recover(attempt = 0) {
      if (!alive || running) return
      running = true
      const revisionAtStart = revision.current, before = choice('evm')
      try {
        if (siteRelayId && androidBrowser()) void wakeRelay().catch(() => {})
        await Promise.allSettled([
          restoreSol().finally(() => { if (alive) detect() }),
          (async () => {
            if (busyFamily.current === 'evm' || before === 'off') return
            const next = await restore()
            if (alive && revisionAtStart === revision.current && choice('evm') === before && next) {
              setEvm(prev => prev ?? next)
            }
          })(),
        ])
      } finally {
        running = false
        if (alive && siteRelayId && androidBrowser() && attempt < 3 &&
          Object.keys(localStorage).some(k => k.startsWith('bridge:ccip:android:') && k.endsWith(':pairing'))) {
          retry = setTimeout(() => void recover(attempt + 1), [750, 2000, 4500][attempt])
        }
      }
    }
    const changed = (e: StorageEvent) => {
      if (e.key === choiceKey('evm')) { revision.current++; setEvm(undefined) }
      else if (e.key === choiceKey('solana')) { setWallet(undefined); setJupiter(undefined) }
      else return
      if (e.newValue !== 'off') void recover()
    }
    window.addEventListener('storage', changed)
    void recover()
    const stop = onWalletReturn(() => {
      clearTimeout(retry)
      void recover()
    })
    return () => {
      alive = false
      clearTimeout(retry)
      window.removeEventListener('storage', changed)
      stop()
      revision.current++
      added()
      removed()
    }
  }, [])
  useEffect(() => {
    const sync = () => setJupiter(wallet && registeredSolana(wallet) ? jupiterAccount(wallet)?.address : undefined)
    sync()
    const off = wallet?.features['standard:events'].on('change', sync)
    const wake = onWalletReturn(sync)
    return () => {
      wake()
      off?.()
    }
  }, [wallet])
  useEffect(() => {
    const provider = evm?.provider
    if (!provider) return
    let current = true,
      serial = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    const clear = () => {
      clearTimeout(retry)
      serial++
      if (current) setEvm((prev) => (prev?.provider === provider ? undefined : prev))
    }
    const sync = async (attempt = 0) => {
      const id = ++serial
      clearTimeout(retry)
      const next = await readConnection(provider).catch(() => null)
      if (!current || serial !== id || connecting.current) return
      if (!next && attempt < 3) {
        retry = setTimeout(() => void sync(attempt + 1), [350, 1000, 2400][attempt])
        return
      }
      if (next === null) {
        setError('지갑 응답을 기다리고 있습니다. 앱에서 브라우저로 돌아오면 다시 확인합니다.')
        return
      }
      setError((prev) => (prev.startsWith('지갑 응답을 기다리고') ? '' : prev))
      setEvm((prev) =>
        prev?.provider !== provider || (prev.address === next?.address && prev.chain === next?.chain)
          ? prev
          : next,
      )
    }
    const wake = () => {
      if (!document.hidden) void sync()
    }
    const changed = () => void sync()
    const accounts = (value: unknown) => (Array.isArray(value) && !value.length ? clear() : changed())
    provider.on?.('accountsChanged', accounts)
    provider.on?.('chainChanged', changed)
    provider.on?.('disconnect', clear)
    const off = onWalletReturn(wake)
    return () => {
      current = false
      clearTimeout(retry)
      provider.removeListener?.('accountsChanged', accounts)
      provider.removeListener?.('chainChanged', changed)
      provider.removeListener?.('disconnect', clear)
      off()
    }
  }, [evm?.provider])
  async function run(family: Family, label: string, fn: () => Promise<void>) {
    if (connecting.current || signing || mobilePrompt() || scope?.disabled) return
    connecting.current = true
    busyFamily.current = family
    if (family === 'evm') revision.current++
    setWorking(label)
    setError('')
    setNotice('')
    try {
      await fn()
    } catch (cause) {
      const message = walletErrorMessage(cause)
      const rejected = (cause as { code?: number })?.code === 4001 || /user (rejected|denied|cancelled)/i.test(message)
      setError(rejected ? '지갑에서 요청을 취소했습니다. 원하면 다시 연결하세요.' : message)
    } finally {
      connecting.current = false
      busyFamily.current = undefined
      setWorking('')
    }
  }
  function connect(target?: EvmTarget, selected?: Injection | 'reown') {
    return run('evm', 'EVM 연결 확인 중', async () => {
      let p = evm?.provider
      if (!p && siteRelayId && selected === 'reown') {
        const { connectReownWallet } = await import('../lib/reown')
        p = await connectReownWallet({ forceFresh: true })
      } else if (!p && typeof selected === 'object') {
        p = selected.provider
      } else if (!p) {
        if (samsungInternet() && siteRelayId) p = injections.find(i=>i.provider.isRabby)?.provider
        else p = await getRabbyExtension()
        if (!p && androidBrowser() && siteRelayId) {
          remember('evm', 'app:Rabby')
          p = await mobileRabby(target?.id ?? 1)
        }
        if (!p) throw Error('Rabby를 찾지 못했습니다. 지갑 선택에서 감지된 지갑을 고르거나 지갑 앱의 내장 브라우저를 사용하세요.')
      }
      if (!p) throw Error('EVM 지갑을 확인하세요.')
      if (p !== evm?.provider && !p.bridgeReown) await p.request({ method: 'eth_requestAccounts' })
      const previous = await readConnection(p)
      if (!previous) throw Error('EVM 계정 연결을 확인하세요.')
      const id = p.bridgeReown ? 'reown' : p.bridgeMobile ? 'app:Rabby' :
        selected && selected !== 'reown' ? selected.id : p.isRabby ? 'rabby' : choice('evm')
      if (id) remember('evm', id)
      setEvm(previous)
      if (target && previous.chain !== target.id) {
        if (p.bridgeMobile) {
          const next = await mobileRabby(target.id, true, previous.address)
          if (!next) throw Error('선택한 체인 연결을 확인하세요.')
          p = next
        } else {
          try {
            await selectNetwork(p, target)
          } catch (cause) {
            setEvm(await readConnection(p).catch(() => undefined))
            throw cause
          }
        }
      }
      const next = await readConnection(p)
      if (!next || (target && next.chain !== target.id) || next.address !== previous.address) {
        setEvm(undefined)
        throw Error('계정 또는 체인이 바뀌었습니다. 지갑에서 선택한 계정을 확인하세요.')
      }
      setEvm(next)
    })
  }
  function connectSolana(selected?: Jupiter | SolApp) {
    return run('solana', 'Solana 연결 확인 중', async () => {
      let w = typeof selected === 'object' ? selected :
        selected ? undefined : solanaWallets().find(x => x.name === 'Jupiter')
      if (!w && androidBrowser() && siteRelayId) {
        const app = typeof selected === 'string' ? selected : 'Jupiter'
        remember('solana', 'app:' + app)
        w = await mobileSolana(app)
      }
      if (!w || !registeredSolana(w)) throw Error('지갑을 찾지 못했습니다. Solana 지갑 선택에서 다른 연결 방법을 확인하세요.')
      await w.features['standard:connect'].connect()
      const account = jupiterAccount(w)
      if (!registeredSolana(w) || !account) throw Error('Solana 메인넷 계정 또는 v0 전송 서명을 지원하지 않는 지갑입니다.')
      remember('solana', solId(w))
      setWallet(w)
      setJupiter(account.address)
    })
  }
  function disconnect(family: Family) {
    return run(family, '지갑 연결 해제 중', async () => {
      remember(family, 'off')
      let end: Promise<unknown> | undefined
      if (family === 'evm') {
        const p = evm?.provider
        setEvm(undefined)
        if (p?.bridgeMobile) end = disconnectMobile('Rabby')
        else if (p?.bridgeReown) end = import('../lib/reown').then(m => m.resetReownWallet())
        else if (p) end = Promise.resolve().then(() => p.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] }))
      } else {
        const app = mobileSolApp(wallet)
        setWallet(undefined)
        setJupiter(undefined)
        end = app ? disconnectMobile(app) : Promise.resolve().then(() => wallet?.features['standard:disconnect']?.disconnect())
      }
      const name = family === 'evm' ? 'EVM' : 'Solana'
      setNotice(name + ' 연결을 해제했습니다. 기존 토큰 사용 승인은 유지됩니다.')
      if (!end) return
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([end, new Promise((_, reject) => { timer = setTimeout(reject, 5000) })])
      } catch {
        setNotice(name + ' 연결을 이 사이트에서 해제했습니다. 지갑 앱에 남은 권한은 앱에서 확인하세요.')
      } finally {
        clearTimeout(timer)
      }
    })
  }
  return { evm, evmName, solName, wallet, jupiter, connect, connectSolana, disconnect, injections, available,
    working, error, notice, prompt, signing, setSigning, scope, setScope }
}
const WalletContext = createContext<ReturnType<typeof useConnections> | null>(null)
export function useBridgeWallet() {
  const value = useContext(WalletContext)
  if (!value) throw Error('공통 지갑을 불러오지 못했습니다.')
  return value
}
export function BridgeWalletProvider({ children }: { children: ReactNode }) {
  const session = useConnections()
  const { prompt } = session
  return (
    <WalletContext.Provider value={session}>
      {children}
      {prompt && (
        <div className="wallet-overlay">
          <section role="dialog" aria-modal="true" aria-label="지갑 앱 열기" className="wallet-modal">
            <h2>
              <WalletIcon name={prompt.app} family={prompt.app==='Rabby'?'evm':'solana'} />
              {prompt.app} 앱에서 {prompt.pairing ? '연결 승인' : '서명 확인'}
            </h2>
            <p>{prompt.pairing ? '앱이 열리지 않으면 아래 버튼을 누르세요. 연결을 승인한 뒤 이 탭으로 돌아오세요.' :
              '앱에서 서명 내용을 확인한 뒤 이 탭으로 돌아오세요.'}</p>
            <a className="bridge-primary-cta" href={prompt.href} rel="noreferrer">
              {prompt.app} 앱 열기
            </a>
            <a href={prompt.scheme} rel="noreferrer">
              기본 앱 링크로 열기
            </a>
            {prompt.pairing ? (
              <button onClick={cancelMobilePair}>연결 취소</button>
            ) : (
              <small>이미 서명했다면 다시 제출하지 마세요.</small>
            )}
          </section>
        </div>
      )}
    </WalletContext.Provider>
  )
}
// Only the target changes between tools. Keep the wallet panel and connection sessions mounted.
export function useWalletTarget(target: EvmTarget | undefined, disabled: boolean) {
  const { setScope } = useBridgeWallet()
  const latest = useRef(target)
  useLayoutEffect(() => { latest.current=target })
  const id=target?.id, name=target?.name, canAdd=!!target?.add
  useLayoutEffect(() => {
    const add = async () => {
      const current = latest.current
      if (!current?.add || current.id !== id) throw Error('선택한 네트워크를 다시 확인하세요.')
      return current.add()
    }
    const value:WalletScope = {
      target: id && name ? {id,name,add:canAdd ? add : undefined} : undefined,
      disabled,
    }
    setScope(value)
    return () => setScope(previous => previous===value?undefined:previous)
  },[setScope,id,name,canAdd,disabled])
}
function WalletIcon({name, icon, family='evm', online=false}:{name:string; icon?:string; family?:Family; online?:boolean}) {
  const [failed, setFailed] = useState<string[]>([])
  const src = [walletLogo(name), walletImage(icon)].find(url => url && !failed.includes(url))
  const brand = walletBrand(name)
  const kind = brand==='rabby' || brand==='jupiter' ? brand : family==='solana' ? 'sol' : 'other'
  return <span className={'wallet-icon '+kind+(online?' online':'')} aria-hidden="true">
    {src ? <img src={src} alt="" width="36" height="36" onError={()=>setFailed(old=>[...old,src])}/> :
      <span className="wallet-initials">{walletLetters(name)}</span>}
  </span>
}
function WalletBrowser() {
  const [result, setResult] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(publicPage())
      setResult('주소를 복사했습니다. 지갑 앱의 브라우저에 붙여넣으세요.')
    } catch {
      setResult(publicPage())
    }
  }
  return <>
    <small>지갑 앱의 브라우저에서 이 주소를 열고 감지된 지갑을 선택하세요. 연결과 기록은 브라우저별로 관리됩니다.</small>
    <button className="wallet-catalog" type="button" onClick={()=>void copy()}>지갑 브라우저용 주소 복사</button>
    {result && <small role="status">{result}</small>}
  </>
}
export function WalletBar() {
  const { evm, evmName, solName, working, error, notice, connect, connectSolana, disconnect, injections,
    available, wallet, jupiter, prompt, signing, scope } = useBridgeWallet()
  const [details,setDetails] = useState(false)
  const [open,setOpen] = useState<Family>()
  const target = scope?.target
  const switchNeeded = evm && target && evm.chain !== target.id
  const chain = evm && (evm.chain === target?.id ? target.name :
    BRIDGE_CHAINS.find(n=>n.chainId===evm.chain)?.name || '체인 '+evm.chain)
  const locked = !scope || scope.disabled || !!working || !!prompt || signing
  const android = androidBrowser() && !!siteRelayId
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  const standards = available.filter(w => !mobileSolApp(w) && w.name !== 'Jupiter' && (w.name !== mwaName || chromeMobile()))
  useEffect(() => { if (!evm && !jupiter) setDetails(false) },[evm,jupiter])
  useEffect(() => {
    if (!open) return
    if (open === 'solana') void registerAndroidWallets()
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(undefined) }
    window.addEventListener('keydown',close)
    return () => window.removeEventListener('keydown',close)
  },[open])
  const choose = (action: () => Promise<void>) => {
    setOpen(undefined)
    setDetails(false)
    void action()
  }
  function line(family: Family) {
    const eth = family === 'evm'
    const network = eth ? 'EVM' : 'Solana'
    const address = eth ? evm?.address : jupiter
    const name = eth ? (evm ? evmName : 'Rabby') : (jupiter ? solName : 'Jupiter')
    const expanded = open === family
    const detected = eth ? injections.some(i => i.provider.isRabby) : available.some(w => w.name === 'Jupiter')
    const icon = eth ? injections.find(i=>i.provider===evm?.provider)?.icon : wallet?.icon
    const pickerOnly = !android && !detected
    const defaultConnect = () => eth ? connect(target) : connectSolana()
    const label = eth ? (android ? 'Rabby 앱 연결' : 'Rabby 연결') :
      (android ? 'Jupiter 앱 연결' : 'Jupiter Wallet 연결')
    return <>
      <div className="wallet-line">
        <WalletIcon name={name} icon={icon} family={family} online={!!address}/>
        <div className="wallet-label">
          <button type="button" className="wallet-options" aria-label={network+' 지갑 선택'}
            aria-expanded={expanded} aria-controls={expanded ? family+'-options' : undefined}
            onClick={()=>setOpen(expanded ? undefined : family)}>
            <b>{name==='Jupiter'?'Jupiter Wallet':name}</b><span aria-hidden="true">{expanded?'⌃':'⌄'}</span>
            <small>{eth && chain ? chain : network}{!address && ' · 지갑 선택'}</small>
          </button>
        </div>
        {address ? <>
          <button type="button" className="wallet-address" aria-expanded={details} onClick={()=>setDetails(!details)}>
            {address.slice(0,6)+'…'+address.slice(-4)}
          </button>
          <button type="button" className="wallet-disconnect" aria-label={network+' 연결 해제'} disabled={locked}
            onClick={()=>choose(()=>disconnect(family))}>해제</button>
        </> : <button type="button" className="wallet-connect" disabled={locked}
          onClick={()=>pickerOnly ? setOpen(expanded ? undefined : family) : choose(defaultConnect)}>
            {pickerOnly ? expanded ? '선택 닫기' : '지갑 선택' : label}
          </button>}
        {eth && switchNeeded && target && <button type="button" className="wallet-connect" disabled={locked}
          onClick={()=>choose(()=>connect(target))}>{target.name} 전환</button>}
      </div>
      {expanded && <div className="wallet-extra wallet-picker" id={family+'-options'}>
        {address ? <>
          <p>{name} · {eth ? chain : network}<code>{address}</code></p>
          <small>다른 지갑으로 변경하려면 현재 연결을 해제하세요. 기존 토큰 사용 승인은 유지됩니다.</small>
          <button type="button" disabled={locked} onClick={()=>choose(()=>disconnect(family))}>{name} 연결 해제</button>
        </> : <>
          <strong>{network} 지갑 선택</strong>
          {!pickerOnly && <button type="button" disabled={locked} onClick={()=>choose(defaultConnect)}>
            <WalletIcon name={name} family={family}/>{label}
          </button>}
          {eth ? <>
            {injections.filter(i=>!i.provider.isRabby).map((i,index)=>
              <button key={i.id+index} type="button" disabled={locked} onClick={()=>choose(()=>connect(target,i))}>
                <WalletIcon name={i.label} icon={i.icon}/>{i.label}<small>브라우저</small>
              </button>)}
            {siteRelayId && <button type="button" className="wallet-catalog" disabled={locked} onClick={()=>choose(()=>connect(target,'reown'))}>
              <WalletIcon name="WalletConnect"/>WalletConnect<small>다른 EVM 지갑</small>
            </button>}
            {!android && !injections.length && <small>{mobile ? 'Rabby 또는 MetaMask 등 지갑 앱의 브라우저에서 이 페이지를 여세요.' : 'Rabby, MetaMask 등 EVM 지갑 확장 프로그램을 활성화한 다음 다시 열어주세요.'}</small>}
          </> : <>
            {standards.map((w,i)=>
              <button key={w.name+i} type="button" disabled={locked} onClick={()=>choose(()=>connectSolana(w))}>
                <WalletIcon name={w.name} icon={w.icon} family="solana"/>
                {w.name===mwaName ? 'Android 지갑 선택' : cleanName(w.name)}
                <small>{w.name===mwaName ? 'MWA' : '브라우저'}</small>
              </button>)}
            {android && <>
              <small>WalletConnect · 앱에서 연결을 승인한 뒤 이 탭으로 돌아오세요. Solana 메인넷 서명이 지원돼야 합니다.</small>
              {solApps.filter(app=>app!=='Jupiter').map(app=>
                <button type="button" key={app} disabled={locked} onClick={()=>choose(()=>connectSolana(app))}>
                  <WalletIcon name={app} family="solana"/>{app}
                </button>)}
            </>}
            {mobile && !locked && <>
              <small>지갑 앱의 브라우저에서 열기</small>
              {(['Phantom','Solflare'] as const).map(app=>
                <a key={app} href={browserLink(app)} rel="noreferrer noopener">
                  <WalletIcon name={app} family="solana"/>{app}
                </a>)}
            </>}
            {!mobile && <small>Solana 메인넷과 v0 전송 서명을 지원하는 Wallet Standard 지갑이 표시됩니다.</small>}
          </>}
          {mobile && !locked && <WalletBrowser />}
        </>}
      </div>}
    </>
  }
  return (
    <section className="bridge-wallets" aria-label="연결 지갑">
      {line('evm')}
      {line('solana')}
      {details && <div className="wallet-full">
        {evm && <p>{evmName} · {chain}<code>{evm.address}</code></p>}
        {jupiter && <p>{solName} · Solana<code>{jupiter}</code></p>}
      </div>}
      {working ? <p role="status">{working}</p> : notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
