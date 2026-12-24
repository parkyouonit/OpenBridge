import { getWallets } from '@wallet-standard/app'
import { solMainnet, type Jupiter } from './zetaWallets'
import { mobileSolApp, solApps } from './ccipMobile'
import type { WalletProvider } from './wallet'
import { walletBrand, walletImage } from './walletLogos'

export type Family = 'evm' | 'solana'
export const choiceKey = (family: Family) => 'bridge:wallet:v1:' + family
// A missing entry is a pre-selector session. An explicit disconnect suppresses passive restore.
export const choice = (family: Family) => localStorage.getItem(choiceKey(family))
export const remember = (family: Family, id: string) => localStorage.setItem(choiceKey(family), id)
export const solAppChoice = (id: string | null) => solApps.find(app => id === 'app:' + app)
export const solId = (w: Jupiter) => {
  const app = mobileSolApp(w)
  return app ? 'app:' + app : 'standard:' + w.name
}
export const cleanName = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 45)
export type Injection = { provider: WalletProvider; label: string; id: string; icon?: string }
type Announcement = { name?: string; rdns?: string; icon?: string; uuid?: string }
export function watchInjected(update: (choices: Injection[]) => void) {
  const known = new Map<WalletProvider, Injection>()
  const announced = new Set<WalletProvider>()
  const uuids = new Map<string, WalletProvider>()
  function add(p?: WalletProvider, info?: Announcement) {
    if (!p || typeof p.request !== 'function' || (!info && known.has(p))) return
    const flags = p as WalletProvider & { isMetaMask?: boolean; isCoinbaseWallet?: boolean; isPhantom?: boolean; isTrust?: boolean }
    const title = typeof info?.name === 'string' && cleanName(info.name)
    const label = p.isRabby ? 'Rabby' : title || (flags.isPhantom ? 'Phantom' : flags.isCoinbaseWallet ? 'Coinbase Wallet' :
      flags.isTrust ? 'Trust Wallet' : flags.isMetaMask ? 'MetaMask' : '브라우저 지갑')
    const domain = typeof info?.rdns === 'string' && /^[a-z0-9.-]{1,128}$/i.test(info.rdns) && info.rdns
    if (info && title) {
      if (typeof info.uuid === 'string' && /^[a-f0-9-]{36}$/i.test(info.uuid)) {
        const previous = uuids.get(info.uuid)
        if (previous && previous !== p) return
        uuids.set(info.uuid, p)
      }
      announced.add(p)
    }
    known.set(p, { provider: p, label, icon: walletImage(info?.icon), id: p.isRabby ? 'rabby' : 'injected:' + (domain || label) })
  }
  function broadcast() {
    // Some extensions expose a second legacy proxy with isMetaMask=true.
    // Prefer the named provider, without combining independent announcements by label.
    const all = [...known.values()]
    const names = new Set(all.filter(i => announced.has(i.provider)).map(i => walletBrand(i.label)))
    update(all.filter(i => announced.has(i.provider) || !names.has(walletBrand(i.label))))
  }
  const announce = (event: Event) => {
    const detail = (event as CustomEvent<{ provider?: WalletProvider; info?: Announcement }>).detail
    add(detail?.provider, detail?.info)
    broadcast()
  }
  function refresh() {
    window.dispatchEvent(new Event('eip6963:requestProvider'))
    const p = window.ethereum as WalletProvider | undefined
    if (p?.providers?.length) p.providers.forEach(provider => add(provider))
    else add(p)
    broadcast()
  }
  window.addEventListener('eip6963:announceProvider', announce)
  window.addEventListener('ethereum#initialized', refresh)
  refresh()
  return () => {
    window.removeEventListener('ethereum#initialized', refresh)
    window.removeEventListener('eip6963:announceProvider', announce)
  }
}

export const mwaName = 'Mobile Wallet Adapter'
export function chromeMobile() {
  const ua = navigator.userAgent
  return window.isSecureContext && /Android/i.test(ua) && /Chrome\//i.test(ua) &&
    !/SamsungBrowser|Firefox|EdgA|OPR|; wv\)|Brave|DuckDuckGo/i.test(ua) && !('brave' in navigator)
}
let setup: Promise<void> | undefined
export function registerAndroidWallets() {
  if (!chromeMobile()) return
  return setup ??= import('@solana-mobile/wallet-standard-mobile').then(({ registerMwa }) => {
    if (!getWallets().get().some(w => w.name === mwaName)) registerMwa({
      appIdentity: { name: 'OpenBridge', uri: location.origin },
      chains: [solMainnet],
      onWalletNotFound: async () => { throw Error('호환되는 Solana 지갑 앱을 찾지 못했습니다.') },
    })
  }).catch(() => { setup = undefined })
}

// Deliberately exclude the query string and arbitrary hashes.
const origin = location.origin
export function publicPage() {
  const hash = ['#layerzero', '#ccip', '#wrap', '#lifi', '#l1l2', '#official', '#wormhole', '#on-ccip', '#chiliz'].includes(location.hash) ? location.hash : ''
  return origin + '/' + hash
}
export function browserLink(app: 'Phantom' | 'Solflare') {
  const base = app === 'Phantom' ? 'https://phantom.com/ul/browse/' : 'https://solflare.com/ul/v1/browse/'
  return base + encodeURIComponent(publicPage()) + '?ref=' + encodeURIComponent(origin)
}
