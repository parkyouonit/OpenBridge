import {
  createPublicClient,
  http,
  fallback,
  parseAbi,
  erc20Abi,
  isAddressEqual,
  bytesToHex,
  toHex,
  zeroAddress,
  encodeFunctionData,
  type Address,
} from 'viem'
import { mainnet } from 'viem/chains'
import bs58 from 'bs58'
import poolAbi from '@chainlink/ccip-sdk/dist/evm/abi/TokenPool_2_0.js'
import onRampAbi from '@chainlink/ccip-sdk/dist/evm/abi/OnRamp_2_0.js'
import { ZETA as z, ethMessage, type Transfer } from './zetaRoute'
export const eth = createPublicClient({
  chain: mainnet,
  transport: fallback(
    [
      http('https://ethereum-rpc.publicnode.com', { retryCount: 0, timeout: 8000 }),
      http('https://eth.drpc.org', { retryCount: 0, timeout: 8000 }),
    ],
    { retryCount: 0 },
  ),
})
const abi = parseAbi([
  'function getPool(address) view returns (address)',
  'function getToken() view returns (address)',
  'function getLockBox() view returns (address)',
  'function getRemoteToken(uint64) view returns (bytes)',
  'function getRemotePools(uint64) view returns (bytes[])',
  'function getCurrentRateLimiterState(uint64,bool) view returns ((uint128 tokens,uint32 lastUpdated,bool isEnabled,uint128 capacity,uint128 rate),(uint128 tokens,uint32 lastUpdated,bool isEnabled,uint128 capacity,uint128 rate))',
  'function getCurrentInboundRateLimiterState(uint64) view returns ((uint128 tokens,uint32 lastUpdated,bool isEnabled,uint128 capacity,uint128 rate))',
  'function getCurrentOutboundRateLimiterState(uint64) view returns ((uint128 tokens,uint32 lastUpdated,bool isEnabled,uint128 capacity,uint128 rate))',
  'function isChainSupported(uint64) view returns (bool)',
  'function getOnRamp(uint64) view returns (address)',
  'function isOffRamp(uint64,address) view returns (bool)',
  'function getSourceChainConfig(uint64) view returns ((address router,bool isEnabled,bytes[] onRamps,address[] defaultCCVs,address[] laneMandatedCCVs))',
  'function isCursed(bytes16) view returns (bool)',
  'function getFee(uint64,(bytes receiver,bytes data,(address token,uint256 amount)[] tokenAmounts,address feeToken,bytes extraArgs)) view returns (uint256)',
  'function ccipSend(uint64,(bytes receiver,bytes data,(address token,uint256 amount)[] tokenAmounts,address feeToken,bytes extraArgs)) payable returns (bytes32)',
])
export async function ethState(t: Transfer) {
  const a = t.asset
  const outgoing = t.direction === 'eth-sol',
    s = z.solSelector
  const block = await eth.getBlock({ blockTag: 'latest' })
  if (Math.abs(Date.now() / 1000 - Number(block.timestamp)) > 120)
    throw Error('Ethereum RPC 블록이 오래되었습니다.')
  const readPool = { address: a.pool, abi, blockNumber: block.number } as const
  const v2 = /^2\./.test(a.ethVersion)
  const release = /^LockReleaseTokenPool(?: |$)/.test(a.ethType)
  const bucketRead = v2
    ? eth
        .readContract({ ...readPool, functionName: 'getCurrentRateLimiterState', args: [s, false] })
        .then((v) => v[outgoing ? 0 : 1])
    : eth.readContract({
        ...readPool,
        functionName: outgoing ? 'getCurrentOutboundRateLimiterState' : 'getCurrentInboundRateLimiterState',
        args: [s],
      })
  const [id, reg, token, holder, remote, peers, bucket, enabled, ramp, off, src, halted, decimals] =
    await Promise.all([
      eth.getChainId(),
      eth.readContract({
        address: z.registry,
        abi,
        functionName: 'getPool',
        args: [a.token],
        blockNumber: block.number,
      }),
      eth.readContract({ address: a.pool, abi, functionName: 'getToken', blockNumber: block.number }),
      release && v2 ? eth.readContract({ ...readPool, functionName: 'getLockBox' }) : a.pool,
      eth.readContract({
        address: a.pool,
        abi,
        functionName: 'getRemoteToken',
        args: [s],
        blockNumber: block.number,
      }),
      eth.readContract({
        address: a.pool,
        abi,
        functionName: 'getRemotePools',
        args: [s],
        blockNumber: block.number,
      }),
      bucketRead,
      eth.readContract({
        address: z.router,
        abi,
        functionName: 'isChainSupported',
        args: [s],
        blockNumber: block.number,
      }),
      eth.readContract({
        address: z.router,
        abi,
        functionName: 'getOnRamp',
        args: [s],
        blockNumber: block.number,
      }),
      eth.readContract({
        address: z.router,
        abi,
        functionName: 'isOffRamp',
        args: [s, z.ethOffRamp],
        blockNumber: block.number,
      }),
      eth.readContract({
        address: z.ethOffRamp,
        abi,
        functionName: 'getSourceChainConfig',
        args: [s],
        blockNumber: block.number,
      }),
      eth.readContract({
        address: '0x411dE17f12D1A34ecC7F45f49844626267c75e81',
        abi,
        functionName: 'isCursed',
        args: [toHex(s, { size: 16 })],
        blockNumber: block.number,
      }),
      eth.readContract({
        address: t.asset.token,
        abi: erc20Abi,
        functionName: 'decimals',
        blockNumber: block.number,
      }),
    ])
  if (
    id !== 1 ||
    decimals !== a.ethDecimals ||
    !isAddressEqual(reg, a.pool) ||
    !isAddressEqual(token, a.token) ||
    (a.symbol === 'ZETA' && !isAddressEqual(holder, z.lockbox)) ||
    remote !== bytesToHex(bs58.decode(a.mint)) ||
    !peers.includes(bytesToHex(bs58.decode(a.state)))
  )
    throw Error('Ethereum 토큰 풀·보관 계약 또는 원격 토큰 등록이 일치하지 않습니다.')
  if (
    halted ||
    (outgoing
      ? !enabled || ramp === zeroAddress
      : !off ||
        !src.isEnabled ||
        !isAddressEqual(src.router, z.router) ||
        !src.onRamps.includes(bytesToHex(bs58.decode(z.solRouter))))
  )
    throw Error('Ethereum CCIP 경로가 비활성 상태입니다.')
  if (outgoing) {
    const lane = await eth.readContract({
      address: ramp,
      abi: onRampAbi,
      functionName: 'getDestChainConfig',
      args: [s],
      blockNumber: block.number,
    })
    if (
      !isAddressEqual(lane.router, z.router) ||
      !lane.tokenReceiverAllowed ||
      lane.offRamp !== bytesToHex(bs58.decode(z.solOffRamp))
    )
      throw Error('Ethereum 라우터에 등록된 Solana 도착 램프를 확인할 수 없습니다.')
  }
  const reserve = await eth.readContract({
    address: a.token,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [holder],
    blockNumber: block.number,
  })
  if (!outgoing) {
    if (!release && !/Burn.*Mint/.test(a.ethType))
      throw Error(a.ethType + ' · 도착 풀의 유동성 또는 발행 한도를 확인할 수 없습니다.')
    const input = {
      originalSender: bytesToHex(bs58.decode(t.jupiter)),
      remoteChainSelector: s,
      receiver: t.rabby,
      sourceDenominatedAmount: t.solAmount,
      localToken: a.token,
      sourcePoolAddress: bytesToHex(bs58.decode(a.state)),
      sourcePoolData: toHex(a.solDecimals, { size: 32 }),
      offchainTokenData: '0x' as const,
    }
    if (!release || reserve >= t.ethAmount) {
      const opts = {
        address: a.pool,
        abi: poolAbi,
        account: z.ethOffRamp,
        functionName: 'releaseOrMint',
        blockNumber: block.number,
      } as const
      const { result } = v2
        ? await eth.simulateContract({ ...opts, args: [input, '0x00000000'] })
        : await eth.simulateContract({ ...opts, args: [input] })
      if (result.destinationAmount !== t.ethAmount)
        throw Error('도착 풀 시뮬레이션의 수령량이 견적과 다릅니다.')
    }
  }
  if (outgoing && v2) {
    const quote = await eth.readContract({
      address: a.pool,
      abi: poolAbi,
      functionName: 'getFee',
      args: [a.token, s, t.ethAmount, zeroAddress, '0x00000000', '0x'],
      blockNumber: block.number,
    })
    if (quote[3] !== 0)
      throw Error('출발 풀의 토큰 차감 수수료가 있어 정확한 도착 수량을 확인할 수 없습니다.')
  }
  return {
    reserve: !outgoing && !release ? t.ethAmount : reserve,
    minting: !release,
    limit: bucket.isEnabled ? bucket.tokens : null,
    ramp,
  }
}
export async function ethFee(t: Transfer) {
  return eth.readContract({
    address: z.router,
    abi,
    functionName: 'getFee',
    args: [z.solSelector, ethMessage(t)],
  })
}
export async function ethPlan(t: Transfer, fee: bigint) {
  const [balance, allowance, gasBalance, gasPrice] = await Promise.all([
    eth.readContract({ address: t.asset.token, abi: erc20Abi, functionName: 'balanceOf', args: [t.rabby] }),
    eth.readContract({
      address: t.asset.token,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [t.rabby, z.router],
    }),
    eth.getBalance({ address: t.rabby }),
    eth.getGasPrice(),
  ])
  if (balance < t.ethAmount) throw Error('출발 EVM 지갑의 토큰 잔고가 부족합니다.')
  const approve = allowance < t.ethAmount
  const request = approve
    ? {
        to: t.asset.token,
        value: 0n,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [z.router, t.ethAmount] }),
      }
    : {
        to: z.router,
        value: fee,
        data: encodeFunctionData({ abi, functionName: 'ccipSend', args: [z.solSelector, ethMessage(t)] }),
      }
  const gas = await eth.estimateGas({ account: t.rabby, ...request })
  if (gasBalance < fee + gas * gasPrice) throw Error('EVM 지갑의 ETH 수수료 잔고가 부족합니다.')
  return { kind: approve ? ('approve' as const) : ('eth-send' as const), request, networkFee: gas * gasPrice }
}
