import {
  concatHex,
  createPublicClient,
  createWalletClient,
  custom,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  fallback,
  http,
  isAddressEqual,
  maxUint256,
  parseAbi,
  parseEventLogs,
  parseUnits,
  zeroAddress,
  type Address,
  type Chain,
  type Hash,
  type Hex,
  type TransactionReceipt,
} from 'viem'
import { bsc, mainnet } from 'viem/chains'
import { APP_CONFIG } from '../config'
import { getWalletProvider, type WalletProvider } from './wallet'

// Chainlink's BSC registry getPool(ON) -> getRemoteToken(ETH selector);
// the Ethereum registry returns the reciprocal peer, and wON.ON() identifies the underlying.
export const OROCHI = {
  bscOn: '0x0e4F6209eD984b21EDEA43acE6e09559eD051D48',
  ethOn: '0x33f6BE84becfF45ea6aA2952d7eF890B44bFB59d',
  won: '0xB055EEcA899e8Cee67A30d168115A023c7fF2d81',
  router: '0x34B03Cb9086d7D758AC55af71584F81A598759FE',
  bscRegistry: '0x736Fd8660c443547a85e4Eaf70A49C1b7Bb008fc',
  ethRegistry: '0xb22764f98dD05c789929716D677382Df22C05Cb6',
  ethSelector: 5009297550715157269n,
  bscSelector: 11344663589394136015n,
} as const

const abi = parseAbi([
  'struct TokenAmount {address token; uint256 amount;}',
  'struct Message {bytes receiver; bytes data; TokenAmount[] tokenAmounts; address feeToken; bytes extraArgs;}',
  'function getFee(uint64, Message) view returns (uint256)',
  'function ccipSend(uint64, Message) payable returns (bytes32)',
  'function getOnRamp(uint64) view returns (address)',
  'function getPool(address) view returns (address)',
  'function getRemoteToken(uint64) view returns (bytes)',
  'function ON() view returns (address)',
  'function paused() view returns (bool)',
  'function withdraw(uint256 amount)',
  'function deposit(uint256 amount)',
])

const onRampEvents = parseAbi([
  'struct Receipt {address issuer; uint32 destGasLimit; uint32 destBytesOverhead; uint256 feeTokenAmount; bytes extraArgs;}',
  'event CCIPMessageSent(uint64 indexed destChainSelector, address indexed sender, bytes32 indexed messageId, address feeToken, uint256 tokenAmountBeforeTokenPoolFees, bytes encodedMessage, Receipt[] receipts, bytes[] verifierBlobs)',
])

function publicReader(chain: Chain, urls: string[]) {
  return createPublicClient({
    chain,
    transport: fallback(urls.map((url) => http(url, { timeout: 8000, retryCount: 0 }))),
  })
}
const bnb = publicReader(bsc, ['https://bsc-rpc.publicnode.com', APP_CONFIG.rpcUrl])
const eth = publicReader(mainnet, ['https://ethereum-rpc.publicnode.com', 'https://eth.llamarpc.com'])
export type OnMode = 'bridge' | 'wrap' | 'unwrap'
export type OnAction = 'approve' | 'approve-wrap' | OnMode
const source = (mode: OnMode) => (mode === 'bridge' ? bnb : eth)

export function onAmount(input: string) {
  if (!/^\d+(\.\d{1,18})?$/.test(input)) throw new Error('수량을 소수점 이하 18자리까지 입력하세요.')
  const raw = parseUnits(input, 18)
  if (raw <= 0n || raw > maxUint256) throw new Error('유효한 양수를 입력하세요.')
  return raw
}

export function onMessage(account: Address, amount: bigint) {
  return {
    receiver: encodeAbiParameters([{ type: 'address' }], [account]),
    data: '0x' as Hex,
    tokenAmounts: [{ token: OROCHI.bscOn, amount }],
    feeToken: zeroAddress,
    // GenericExtraArgsV2: token-only delivery, no destination contract callback.
    extraArgs: concatHex(['0x181dcf10', encodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }], [0n, true])]),
  }
}

async function verifyPeer(client: typeof bnb, registry: Address, token: Address, selector: bigint, peer: Address) {
  const pool = await client.readContract({ address: registry, abi, functionName: 'getPool', args: [token] })
  if (pool === zeroAddress) throw new Error('ON의 CCIP 등록 풀을 찾을 수 없습니다.')
  const remote = await client.readContract({
    address: pool,
    abi,
    functionName: 'getRemoteToken',
    args: [selector],
  })
  const [actual] = decodeAbiParameters([{ type: 'address' }], remote)
  if (!isAddressEqual(actual, peer)) throw new Error('등록된 CCIP 도착 토큰이 변경됐습니다.')
}

export async function onBalances(mode: OnMode, account: Address) {
  const [underlying, paused, won, reserve, balance] = await Promise.all([
    eth.readContract({ address: OROCHI.won, abi, functionName: 'ON' }),
    eth.readContract({ address: OROCHI.won, abi, functionName: 'paused' }),
    eth.readContract({ address: OROCHI.won, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
    eth.readContract({ address: OROCHI.ethOn, abi: erc20Abi, functionName: 'balanceOf', args: [OROCHI.won] }),
    mode === 'bridge'
      ? bnb.readContract({ address: OROCHI.bscOn, abi: erc20Abi, functionName: 'balanceOf', args: [account] })
      : mode === 'wrap'
        ? eth.readContract({ address: OROCHI.ethOn, abi: erc20Abi, functionName: 'balanceOf', args: [account] })
        : undefined,
  ])
  if (!isAddressEqual(underlying, OROCHI.ethOn)) throw new Error('wON 래퍼의 기초 토큰이 변경됐습니다.')
  return { won, reserve, balance: balance ?? won, paused }
}

export interface OnQuote {
  mode: OnMode
  action: OnAction
  account: Address
  amount: bigint
  fee: bigint
  ramp?: Address
}

export async function quoteOn(mode: OnMode, account: Address, amount: bigint): Promise<OnQuote> {
  if (amount <= 0n || amount > maxUint256) throw new Error('유효하지 않은 수량입니다.')
  const balances = await onBalances(mode, account)
  if (balances.paused) throw new Error('Ethereum wON 계약이 일시 정지됐습니다.')
  if (mode === 'wrap') {
    if (balances.balance < amount) throw Error('Ethereum ON 잔액이 부족합니다.')
    const allowance = await eth.readContract({
      address: OROCHI.ethOn,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [account, OROCHI.won],
    })
    return { mode, action: allowance < amount ? 'approve-wrap' : 'wrap', account, amount, fee: 0n }
  }
  if (balances.balance < amount)
    throw new Error(
      mode === 'bridge'
        ? 'BNB Chain ON 잔액이 부족합니다.'
        : 'Ethereum wON 잔액이 부족합니다. 브릿지 도착 여부를 확인하세요.',
    )
  if (mode === 'unwrap') {
    if (balances.reserve < amount) throw new Error('언랩할 수량보다 래퍼의 ON 준비금이 적습니다.')
    return { mode, action: mode, account, amount, fee: 0n }
  }
  const [fee, allowance, ramp] = await Promise.all([
    bnb.readContract({
      address: OROCHI.router,
      abi,
      functionName: 'getFee',
      args: [OROCHI.ethSelector, onMessage(account, amount)],
    }),
    bnb.readContract({
      address: OROCHI.bscOn,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [account, OROCHI.router],
    }),
    bnb.readContract({ address: OROCHI.router, abi, functionName: 'getOnRamp', args: [OROCHI.ethSelector] }),
    verifyPeer(bnb, OROCHI.bscRegistry, OROCHI.bscOn, OROCHI.ethSelector, OROCHI.won),
    verifyPeer(eth, OROCHI.ethRegistry, OROCHI.won, OROCHI.bscSelector, OROCHI.bscOn),
  ])
  if (ramp === zeroAddress) throw new Error('BNB Chain → Ethereum CCIP 경로가 닫혀 있습니다.')
  return { mode, action: allowance < amount ? 'approve' : 'bridge', account, amount, fee, ramp }
}

export function onTransaction(quote: OnQuote) {
  switch (quote.action) {
    case 'approve':
      return {
        to: OROCHI.bscOn,
        value: 0n,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [OROCHI.router, quote.amount] }),
      }
    case 'bridge':
      return {
        to: OROCHI.router,
        value: quote.fee,
        data: encodeFunctionData({
          abi,
          functionName: 'ccipSend',
          args: [OROCHI.ethSelector, onMessage(quote.account, quote.amount)],
        }),
      }
    case 'approve-wrap':
      return {
        to: OROCHI.ethOn,
        value: 0n,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [OROCHI.won, quote.amount] }),
      }
    case 'wrap':
      return {
        to: OROCHI.won,
        value: 0n,
        data: encodeFunctionData({ abi, functionName: 'deposit', args: [quote.amount] }),
      }
    case 'unwrap':
      return {
        to: OROCHI.won,
        value: 0n,
        data: encodeFunctionData({ abi, functionName: 'withdraw', args: [quote.amount] }),
      }
  }
}

export async function submitOn(reviewed: OnQuote, signal?: AbortSignal, sharedProvider?: WalletProvider) {
  if (!APP_CONFIG.enableMainnetBridge) throw new Error('메인넷 브릿지 전송이 잠겨 있습니다.')
  const chain = reviewed.mode === 'bridge' ? bsc : mainnet
  const client = source(reviewed.mode)
  const provider = sharedProvider ?? (await getWalletProvider())
  const wallet = createWalletClient({ chain, transport: custom(provider, { retryCount: 0 }) })
  signal?.throwIfAborted()
  if ((await wallet.getChainId()) !== chain.id) {
    if (sharedProvider) throw Error('출발 체인이 바뀌었습니다. 다시 확인하세요.')
    try {
      await wallet.switchChain({ id: chain.id })
    } catch (cause) {
      if ((cause as { code?: number }).code !== 4902) throw cause
      await wallet.addChain({ chain })
      await wallet.switchChain({ id: chain.id })
    }
  }
  const fresh = await quoteOn(reviewed.mode, reviewed.account, reviewed.amount)
  if (
    fresh.action !== reviewed.action ||
    fresh.ramp !== reviewed.ramp ||
    (fresh.action === 'bridge' && fresh.fee > reviewed.fee)
  ) {
    throw new Error('승인 상태, 경로 또는 수수료가 달라졌습니다. 견적을 다시 확인하세요.')
  }
  const request = onTransaction(fresh)
  const result = await client.call({ account: fresh.account, ...request })
  if (
    (fresh.action === 'approve' || fresh.action === 'approve-wrap') &&
    result.data &&
    result.data !== '0x' &&
    !decodeAbiParameters([{ type: 'bool' }], result.data)[0]
  ) {
    throw new Error('ON 계약이 승인을 거절했습니다.')
  }
  const [accounts, id] = await Promise.all([wallet.getAddresses(), wallet.getChainId()])
  if (!accounts[0] || !isAddressEqual(accounts[0], reviewed.account) || id !== chain.id) {
    throw new Error('지갑 계정 또는 네트워크가 달라졌습니다. 지갑을 다시 연결하세요.')
  }
  signal?.throwIfAborted()
  return wallet.sendTransaction({ account: fresh.account, chain, ...request })
}

export function onMessageId(receipt: TransactionReceipt, ramp?: Address) {
  if (!ramp) return
  const logs = receipt.logs.filter((log) => isAddressEqual(log.address, ramp))
  const event = parseEventLogs({ abi: onRampEvents, logs }).find(
    (log) => log.args.destChainSelector === OROCHI.ethSelector && isAddressEqual(log.args.sender, receipt.from),
  )
  return event?.args.messageId
}

export async function onReceipt(mode: OnMode, hash: Hash) {
  let superseded = false
  const receipt = await source(mode).waitForTransactionReceipt({
    hash,
    timeout: 90_000,
    onReplaced: ({ reason }) => {
      superseded = reason !== 'repriced'
    },
  })
  return { receipt, superseded }
}
