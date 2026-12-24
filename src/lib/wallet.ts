export interface WalletProvider {
  request: (args: { method: string; params?: unknown[] | object }) => Promise<unknown>
  on?: (event: string, handler: (...args: unknown[]) => void) => void
  removeListener?: (event: string, handler: (...args: unknown[]) => void) => void
  isRabby?: boolean
  bridgeMobile?: boolean
  bridgeReown?: boolean
  bridgeName?: string
  providers?: WalletProvider[]
}

let activeProvider: WalletProvider | undefined

function validAccount(value: unknown): value is string {
  return typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value)
}

async function providerAccounts(provider: WalletProvider): Promise<string[]> {
  const accounts = await Promise.race([
    provider.request({ method: 'eth_accounts' }),
    new Promise((_, reject) => window.setTimeout(() => reject(new Error('지갑 provider 응답 시간이 초과됐습니다.')), 6_000)),
  ])
  return Array.isArray(accounts) ? accounts.filter(validAccount) : []
}

async function verifiedReownProvider(): Promise<WalletProvider> {
  const { connectReownWallet } = await import('./reown')
  const restored = await connectReownWallet()
  try {
    await providerAccounts(restored)
    return restored
  } catch {
    const fresh = await connectReownWallet({ forceFresh: true })
    await providerAccounts(fresh)
    return fresh
  }
}

function isMobileBrowser(): boolean {
  return typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
}

async function discoverProviders(): Promise<WalletProvider[]> {
  if (typeof window === 'undefined') return []
  const providers: WalletProvider[] = []
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<{ provider?: WalletProvider }>).detail
    if (detail?.provider && !providers.includes(detail.provider)) providers.push(detail.provider)
  }
  window.addEventListener('eip6963:announceProvider', handler)
  window.dispatchEvent(new Event('eip6963:requestProvider'))
  await new Promise(resolve => window.setTimeout(resolve, 180))
  window.removeEventListener('eip6963:announceProvider', handler)
  return providers
}

export async function getRabbyExtension(): Promise<WalletProvider | undefined> {
  const injected = window.ethereum as WalletProvider | undefined
  return [activeProvider, ...(injected?.providers || []), ...(await discoverProviders()), injected]
    .find(candidate => candidate?.isRabby)
}

export async function getWalletProvider(): Promise<WalletProvider> {
  if (activeProvider) {
    try {
      await providerAccounts(activeProvider)
      return activeProvider
    } catch {
      activeProvider = undefined
    }
  }
  const injected = window.ethereum as WalletProvider | undefined
  const injectedProviders = injected?.providers || []
  const discovered = await discoverProviders()
  const candidates = [...injectedProviders, ...discovered, ...(injected ? [injected] : [])]
  const rabby = candidates.find(provider => provider.isRabby)
  const provider = rabby || candidates[0]
  if (!provider) {
    try {
      activeProvider = await verifiedReownProvider()
      return activeProvider
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : ''
      if (message && !/Project ID/.test(message)) throw cause
      throw new Error(isMobileBrowser()
        ? 'WalletConnect를 열지 못했습니다. 삼성 인터넷에서 다시 연결하거나 Rabby 내장 DApp 브라우저를 사용해주세요.'
        : 'Rabby 확장 프로그램 또는 WalletConnect 지갑을 연결하지 못했습니다.')
    }
  }
  activeProvider = provider
  return provider
}

export async function connectWalletAccount(): Promise<string> {
  const provider = await getWalletProvider()
  const accounts = await provider.request({ method: 'eth_requestAccounts' })
  const account = Array.isArray(accounts) ? accounts.find(validAccount) : undefined
  if (!account) throw new Error('연결 지갑의 계정 주소를 읽지 못했습니다.')
  return account
}

export async function restoreWalletAccount(): Promise<string | undefined> {
  try {
    if (activeProvider) {
      const accounts = await providerAccounts(activeProvider)
      if (accounts[0]) return accounts[0]
      activeProvider = undefined
    }

    const injected = window.ethereum as WalletProvider | undefined
    const injectedProviders = injected?.providers || []
    const discovered = await discoverProviders()
    const candidates = [...injectedProviders, ...discovered, ...(injected ? [injected] : [])]
    const provider = candidates.find(candidate => candidate.isRabby) || candidates[0]
    if (provider) {
      const accounts = await providerAccounts(provider)
      if (accounts[0]) {
        activeProvider = provider
        return accounts[0]
      }
    }

    const { restoreReownWallet } = await import('./reown')
    const restored = await restoreReownWallet()
    if (!restored) return undefined
    const accounts = await providerAccounts(restored)
    if (!accounts[0]) return undefined
    activeProvider = restored
    return accounts[0]
  } catch {
    return undefined
  }
}

export function getActiveWalletProvider(): WalletProvider | undefined {
  return activeProvider || (window.ethereum as WalletProvider | undefined)
}

export function walletErrorMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : '지갑 연결에 실패했습니다.'
  if (/Cannot read properties of undefined \(reading ['"]request['"]\)|provider is undefined/i.test(message)) {
    activeProvider = undefined
    return 'WalletConnect provider 연결이 완료되지 않았습니다. 지갑에서 기존 연결을 닫은 뒤 다시 연결해주세요.'
  }
  if (/지갑이 연결되어 있지 않습니다|Web3 지갑이 설치되어 있지 않습니다|확장 프로그램/.test(message)) {
    return message
  }
  return message
}
