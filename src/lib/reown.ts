import { siteRelayId } from './siteWallet'
import { createAppKit } from '@reown/appkit'
import { EthersAdapter } from '@reown/appkit-adapter-ethers'
import { arbitrum, avalanche, base, bsc, hyperEvm, mainnet, optimism, polygon } from '@reown/appkit/networks'
import type { WalletProvider } from './wallet'
import { mobileAccount } from './ccipMobile'

const metadata = {
  name: 'OpenBridge',
  description: 'LayerZero · CCIP · 랩·언랩',
  url: location.origin,
  icons: [location.origin + '/icon.svg'],
}

const RABBY_WALLET_ID = '18388be9ac2d02726dbac9777c96efaac06d744b2f6d580fccdd4127a6d01fd1'

let appKit: ReturnType<typeof createAppKit> | undefined

function isWalletProvider(value: unknown): value is WalletProvider {
  return Boolean(value && typeof (value as WalletProvider).request === 'function')
}

function getAppKit() {
  if (appKit) return appKit
  const projectId = siteRelayId.trim()
  if (!projectId) throw new Error('WalletConnect Project ID가 설정되지 않았습니다.')
  const networks = [bsc, base, mainnet, arbitrum, avalanche, polygon, optimism, hyperEvm] as [
    typeof bsc,
    typeof base,
    typeof mainnet,
    typeof arbitrum,
    typeof avalanche,
    typeof polygon,
    typeof optimism,
    typeof hyperEvm,
  ]
  appKit = createAppKit({
    adapters: [new EthersAdapter()],
    networks,
    defaultNetwork: bsc,
    projectId,
    metadata,
    enableReconnect: true,
    featuredWalletIds: [RABBY_WALLET_ID],
    allWallets: 'SHOW',
    enableMobileFullScreen: true,
    themeMode: 'dark',
    features: {
      analytics: false,
      email: false,
      socials: false,
      swaps: false,
      onramp: false,
    },
  })
  return appKit
}

function currentEvmProvider(modal: ReturnType<typeof createAppKit>): WalletProvider | undefined {
  const provider = modal.getProvider<WalletProvider>('eip155')
  if (!modal.getAccount('eip155')?.isConnected || !isWalletProvider(provider)) return
  const session = (provider as { session?: Parameters<typeof mobileAccount>[0] }).session
  const chain = modal.getChainId()
  const isRabby = session ? !!chain && !!mobileAccount(session, 'Rabby', 'eip155:' + chain) : !!provider.isRabby
  return {
    isRabby,
    bridgeReown: true,
    bridgeName: isRabby ? 'Rabby' : (session?.peer.metadata.name || modal.getWalletInfo('eip155')?.name || 'WalletConnect'),
    request: provider.request.bind(provider),
    on: provider.on?.bind(provider),
    removeListener: provider.removeListener?.bind(provider),
  }
}

async function waitForRestoredProvider(
  modal: ReturnType<typeof createAppKit>,
  timeoutMs = 6_000,
): Promise<WalletProvider | undefined> {
  const current = currentEvmProvider(modal)
  if (current) return current
  if (!modal.getAccount('eip155')?.isConnected) return undefined

  return new Promise((resolve) => {
    let settled = false
    let timeout: number | undefined
    let unsubscribeAccount = () => {}
    let unsubscribeProviders = () => {}
    const finish = (provider?: WalletProvider) => {
      if (settled) return
      settled = true
      if (timeout) window.clearTimeout(timeout)
      unsubscribeAccount()
      unsubscribeProviders()
      resolve(provider)
    }
    const tryFinish = () => {
      const provider = currentEvmProvider(modal)
      if (provider) finish(provider)
    }
    unsubscribeAccount = modal.subscribeAccount(tryFinish, 'eip155')
    unsubscribeProviders = modal.subscribeProviders(tryFinish)
    timeout = window.setTimeout(() => finish(), timeoutMs)
    tryFinish()
  })
}

export async function restoreReownWallet(): Promise<WalletProvider | undefined> {
  const modal = getAppKit()
  await modal.ready()
  return waitForRestoredProvider(modal)
}

export async function resetReownWallet(): Promise<void> {
  const modal = getAppKit()
  await modal.ready()
  try {
    const universalProvider = await modal.getUniversalProvider()
    if (universalProvider?.session) await universalProvider.disconnect()
  } catch {
    /* continue with AppKit state cleanup */
  }
  try {
    await modal.disconnect('eip155')
  } catch {
    /* broken providers can make adapter disconnect fail */
  }
  modal.resetWcConnection()
  modal.resetAccount('eip155')
  modal.resetNetwork('eip155')
}

export async function connectReownWallet(options: { forceFresh?: boolean } = {}): Promise<WalletProvider> {
  const modal = getAppKit()
  await modal.ready()
  if (!options.forceFresh) {
    const restored = await waitForRestoredProvider(modal)
    if (restored) return restored
  }

  if (options.forceFresh || modal.getAccount('eip155')?.isConnected) {
    await resetReownWallet()
  }

  return new Promise<WalletProvider>((resolve, reject) => {
    let settled = false
    let opened = false
    let closeTimer: number | undefined
    let timeout: number | undefined
    let unsubscribeAccount = () => {}
    let unsubscribeProviders = () => {}
    let unsubscribeState = () => {}
    const onResume = () => tryFinish()

    const cleanup = () => {
      if (timeout) window.clearTimeout(timeout)
      if (closeTimer) window.clearTimeout(closeTimer)
      unsubscribeAccount()
      unsubscribeProviders()
      unsubscribeState()
      window.removeEventListener('focus', onResume)
      document.removeEventListener('visibilitychange', onResume)
    }
    const finish = (provider: WalletProvider) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(provider)
    }
    const fail = (cause: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      reject(cause instanceof Error ? cause : new Error('WalletConnect 연결에 실패했습니다.'))
    }
    const tryFinish = () => {
      const provider = currentEvmProvider(modal)
      if (provider) finish(provider)
    }

    unsubscribeAccount = modal.subscribeAccount(() => tryFinish(), 'eip155')
    unsubscribeProviders = modal.subscribeProviders(() => tryFinish())
    unsubscribeState = modal.subscribeState((state) => {
      if (state.open) {
        opened = true
        return
      }
      if (!opened || settled) return
      closeTimer = window.setTimeout(() => {
        tryFinish()
        if (!settled) fail(new Error('지갑 연결을 취소했습니다.'))
      }, 1_800)
    })
    window.addEventListener('focus', onResume)
    document.addEventListener('visibilitychange', onResume)
    timeout = window.setTimeout(
      () => fail(new Error('WalletConnect 연결 시간이 초과됐습니다. 다시 시도해주세요.')),
      120_000,
    )

    void modal.open({ view: 'Connect', namespace: 'eip155' }).catch(fail)
  })
}
