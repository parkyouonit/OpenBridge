import { siteRelayId } from './siteWallet'
import type SignClient from '@walletconnect/sign-client'
import { getWallets } from '@wallet-standard/app'
import type { WalletAccount } from '@wallet-standard/base'
import { Buffer } from 'buffer'
import bs58 from 'bs58'
import { checkMobilePayer } from './whMobile'
import { getAddress, isAddressEqual, toHex, keccak256, encodeAbiParameters } from 'viem'
import type { WalletProvider } from './wallet'
import { solMainnet, type Jupiter } from './zetaWallets'
type Session = ReturnType<SignClient['session']['get']>
// Fixed schemes and Android package names from the WalletConnect Explorer.
const links = {
  Rabby: ['rabby', 'walletconnect', 'com.debank.rabbymobile', 'rabby.io'],
  Jupiter: ['jupiter', 'wc', 'ag.jup.jupiter.android', 'jup.ag'],
  'Trust Wallet': ['trust', 'wc', 'com.wallet.crypto.trustapp', 'trustwallet.com'],
  SafePal: ['safepalwallet', 'wc', 'io.safepal.wallet', 'safepal.com', 'safepal.io'],
  TokenPocket: ['tpoutside', 'wc', 'vip.mytokenpocket', 'tokenpocket.pro'],
  Exodus: ['exodus', 'wc', 'exodusmovement.exodus', 'exodus.com'],
} as const
type App = keyof typeof links
export type SolApp = Exclude<App, 'Rabby'>
export const solApps = Object.keys(links).filter((app): app is SolApp => app !== 'Rabby')
export type MobilePrompt = { app: App; href: string; scheme: string; pairing: boolean }
export const androidBrowser = () => /Android/i.test(navigator.userAgent)
export const samsungInternet = () => androidBrowser() && /SamsungBrowser\//i.test(navigator.userAgent)
const solChain = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const prefix = 'bridge:ccip:android:'
const listeners = new Set<() => void>()
let pending: MobilePrompt | undefined
let rejectPair: (() => void) | undefined
export function cancelMobilePair() {
  rejectPair?.()
}
export function mobilePrompt() {
  return pending
}
export function onMobilePrompt(f: () => void) {
  listeners.add(f)
  return () => {
    listeners.delete(f)
  }
}
function show(value?: MobilePrompt) {
  pending = value
  listeners.forEach((f) => f())
}
export function appLink(app: App, uri?: string): MobilePrompt {
  if (uri && !/^wc:[a-f0-9]{64}@2\?/i.test(uri)) throw Error('WalletConnect 페어링 링크 확인 불가')
  const [scheme, host, pkg] = links[app]
  const path = uri ? host + '?uri=' + encodeURIComponent(uri) : ''
  return {
    app,
    href: 'intent://' + path + '#Intent;scheme=' + scheme + ';package=' + pkg + ';end',
    scheme: scheme + '://' + path,
    pairing: !!uri,
  }
}
async function timed<T>(p: Promise<T>, ms: number, reason: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(reason)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
let connection: Promise<SignClient> | undefined
let opening: Promise<void> | undefined
// Resume only the existing relay. Never replay a signing request.
export async function wakeRelay() {
  if (!connection || typeof document === 'undefined' || document.hidden || navigator.onLine === false) return
  const relay = (await connection).core?.relayer
  if (!relay || relay.connected) return
  return (opening ??= timed(relay.transportOpen(), 12000, '지갑 앱과 통신을 복구하는 중입니다.').finally(() => {
    opening = undefined
  }))
}
export function onWalletReturn(fn: () => void) {
  const wake = () => {
    if (!document.hidden) fn()
  }
  const events = ['pageshow', 'focus', 'online']
  events.forEach((k) => window.addEventListener(k, wake))
  document.addEventListener('visibilitychange', wake)
  return () => {
    events.forEach((k) => window.removeEventListener(k, wake))
    document.removeEventListener('visibilitychange', wake)
  }
}
function client() {
  if (!connection)
    connection = (async () => {
      const id = siteRelayId.trim()
      if (!id) throw Error('이 사이트를 지갑 앱의 브라우저에서 열고 지갑을 선택하세요.')
      const { default: Client } = await import('@walletconnect/sign-client')
      return timed(
        Client.init({
          projectId: id,
          customStoragePrefix: 'bridge-ccip-mobile-v1',
          name: 'Bridge Mobile',
          logger: 'silent',
          metadata: { name: 'OpenBridge', description: 'LayerZero · CCIP · 랩·언랩', url: location.origin, icons: [location.origin + '/icon.svg'] },
        }),
        18000,
        'WalletConnect 중계 서버에 연결하지 못했습니다.',
      )
    })().catch((e) => {
      connection = undefined
      throw e
    })
  return connection
}
function readSession(c: SignClient, topic: string) {
  try {
    return c.session.get(topic)
  } catch {
    return undefined
  }
}
export function mobileAccount(s: Session | undefined, app: App, chain: string) {
  if (!s || !Number.isFinite(s.expiry) || s.expiry <= Date.now() / 1000) return
  const d = s.peer.metadata
  let host = ''
  try {
    const u = new URL(d.url)
    if (u.protocol !== 'https:') return
    host = u.hostname.toLowerCase()
  } catch {
    return
  }
  const [, , , ...domains] = links[app]
  const normalized = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  if (!domains.some(domain => host === domain || host.endsWith('.' + domain)) ||
      !d.name || !normalized(d.name).includes(normalized(app))) return
  const ns = s.namespaces[chain] || s.namespaces[chain.split(':')[0]]
  if (
    !ns ||
    !Array.isArray(ns.methods) || !Array.isArray(ns.accounts) ||
    !(app === 'Rabby'
      ? ns.methods.includes('eth_sendTransaction')
      : ns.methods.some((m) => m === 'solana_signTransaction' || m === 'solana_signAndSendTransaction'))
  )
    return
  const found = ns.accounts.find((a) => a.startsWith(chain + ':'))?.slice(chain.length + 1)
  if (!found) return
  try {
    if (app === 'Rabby') return { address: getAddress(found), methods: ns.methods }
    if (bs58.decode(found).length === 32) return { address: found, methods: ns.methods }
  } catch {
    return
  }
}
type Binding = { client: SignClient; topic: string; chain: string }
const epoch = new Map<App, number>()
const savedKey = (app: App, chain: string) => prefix + app + ':' + chain
const lastChainKey = prefix + 'lastEvmChain'
const savedChains = () =>
  Object.keys(localStorage)
    .filter((k) => k.startsWith(prefix + 'Rabby:eip155:'))
    .map((k) => Number(k.split(':')[5]))
    .filter((n) => Number.isSafeInteger(n) && n > 0)
export function permittedRabbySession(session: Session | undefined, chain: string, expected?: string) {
  const value = mobileAccount(session, 'Rabby', chain)
  return value && (!expected || value.address.toLowerCase() === expected.toLowerCase())
}
async function bind(
  app: App,
  chain: string,
  interactive: boolean,
  expected?: string,
): Promise<Binding | undefined> {
  const at = epoch.get(app)
  const valid = () => {
    if (epoch.get(app) !== at) throw Error('지갑 연결이 해제됐습니다.')
  }
  const key = savedKey(app, chain),
    saved = localStorage.getItem(key)
  const pendingKey = key + ':pairing'
  const pairTopic = localStorage.getItem(pendingKey)
  const reusable = app === 'Rabby' && expected ? savedChains() : []
  if (!interactive && !saved && !pairTopic && !reusable.length) return
  const c = await client()
  if (interactive) await wakeRelay()
  valid()
  function allowed(session: Session | undefined) {
    return app === 'Rabby' ? permittedRabbySession(session, chain, expected) : !!mobileAccount(session, app, chain)
  }
  if (saved && allowed(readSession(c, saved))) return { client: c, topic: saved, chain }
  if (saved && !mobileAccount(readSession(c, saved), app, chain)) localStorage.removeItem(key)
  for (const id of reusable) {
    const topic = localStorage.getItem(savedKey('Rabby', 'eip155:' + id))
    if (topic && allowed(readSession(c, topic))) {
      localStorage.setItem(key, topic)
      return { client: c, topic, chain }
    }
  }
  if (pairTopic) {
    const recovered = c.session.getAll().find((s) => s.pairingTopic === pairTopic && allowed(s))
    if (recovered) {
      localStorage.setItem(key, recovered.topic)
      localStorage.removeItem(pendingKey)
      return { client: c, topic: recovered.topic, chain }
    }
  }
  if (!interactive) return
  // Only the initial, user-initiated pairing can launch an app. Restores, chain
  // changes and transaction prompts never navigate the browser on their own.
  const direct = !expected && (app === 'Rabby' || app === 'Jupiter') && samsungInternet()
  const name = chain.split(':')[0]
  const methods = app === 'Rabby' ? ['eth_sendTransaction'] : ['solana_signTransaction']
  const req = await timed(
    c.connect({
      requiredNamespaces: {
        [name]: { chains: [chain], methods, events: app === 'Rabby' ? ['chainChanged', 'accountsChanged'] : [] },
      },
      optionalNamespaces:
        app !== 'Rabby'
          ? {
              solana: { chains: [chain], methods: ['solana_signAndSendTransaction'], events: ['accountsChanged'] },
            }
          : {
              eip155: {
                chains: [
                  ...new Set([chain, ...[1, 56, 8453, 42161, 10, 137, 43114, 999].map((id) => 'eip155:' + id)]),
                ],
                methods: [
                  'eth_sendTransaction',
                  'wallet_getCapabilities',
                  'wallet_sendCalls',
                  'wallet_getCallsStatus',
                ],
                events: [],
              },
            },
    }),
    20000,
    'WalletConnect 연결 요청을 만들 수 없습니다. 지갑 선택에서 앱 내 브라우저 연결을 이용하세요.',
  )
  if (!req.uri) throw Error('앱 연결 링크를 생성할 수 없습니다.')
  valid()
  const prompt = appLink(app, req.uri)
  const proposed = req.uri.slice(3, req.uri.indexOf('@'))
  localStorage.setItem(pendingKey, proposed)
  show(prompt)
  try {
    let cancelled = false
    const approval = req.approval().then(async (s) => {
      if (cancelled) {
        await c.disconnect({ topic: s.topic, reason: { code: 6000, message: 'Pairing cancelled' } })
        throw Error('연결이 취소됐습니다.')
      }
      return s
    })
    let s: Session
    try {
      const waiting = timed(
        Promise.race([
          approval,
          new Promise<never>((_, reject) => {
            rejectPair = () => reject(Error('연결이 취소됐습니다.'))
          }),
        ]),
        300000,
        '지갑 연결 요청이 만료됐습니다. 다시 연결하세요.',
      )
      // Keep the same pairing links on screen if Android blocks the handoff,
      // a browser gesture expired, or the corresponding app is not installed.
      if (direct && pending === prompt && !document.hidden && navigator.userActivation?.isActive !== false) {
        try {
          window.location.assign(prompt.href)
        } catch {
          // The user can still open the exact same proposal via the two links.
        }
      }
      s = await waiting
    } catch (error) {
      cancelled = true
      throw error
    }
    valid()
    if (!allowed(s)) {
      await c.disconnect({ topic: s.topic, reason: { code: 6000, message: 'Wallet or network mismatch' } })
      throw Error(app + ' 앱의 메인넷 계정을 확인하지 못했습니다.')
    }
    localStorage.setItem(key, s.topic)
    return { client: c, topic: s.topic, chain }
  } finally {
    if (localStorage.getItem(pendingKey) === proposed) localStorage.removeItem(pendingKey)
    rejectPair = undefined
    if (pending === prompt) show()
  }
}
function account(b: Binding, app: App) {
  return mobileAccount(readSession(b.client, b.topic), app, b.chain)
}
function watch(b: Binding, app: App, f: () => void) {
  const update = (e: { topic: string }) => {
    if (e.topic === b.topic) f()
  }
  const removed = (e: { topic: string }) => {
    if (e.topic === b.topic) {
      if (localStorage.getItem(savedKey(app, b.chain)) === b.topic) localStorage.removeItem(savedKey(app, b.chain))
      f()
    }
  }
  const change = (e: { topic: string; params: { event: { name: string; data: unknown } } }) => {
    if (e.topic !== b.topic) return
    if (e.params.event.name === 'accountsChanged' || e.params.event.name === 'chainChanged') {
      const a = account(b, app),
        data = e.params.event.data
      if (
        e.params.event.name === 'accountsChanged' &&
        (!Array.isArray(data) ||
          !a ||
          !data.some(
            (v) =>
              typeof v === 'string' &&
              (app === 'Rabby'
                ? v.split(':').at(-1)?.toLowerCase() === a.address.toLowerCase()
                : v.split(':').at(-1) === a.address),
          ))
      ) {
        for (const k of Object.keys(localStorage))
          if (k.startsWith(prefix + app + ':') && localStorage.getItem(k) === b.topic) localStorage.removeItem(k)
      }
      // WalletConnect requests carry their own CAIP chain. A mobile wallet changing
      // its visible network doesn't revoke the session's other approved chains.
      f()
    }
  }
  b.client.on('session_update', update)
  b.client.on('session_delete', removed)
  b.client.on('session_expire', removed)
  b.client.on('session_event', change)
  return () => {
    b.client.off('session_update', update)
    b.client.off('session_delete', removed)
    b.client.off('session_expire', removed)
    b.client.off('session_event', change)
  }
}
function current(b: Binding, app: App) {
  if (localStorage.getItem(savedKey(app, b.chain)) !== b.topic) return
  return account(b, app)
}
let approvalWait: { chain: string; account: string; digest: string; complete: (tx: string) => void } | undefined
export function completeMinedApproval(chain: number, account: string, digest: string, hash: string) {
  const a = approvalWait
  if (a && a.chain === 'eip155:' + chain && a.account === account.toLowerCase() && a.digest === digest) {
    a.complete(hash)
    return true
  }
  return false
}
async function walletRequest<T>(b: Binding, app: App, method: string, params: object) {
  await wakeRelay()
  if (!current(b, app)?.methods.includes(method))
    throw Error(app + ' 연결이 만료됐거나 필요한 서명 권한이 없습니다.')
  const prompt = appLink(app)
  show(prompt)
  try {
    const tx = Array.isArray(params) ? params[0] : undefined
    let recovered: Promise<T> | undefined
    if (app === 'Rabby' && method === 'eth_sendTransaction' && /^0x095ea7b3[a-f0-9]{128}$/i.test(tx?.data)) {
      const digest = keccak256(
        encodeAbiParameters(
          [{ type: 'address' }, { type: 'bytes' }, { type: 'uint256' }],
          [tx.to, tx.data, BigInt(tx.value || 0)],
        ),
      )
      recovered = new Promise<T>((resolve) => {
        approvalWait = {
          chain: b.chain,
          account: tx.from.toLowerCase(),
          digest,
          complete: (hash) => resolve(hash as T),
        }
      })
    }
    const original = b.client.request<T>({ topic: b.topic, chainId: b.chain, request: { method, params } })
    return await (recovered ? Promise.race([original, recovered]) : original)
  } finally {
    if (pending === prompt) {
      approvalWait = undefined
      show()
    }
  }
}
export async function restoreMobileRabby() {
  const preferred = Number(localStorage.getItem(lastChainKey))
  const ids = savedChains()
  const pairing = ids.filter((id) => localStorage.getItem(savedKey('Rabby', 'eip155:' + id) + ':pairing'))
  for (const id of new Set([...pairing, preferred, ...ids])) {
    if (!Number.isSafeInteger(id) || id <= 0) continue
    const provider = await mobileRabby(id, false)
    if (provider) return provider
  }
}
export async function mobileRabby(
  chainId: number,
  interactive = true,
  expected?: string,
): Promise<WalletProvider | undefined> {
  const b = await bind('Rabby', 'eip155:' + chainId, interactive, expected)
  if (!b || !current(b, 'Rabby')) return
  localStorage.setItem(lastChainKey, String(chainId))
  const handlers = new Map<string, Set<(...x: unknown[]) => void>>()
  let unsubscribe: (() => void) | undefined
  const emit = () => {
    const a = current(b, 'Rabby')
    for (const f of handlers.get(a ? 'accountsChanged' : 'disconnect') || []) f(a ? [a.address] : undefined)
  }
  return {
    isRabby: true,
    bridgeMobile: true,
    on(e, f) {
      if (!handlers.has(e)) handlers.set(e, new Set())
      handlers.get(e)!.add(f)
      unsubscribe ??= watch(b, 'Rabby', emit)
    },
    removeListener(e, f) {
      handlers.get(e)?.delete(f)
      if (!Array.from(handlers.values()).some((s) => s.size)) {
        unsubscribe?.()
        unsubscribe = undefined
      }
    },
    async request({ method, params }) {
      const a = current(b, 'Rabby')
      if (method === 'eth_accounts') return a ? [a.address] : []
      if (!a) throw Error('Rabby 앱 계정을 다시 연결하세요.')
      if (method === 'eth_requestAccounts') return [a.address]
      if (method === 'eth_chainId') return toHex(chainId)
      if (method === 'wallet_getCapabilities' || method === 'wallet_getCallsStatus') {
        if (
          !a.methods.includes(method) ||
          !Array.isArray(params) ||
          (method === 'wallet_getCapabilities' &&
            !['wallet_sendCalls', 'wallet_getCallsStatus'].every((m) => a.methods.includes(m)))
        )
          throw Error('이 세션에서 묶음 서명을 지원하지 않습니다.')
        return b.client.request({ topic: b.topic, chainId: b.chain, request: { method, params } })
      }
      if (method === 'wallet_sendCalls' && Array.isArray(params)) {
        const batch = params[0] as { chainId: string; from: string; atomicRequired: boolean }
        if (
          !batch.atomicRequired ||
          Number(batch.chainId) !== chainId ||
          !isAddressEqual(getAddress(batch.from), getAddress(a.address))
        )
          throw Error('묶음 서명 계정·체인 불일치')
        return walletRequest(b, 'Rabby', method, params)
      }
      if (method === 'eth_sendTransaction' && Array.isArray(params)) {
        const tx = params[0] as { chainId?: string; from: string }
        if (
          params.length !== 1 ||
          !tx?.from ||
          (tx.chainId !== undefined && Number(tx.chainId) !== chainId) ||
          !isAddressEqual(getAddress(tx.from), getAddress(a.address))
        )
          throw Error('Rabby 연결 체인 또는 계정이 변경됐습니다.')
        return walletRequest(b, 'Rabby', method, [{ ...tx, chainId: toHex(chainId) }])
      }
      throw Error('Rabby 모바일 세션에서 이 요청을 처리할 수 없습니다. 선택한 체인으로 다시 연결하세요.')
    },
  }
}
let registered: { app: SolApp; topic: string; wallet: Jupiter; cleanup: () => void } | undefined
export function mobileSolApp(wallet?: Jupiter) {
  return wallet && registered?.wallet === wallet ? registered.app : undefined
}
export const mobileJupiter = (interactive = true) => mobileSolana('Jupiter', interactive)
export async function mobileSolana(app: SolApp, interactive = true): Promise<Jupiter | undefined> {
  const b = await bind(app, solChain, interactive)
  if (!b || !current(b, app)) return
  if (registered?.topic === b.topic) return registered.wallet
  registered?.cleanup()
  const subs = new Set<() => void>()
  const accounts = (): WalletAccount[] => {
    const a = current(b, app)
    return a
      ? [
          {
            address: a.address,
            publicKey: bs58.decode(a.address),
            chains: [solMainnet],
            features: ['solana:signAndSendTransaction'],
          },
        ]
      : []
  }
  const wallet: Jupiter = {
    version: '1.0.0',
    name: app,
    icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=',
    chains: [solMainnet],
    get accounts() {
      return accounts()
    },
    features: {
      'standard:connect': { connect: async () => ({ accounts: accounts() }) },
      'standard:events': {
        on(_e, f) {
          subs.add(f)
          return () => {
            subs.delete(f)
          }
        },
      },
      'solana:signAndSendTransaction': {
        supportedTransactionVersions: [0],
        async signAndSendTransaction(input) {
          const a = current(b, app)
          if (!a || a.address !== input.account.address || input.chain !== solMainnet)
            throw Error(app + ' 모바일 계정이 변경되었습니다.')
          const serialized = Buffer.from(input.transaction).toString('base64')
          if (a.methods.includes('solana_signAndSendTransaction')) {
            const out = await walletRequest<{ signature: string }>(b, app, 'solana_signAndSendTransaction', {
              transaction: serialized,
              pubkey: a.address,
            })
            const signature = bs58.decode(out.signature)
            if (signature.length !== 64) throw Error(app + ' 제출 결과 확인 필요')
            return [{ signature }]
          }
          const { VersionedTransaction } = await import('@solana/web3.js')
          const tx = VersionedTransaction.deserialize(input.transaction)
          checkMobilePayer(input.transaction,tx,a.address)
          const out = await walletRequest<{ transaction?: string; signature?: string }>(
            b,
            app,
            'solana_signTransaction',
            { transaction: serialized, pubkey: a.address },
          )
          if (out.transaction) {
            const signed = VersionedTransaction.deserialize(Buffer.from(out.transaction, 'base64'))
            if (!Buffer.from(signed.message.serialize()).equals(Buffer.from(tx.message.serialize())))
              throw Error('지갑 응답의 거래가 전송 검토 내용과 다릅니다.')
            tx.addSignature(tx.message.staticAccountKeys[0], signed.signatures[0])
          } else if (out.signature) tx.addSignature(tx.message.staticAccountKeys[0], bs58.decode(out.signature))
          else throw Error(app + ' 지갑 서명 확인 불가')
          const sig = tx.signatures[0]
          if (sig.length !== 64 || !sig.some(Boolean)) throw Error(app + ' 서명 확인 불가')
          const { solConnections } = await import('./zetaSolana')
          const con = solConnections[0]
          if ((await con.getGenesisHash()) !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')
            throw Error('Solana 메인넷 확인 불가')
          const id = await con.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 0 })
          if (id !== bs58.encode(sig)) throw Error('Solana 제출 결과 확인 필요')
          return [{ signature: sig }]
        },
      },
    },
  }
  const unregister = getWallets().register(wallet),
    unwatch = watch(b, app, () => {
      subs.forEach((f) => f())
      if (!current(b, app)) {
        registered?.cleanup()
        registered = undefined
      }
    })
  registered = {
    app,
    topic: b.topic,
    wallet,
    cleanup: () => {
      unwatch()
      unregister()
    },
  }
  return wallet
}

// Retire all chain bindings of this app, once per topic. Never clear history or the other family.
export async function disconnectMobile(app: App) {
  epoch.set(app, (epoch.get(app) ?? 0) + 1)
  const topics = new Set<string>()
  const pairings = new Set<string>()
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix + app + ':')) continue
    const value = localStorage.getItem(key)
    if (value) (key.endsWith(':pairing') ? pairings : topics).add(value)
    localStorage.removeItem(key)
  }
  if (app === 'Rabby') localStorage.removeItem(lastChainKey)
  if (registered?.app === app) {
    const old = registered
    registered = undefined
    old.cleanup()
  }
  if (!topics.size && !pairings.size) return
  const c = await client()
  const reason = { code: 6000, message: 'User disconnected' }
  const inUse = (topic: string) => Object.keys(localStorage).some(k =>
    k.startsWith(prefix) && localStorage.getItem(k) === topic)
  const jobs: Promise<unknown>[] = []
  for (const topic of topics) {
    if (!inUse(topic) && readSession(c, topic)) jobs.push(c.disconnect({ topic, reason }))
  }
  for (const topic of pairings) {
    if (!inUse(topic) && c.core?.pairing) jobs.push(c.core.pairing.disconnect({ topic }))
  }
  await Promise.all(jobs)
}
