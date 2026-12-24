import type { WalletProvider } from './wallet'
import {
  bytesToHex,
  concat,
  custom,
  createPublicClient,
  defineChain,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  fallback,
  getAddress,
  http,
  isAddressEqual,
  pad,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem'
import bs58 from 'bs58'
import poolAbi from '@chainlink/ccip-sdk/dist/evm/abi/TokenPool_2_0.js'
import onV2 from '@chainlink/ccip-sdk/dist/evm/abi/OnRamp_2_0.js'
import offV2 from '@chainlink/ccip-sdk/dist/evm/abi/OffRamp_2_0.js'
import onV16 from '@chainlink/ccip-sdk/dist/evm/abi/OnRamp_1_6.js'
import offV16 from '@chainlink/ccip-sdk/dist/evm/abi/OffRamp_1_6.js'
import { evmNetwork } from './ccipSupport'
import { checkTempoGas, pathUsd, rpcFee, tempoCharge, tempoGas, tokenFeeApproval } from './bridgeFees'
export { evmNetwork } from './ccipSupport'
import type { Network, RampPair } from './ccipNetworks'
import type { Intent } from './ccipTransfer'
import { ethMessage, ZETA } from './zetaRoute'
let evmReader: WalletProvider | undefined
export function useEvmReader(p?: WalletProvider) {
  evmReader = p?.bridgeMobile ? undefined : p
}
const readMethods = new Set([
  'eth_chainId',
  'eth_getBlockByNumber',
  'eth_call',
  'eth_getCode',
  'eth_getBalance',
  'eth_gasPrice',
  'eth_estimateGas',
  'eth_getTransactionReceipt',
])
export function rpc(n: Network) {
  const config = evmNetwork(n)
  if (n.family !== 'evm' || !config) throw Error(n.name + '의 공개 메인넷 RPC를 확인할 수 없습니다.')
  const provider = evmReader
  if (!config.rpc.length && !provider) throw Error(n.name + ' 조회용 EVM 지갑 메인넷 연결이 필요합니다.')
  const transport = config.rpc.length
    ? fallback(
        config.rpc.map((url) => http(url, { retryCount: 0, timeout: 9000, batch: { wait: 10 } })),
        { retryCount: 0 },
      )
    : custom(
        {
          request: async ({ method, params }) => {
            if (
              !readMethods.has(method) ||
              !provider ||
              Number(await provider.request({ method: 'eth_chainId' })) !== Number(n.chainId)
            )
              throw Error(n.name + '의 공개 RPC 또는 해당 체인에 연결된 EVM 지갑이 필요합니다.')
            return provider.request({ method, params: params as unknown[] })
          },
        },
        { retryCount: 0 },
      )
  return createPublicClient({
    chain: defineChain({
      id: Number(n.chainId),
      name: n.name,
      nativeCurrency: { name: config.symbol, symbol: config.symbol, decimals: config.decimals },
      rpcUrls: { default: { http: config.rpc } },
    }),
    transport,
  })
}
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
  'function isCursed(bytes16) view returns (bool)',
  'function getFee(uint64,(bytes receiver,bytes data,(address token,uint256 amount)[] tokenAmounts,address feeToken,bytes extraArgs)) view returns (uint256)',
  'function ccipSend(uint64,(bytes receiver,bytes data,(address token,uint256 amount)[] tokenAmounts,address feeToken,bytes extraArgs)) payable returns (bytes32)',
])
function raw(n: Network, a: string): Hex {
  if (n.family === 'solana') return bytesToHex(bs58.decode(a))
  if (n.family === 'evm') return getAddress(a)
  if (n.family === 'aptos' && /^0x[0-9a-f]{1,64}$/i.test(a)) return pad(a as Hex)
  throw Error(n.name + ' 주소 형식 확인 불가')
}
const match = (val: Hex, remote: Hex) =>
  [remote.toLowerCase(), pad(remote).toLowerCase()].includes(val.toLowerCase())
export function routerMessage(i: Intent) {
  if (i.path.dest.family === 'solana' && i.sol) return ethMessage(i.sol)
  const receiver = pad(raw(i.path.dest, i.recipient))
  return {
    receiver,
    data: '0x' as Hex,
    tokenAmounts: [{ token: getAddress(i.path.sendToken.tokenAddress), amount: i.amount }],
    feeToken: Number(i.path.source.chainId)===4217?pathUsd:zeroAddress,
    extraArgs: concat(['0x181dcf10', encodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }], [0n, true])]),
  }
}
export async function evmPool(i: Intent, l: RampPair, out: boolean) {
  const { source, dest, sendToken, receiveToken } = i.path
  const [n, remote, asset, other] = out
    ? ([source, dest, sendToken, receiveToken] as const)
    : ([dest, source, receiveToken, sendToken] as const)
  const client = rpc(n),
    selector = BigInt(remote.selector),
    router = getAddress(n.router!),
    pool = getAddress(asset.pool.address),
    token = getAddress(asset.tokenAddress)
  const ref = { address: pool, abi, blockNumber: (await client.getBlock()).number } as const
  const v2 = /^2\./.test(asset.pool.version),
    release = /^LockReleaseTokenPool(?: |$)/.test(asset.pool.rawType)
  const [id, block, registered, local, remoteToken, remotePools, bucket, halt, globalHalt, decs, holder] =
    await Promise.all([
      client.getChainId(),
      client.getBlock({ blockNumber: ref.blockNumber }),
      client.readContract({ ...ref, address: getAddress(n.registry!), functionName: 'getPool', args: [token] }),
      client.readContract({ ...ref, functionName: 'getToken' }),
      client.readContract({ ...ref, functionName: 'getRemoteToken', args: [selector] }),
      client.readContract({ ...ref, functionName: 'getRemotePools', args: [selector] }),
      v2
        ? client
            .readContract({ ...ref, functionName: 'getCurrentRateLimiterState', args: [selector, false] })
            .then((b) => b[out ? 0 : 1])
        : client.readContract({
            ...ref,
            functionName: out ? 'getCurrentOutboundRateLimiterState' : 'getCurrentInboundRateLimiterState',
            args: [selector],
          }),
      client.readContract({
        ...ref,
        address: getAddress(n.rmn!),
        functionName: 'isCursed',
        args: [toHex(selector, { size: 16 })],
      }),
      client.readContract({
        ...ref,
        address: getAddress(n.rmn!),
        functionName: 'isCursed',
        args: ['0x01000000000000000000000000000001'],
      }),
      client.readContract({ ...ref, address: token, abi: erc20Abi, functionName: 'decimals' }),
      release && v2 ? client.readContract({ ...ref, functionName: 'getLockBox' }) : pool,
    ])
  if (
    id !== Number(n.chainId) ||
    Math.abs(Date.now() / 1000 - Number(block.timestamp)) > 120 ||
    halt ||
    globalHalt
  )
    throw Error(n.name + '의 체인 번호, 블록 시각 또는 RMN 운영 상태 확인 불가')
  if (
    !isAddressEqual(registered, pool) ||
    !isAddressEqual(local, token) ||
    decs !== asset.decimals ||
    !match(remoteToken, raw(remote, other.tokenAddress)) ||
    !remotePools.some((p) => match(p, raw(remote, other.pool.address)))
  )
    throw Error(n.name + ' 공식 풀과 양쪽 토큰 등록이 일치하지 않습니다.')
  if (n.selector === String(ZETA.ethSelector) && token === ZETA.token && !isAddressEqual(holder, ZETA.lockbox))
    throw Error('재단 ZETA 보관 계약 불일치')
  if (out) {
    const [enabled, ramp] = await Promise.all([
      client.readContract({ ...ref, address: router, functionName: 'isChainSupported', args: [selector] }),
      client.readContract({ ...ref, address: router, functionName: 'getOnRamp', args: [selector] }),
    ])
    if (!enabled || !isAddressEqual(ramp, getAddress(l.onRampAddress)))
      throw Error(n.name + ' 공식 출발 램프가 비활성 상태입니다.')
    if (l.version.startsWith('2.')) {
      const cfg = await client.readContract({
        ...ref,
        address: ramp,
        abi: onV2,
        functionName: 'getDestChainConfig',
        args: [selector],
      })
      if (
        !isAddressEqual(cfg.router, router) ||
        !match(cfg.offRamp, raw(remote, l.offRampAddress)) ||
        (remote.family === 'solana' && !cfg.tokenReceiverAllowed)
      )
        throw Error('출발 램프의 도착 경로 확인 불가')
    }
    if (l.version.startsWith('1.6.')) {
      const cfg = await client.readContract({
        ...ref,
        address: ramp,
        abi: onV16,
        functionName: 'getDestChainConfig',
        args: [selector],
      })
      if (cfg[1]) {
        const [enabled, senders] = await client.readContract({
          ...ref,
          address: ramp,
          abi: onV16,
          functionName: 'getAllowedSendersList',
          args: [selector],
        })
        if (!enabled || !senders.some((a) => isAddressEqual(a, getAddress(i.sender))))
          throw Error('출발 지갑이 경로 허용 목록에 없습니다.')
      }
      if (!isAddressEqual(cfg[2], router)) throw Error('CCIP 1.6 출발 라우터 등록 불일치')
    }
    if (v2) {
      const quote = await client.readContract({
        ...ref,
        abi: poolAbi,
        functionName: 'getFee',
        args: [token, selector, i.amount, zeroAddress, '0x00000000', '0x'],
      })
      if (quote[3] !== 0) throw Error('토큰 차감 수수료가 있어 도착 수량을 확정할 수 없습니다.')
    }
    return { limit: bucket.isEnabled ? bucket.tokens : null, reserve: 0n, minting: false }
  }
  const off = getAddress(l.offRampAddress),
    opt = { ...ref, address: off, functionName: 'getSourceChainConfig', args: [selector] } as const
  const [allowed, config, code] = await Promise.all([
    client.readContract({ ...ref, address: router, functionName: 'isOffRamp', args: [selector, off] }),
    l.version.startsWith('2.')
      ? client.readContract({ ...opt, abi: offV2 })
      : client.readContract({ ...opt, abi: offV16 }),
    client.getCode({ address: getAddress(i.recipient), blockNumber: ref.blockNumber }),
  ])
  const ramps = 'onRamps' in config ? config.onRamps : [config.onRamp]
  if (
    !allowed ||
    !config.isEnabled ||
    !isAddressEqual(config.router, router) ||
    !ramps.some((r) => match(r, raw(remote, l.onRampAddress)))
  )
    throw Error('도착 램프의 원격 출발 경로 확인 불가')
  if (code && code !== '0x') throw Error('도착 계약 지갑의 CCIP 수신 동작을 확인할 수 없습니다.')
  const minting = !release && /^Burn.*Mint/.test(asset.pool.rawType)
  const reserve = !minting
    ? await client.readContract({
        ...ref,
        address: token,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [holder],
      })
    : i.receiveAmount
  if (!release && !minting && reserve < i.receiveAmount)
    throw Error(
      asset.pool.rawType + ' · 도착 풀의 자체 보관 잔고가 부족하고 외부 발행 가능량을 확인할 수 없습니다.',
    )
  if (reserve >= i.receiveAmount) {
    const data = {
      originalSender: pad(raw(remote, i.sender)),
      remoteChainSelector: selector,
      receiver: getAddress(i.recipient),
      sourceDenominatedAmount: i.amount,
      localToken: token,
      sourcePoolAddress: remotePools.find((p) => match(p, raw(remote, other.pool.address)))!,
      sourcePoolData: toHex(other.decimals, { size: 32 }),
      offchainTokenData: '0x' as Hex,
    }
    const sim = { ...ref, abi: poolAbi, account: off, functionName: 'releaseOrMint' } as const
    const { result } = v2
      ? await client.simulateContract({ ...sim, args: [data, '0x00000000'] })
      : await client.simulateContract({ ...sim, args: [data] })
    if (result.destinationAmount !== i.receiveAmount) throw Error('도착 풀 시뮬레이션 수량 불일치')
  }
  return { reserve, minting, limit: bucket.isEnabled ? bucket.tokens : null }
}
export async function evmFee(i: Intent) {
  const result=await rpc(i.path.source).readContract({
    address: getAddress(i.path.source.router!),
    abi,
    functionName: 'getFee',
    args: [BigInt(i.path.dest.selector), routerMessage(i)],
  })
  return rpcFee(Number(i.path.source.chainId),result)
}
export async function evmPlan(i: Intent, fee: bigint, batch = false) {
  const c = rpc(i.path.source),
    account = getAddress(i.sender),
    router = getAddress(i.path.source.router!),
    token = getAddress(i.path.sendToken.tokenAddress)
  const tempo=Number(i.path.source.chainId)===4217
  if(tempo&&(router.toLowerCase()!=='0xa132f089492cce5f1d79483a9e4552f37266ed01'||token===pathUsd||i.sol))
    throw Error('Tempo 라우터와 pathUSD 수수료 토큰을 확인하세요.')
  const [balance, allowance, native, gasPrice] = await Promise.all([
    c.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [account] }),
    c.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [account, router] }),
    tempo?0n:c.getBalance({ address: account }),
    c.getGasPrice(),
  ])
  if (balance < i.amount) throw Error('출발 지갑의 토큰 잔고가 부족합니다.')
  const feeApproval=tempo&&await tokenFeeApproval(c,account,{address:pathUsd,symbol:'pathUSD',decimals:6},router,fee)
  const approve = feeApproval || allowance < i.amount
  const approval = {
    to: feeApproval ? pathUsd : token,
    value: 0n,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [router, feeApproval?fee:i.amount] }),
  }
  const send = {
    to: router,
    value: tempo?0n:fee,
    data: encodeFunctionData({
      abi,
      functionName: 'ccipSend',
      args: [BigInt(i.path.dest.selector), routerMessage(i)],
    }),
  }
  if (approve && batch && !tempo) {
    const calls: [typeof approval, typeof send] = [approval, send]
    // Both calls use the same account and simulated state. An unsupported RPC falls back to the reviewed two-step flow.
    const simulation = await c.simulateCalls({ account, calls }).catch(() => undefined)
    if (simulation?.results.length === 2 && simulation.results.every((r) => r.status === 'success')) {
      const networkFee = simulation.results.reduce((sum, r) => sum + r.gasUsed, 0n) * gasPrice
      if (native < fee + networkFee) throw Error('출발 지갑의 네트워크 수수료 잔고가 부족합니다.')
      return { kind: 'batch' as const, calls, networkFee, balance, allowance }
    }
  }
  const request = approve ? approval : send
  const gas = await c.estimateGas({ account, ...request }),
    networkFee = gas * gasPrice
  if(tempo){
    const gasAsset=await tempoGas(c,account)
    await checkTempoGas(c,account,gasAsset,networkFee,token,i.amount,pathUsd,fee)
    return { kind:approve?'approve' as const:'eth-send' as const,request,networkFee:tempoCharge(networkFee),
      gasSymbol:gasAsset.symbol,balance,allowance }
  }
  if (native < fee + networkFee) throw Error('출발 지갑의 네트워크 수수료 잔고가 부족합니다.')
  return { kind: approve ? ('approve' as const) : ('eth-send' as const), request, networkFee, balance, allowance }
}
