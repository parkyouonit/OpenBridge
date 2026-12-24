import { IDL as routerV16 } from '@chainlink/ccip-sdk/dist/solana/idl/1.6.0/CCIP_ROUTER.js'
import { IDL as offV16 } from '@chainlink/ccip-sdk/dist/solana/idl/1.6.0/CCIP_OFFRAMP.js'
import { generateUnsignedCcipSend, getFee } from '@chainlink/ccip-sdk/dist/solana/send.js'
import { Buffer } from 'buffer'
import bs58 from 'bs58'
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import {
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  ExtensionType,
  getExtensionTypes,
  unpackAccount,
  unpackMint,
  unpackMultisig,
} from '@solana/spl-token'
import { IDL as routerIdl } from '@chainlink/ccip-sdk/dist/solana/idl/2.0.0/CCIP_ROUTER.js'
import { parseSolanaLogs } from '@chainlink/ccip-sdk/dist/solana/utils.js'
import { decodeMessageV1Raw } from '@chainlink/ccip-sdk/dist/messages.js'
import {
  decodeTokenPoolChainConfig,
  decodeTokenPoolStateConfig,
} from '@chainlink/ccip-sdk/dist/solana/token-pool.js'
import { decodeTokenAdminRegistryConfig } from '@chainlink/ccip-sdk/dist/solana/token-admin-registry.js'
import { IDL as offIdl } from '@chainlink/ccip-sdk/dist/solana/idl/2.0.0/CCIP_OFFRAMP.js'
import { sizedCoder } from '@chainlink/ccip-sdk/dist/solana/coder.js'
import { getFeeV2, generateUnsignedCcipSendV2, selectSendLane } from '@chainlink/ccip-sdk/dist/solana/send-v2.js'
import { bytesToHex, pad, type Address } from 'viem'
import { ZETA as z, solMessage, type Transfer } from './zetaRoute'
const key = (address: string) => new PublicKey(address)
const router = key(z.solRouter),
  rmn = key(z.solRmn)

function pda(program: PublicKey, seed: string, ...keys: Uint8Array[]) {
  return PublicKey.findProgramAddressSync([Buffer.from(seed), ...keys], program)[0]
}
export const solConnections = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'].map(
  (url) =>
    new Connection(url, {
      commitment: 'confirmed',
      disableRetryOnRateLimit: true,
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(12000) }),
    }),
)
export async function solRead<T>(fn: (c: Connection) => Promise<T>) {
  let last: unknown
  for (const connection of solConnections) {
    try {
      return await fn(connection)
    } catch (e) {
      last = e
    }
  }
  throw last
}
// The CCIP sender debits the associated token account, not every account for this mint.
export function solTokenBalance(owner: string, address: string, decimals: number) {
  const mint = key(address), wallet = key(owner)
  return solRead(async c => {
    const info = await c.getAccountInfo(mint)
    if (!info || ![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some(p => info.owner.equals(p)))
      throw Error('SPL 토큰 프로그램을 확인할 수 없습니다.')
    const meta = unpackMint(mint, info, info.owner)
    if (!meta.isInitialized || meta.decimals !== decimals) throw Error('SPL 토큰 단위 확인 실패')
    const ata = getAssociatedTokenAddressSync(mint, wallet, false, info.owner)
    const data = await c.getAccountInfo(ata)
    if (!data) return 0n
    const entry = unpackAccount(ata, data, info.owner)
    if (!entry.owner.equals(wallet) || !entry.mint.equals(mint) || !entry.isInitialized || entry.isFrozen)
      throw Error('사용 가능한 SPL 계정을 확인할 수 없습니다.')
    return entry.amount
  })
}

function checkCurses(data: Buffer, selector: Buffer) {
  const count = data.readUInt32LE(9)
  if (data[8] !== 1 || data.length < 13 + count * 16) throw Error('Solana RMN 상태 확인 불가')
  const subject = Buffer.concat([selector, Buffer.alloc(8)])
  for (let i = 0; i < count; i++) {
    const value = data.subarray(13 + i * 16, 29 + i * 16)
    if (value.equals(subject) || value.toString('hex') === '01000000000000000000000000000001')
      throw Error('Solana RMN이 경로를 중단했습니다.')
  }
}
export async function solState(c: Connection, t: Transfer, version = '2.0.0', offRamp: string = z.solOffRamp) {
  const off = key(offRamp)
  const selector = Buffer.alloc(8)
  selector.writeBigUInt64LE(t.evmSelector)
  const a = t.asset,
    mint = key(a.mint),
    state = key(a.state)
  const stateAccount = await c.getAccountInfo(state)
  if (!stateAccount || (a.symbol === 'ZETA' && !stateAccount.owner.equals(key(z.program))))
    throw Error('공식 Solana 풀 프로그램 확인 불가')
  const pool = stateAccount.owner
  const registryKey = pda(router, 'token_admin_registry', mint.toBytes())
  const signer = pda(pool, 'ccip_tokenpool_signer', mint.toBytes())
  const tokenProgram = decodeTokenPoolStateConfig(stateAccount.data).tokenProgram
  if (![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some((id) => id.equals(tokenProgram)))
    throw Error('지원되지 않는 SPL 토큰 프로그램입니다.')
  const vault = getAssociatedTokenAddressSync(mint, signer, true, tokenProgram)
  const walletAta = getAssociatedTokenAddressSync(mint, key(t.jupiter), false, tokenProgram)
  const [genesis, accounts] = await Promise.all([
    c.getGenesisHash(),
    c.getMultipleAccountsInfo([
      state,
      pda(pool, 'ccip_tokenpool_chainconfig', selector, mint.toBytes()),
      registryKey,
      vault,
      SYSVAR_CLOCK_PUBKEY,
      pda(off, 'source_chain_state', selector),
      pda(router, 'allowed_offramp', selector, off.toBytes()),
      pda(rmn, 'curses'),
      mint,
      walletAta,
    ]),
  ])
  const [st, remote, reg, v, clock, inbound, marker, curses, mintAccount, walletTokenAccount] = accounts
  if (
    genesis !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' ||
    !st?.owner.equals(pool) ||
    !remote?.owner.equals(pool) ||
    !reg?.owner.equals(router) ||
    !v?.owner.equals(tokenProgram) ||
    !clock ||
    !curses?.owner.equals(rmn)
  )
    throw Error('Solana 공식 풀·라우터 또는 보관 계정 확인 불가')
  checkCurses(curses.data, selector)
  const now = clock.data.readBigInt64LE(32)
  if (Math.abs(Date.now() / 1000 - Number(now)) > 120) throw Error('Solana RPC 블록이 오래되었습니다.')
  const cfg = decodeTokenPoolStateConfig(st.data),
    lane = decodeTokenPoolChainConfig(remote.data, a.solType),
    registry = decodeTokenAdminRegistryConfig(reg.data)
  const account = unpackAccount(vault, v, tokenProgram)
  if (walletTokenAccount) {
    const holding = unpackAccount(walletAta, walletTokenAccount, tokenProgram)
    if (
      !holding.owner.equals(key(t.jupiter)) ||
      !holding.mint.equals(mint) ||
      !holding.isInitialized ||
      holding.isFrozen
    )
      throw Error('Solana 지갑 토큰 계정의 소유권 또는 동결 상태를 확인하세요.')
  }
  if (
    !cfg.router.equals(router) ||
    !cfg.mint.equals(mint) ||
    cfg.decimals !== a.solDecimals ||
    !cfg.poolSigner.equals(signer) ||
    !cfg.poolTokenAccount.equals(vault) ||
    !account.owner.equals(signer) ||
    !account.mint.equals(mint) ||
    !account.isInitialized ||
    account.isFrozen ||
    !registry.mint.equals(mint) ||
    !registry.lookupTable
  )
    throw Error('Solana 토큰 풀의 보관 계정이 일치하지 않습니다.')
  const table = await c.getAddressLookupTable(registry.lookupTable)
  const matches = (raw: Uint8Array, addr: Address) =>
    [addr.toLowerCase(), pad(addr).toLowerCase()].includes(bytesToHex(Uint8Array.from(raw)))
  if (
    !table.value?.state.addresses[3]?.equals(state) ||
    lane.remote.decimals !== a.ethDecimals ||
    !matches(lane.remote.tokenAddress.address, a.token) ||
    !lane.remote.poolAddresses.some((p: { address: Uint8Array }) => matches(p.address, a.pool))
  )
    throw Error('Solana 등록 풀과 원격 체인 피어가 일치하지 않습니다.')
  const mintInfo = unpackMint(mint, mintAccount, tokenProgram)
  const metadataExtensions = [
    ExtensionType.MetadataPointer,
    ExtensionType.TokenMetadata,
    ExtensionType.GroupPointer,
    ExtensionType.TokenGroup,
    ExtensionType.GroupMemberPointer,
    ExtensionType.TokenGroupMember,
  ]
  if (getExtensionTypes(mintInfo.tlvData).some((x) => !metadataExtensions.includes(x)))
    throw Error('Token-2022 전송 확장의 수수료·제한 검증이 필요합니다.')
  if (!mintInfo.isInitialized || mintInfo.decimals !== a.solDecimals) throw Error('Solana 민트 정밀도 확인 불가')
  let available = account.amount,
    minting = false
  let ramps: string[] = []
  if (t.direction === 'eth-sol') {
    if (a.solType === 'BurnMintTokenPool') {
      const authority = mintInfo.mintAuthority
      if (!authority) throw Error('Solana 민트의 발행 권한이 없습니다.')
      if (!authority.equals(signer)) {
        const multisig = unpackMultisig(authority, await c.getAccountInfo(authority), tokenProgram)
        if (
          !multisig.isInitialized ||
          multisig.m !== 1 ||
          !Array.from({ length: multisig.n }, (_, i) => multisig[('signer' + (i + 1)) as 'signer1']).some((k) =>
            k.equals(signer),
          )
        )
          throw Error('도착 풀의 SPL 발행 권한이 확인되지 않습니다.')
      }
      minting = true
      available = (1n << 64n) - 1n - mintInfo.supply
    } else if (a.solType !== 'LockReleaseTokenPool')
      throw Error(a.solType + ' · 별도 도착 풀의 유동성 또는 발행 한도 확인 불가')
    if (!inbound?.owner.equals(off) || !marker?.owner.equals(router))
      throw Error('Solana 도착 램프가 비활성 상태입니다.')
    const source = (version.startsWith('2.') ? sizedCoder(offIdl) : sizedCoder(offV16)).accounts.decode(
      'sourceChain',
      inbound.data,
    )
    if (!source.config.isEnabled || BigInt(source.chainSelector.toString()) !== t.evmSelector)
      throw Error('Solana 수신 경로가 닫혀 있습니다.')
    ramps = (source.config.onRamps || [source.config.onRamp]).map((r: { bytes: number[]; len: number }) =>
      bytesToHex(Uint8Array.from(r.bytes.slice(0, r.len))),
    )
  } else {
    const selected = await selectSendLane(ctx(c), {
      router,
      destChainSelector: t.evmSelector,
      message: version.startsWith('2.') ? solMessage(t) : legacyMessage(t),
    })
    if (selected.version !== version) throw Error('Solana 송신 경로 버전 확인 불가')
  }
  const bucket = t.direction === 'eth-sol' ? lane.inboundRateLimit : lane.outboundRateLimit
  const capacity = BigInt(bucket.cfg.capacity.toString()),
    elapsed = now - BigInt(bucket.lastUpdated.toString())
  if (elapsed < 0n) throw Error('Solana 한도 갱신 시각 확인 불가')
  const refilled = BigInt(bucket.tokens.toString()) + elapsed * BigInt(bucket.cfg.rate.toString())
  return {
    reserve: available,
    minting,
    limit: bucket.cfg.enabled ? (refilled < capacity ? refilled : capacity) : null,
    ramps,
  }
}
const ctx = (connection: Connection) => ({
  connection,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
})
function legacyMessage(t: Transfer) {
  return { ...solMessage(t), extraArgs: { gasLimit: 0n, allowOutOfOrderExecution: true } }
}
export function solFee(c: Connection, t: Transfer, version = '2.0.0') {
  if (version === '1.6.0') return getFee(ctx(c), router.toBase58(), t.evmSelector, legacyMessage(t))
  return getFeeV2(ctx(c), { router, destChainSelector: t.evmSelector, message: solMessage(t) })
}
type InnerGroup = { instructions: readonly { programId: PublicKey | string; data?: string }[] }
export function solEvent(logs: string[], inner: readonly InnerGroup[] = []) {
  const payloads = parseSolanaLogs(logs)
    .filter((l) => l.address === z.solRouter && l.type === 'data')
    .map((l) => l.data)
  for (const group of inner)
    for (const ix of group.instructions) {
      if (String(ix.programId) !== z.solRouter || !ix.data) continue
      const bytes = Buffer.from(bs58.decode(ix.data))
      if (bytes.subarray(0, 8).toString('hex') === 'e445a52e51cb9a1d')
        payloads.push(bytes.subarray(8).toString('base64'))
    }
  for (const data of payloads) {
    const legacy = sizedCoder(routerV16).events.decode(data)
    if (legacy?.name === 'CCIPMessageSent') {
      const m = legacy.data.message as {
        header: {
          messageId: number[]
          sourceChainSelector: { toString(): string }
          destChainSelector: { toString(): string }
        }
        receiver: Uint8Array
        tokenAmounts: {
          sourcePoolAddress: PublicKey
          amount: { leBytes: number[] }
          destTokenAddress: Uint8Array
        }[]
      }
      return {
        id: bytesToHex(Uint8Array.from(m.header.messageId)),
        legacy: true,
        message: {
          sourceChainSelector: BigInt(m.header.sourceChainSelector.toString()),
          destChainSelector: BigInt(m.header.destChainSelector.toString()),
          tokenTransfer: m.tokenAmounts.map(
            (token: {
              sourcePoolAddress: PublicKey
              amount: { leBytes: number[] }
              destTokenAddress: Uint8Array
            }) => ({
              sourcePoolAddress: token.sourcePoolAddress.toBase58(),
              sourceTokenAddress: '',
              destTokenAddress: bytesToHex(Uint8Array.from(token.destTokenAddress)),
              tokenReceiver: bytesToHex(Uint8Array.from(m.receiver)),
              amount: BigInt('0x' + Buffer.from(token.amount.leBytes).reverse().toString('hex')),
            }),
          ),
        },
      }
    }
    const e = sizedCoder(routerIdl).events.decode(data)
    if (
      e?.name === 'CCIPMessageSentV2' &&
      Array.isArray(e.data.messageId) &&
      e.data.messageId.length === 32 &&
      e.data.encodedMessage instanceof Uint8Array
    ) {
      return {
        id: bytesToHex(Uint8Array.from(e.data.messageId)),
        legacy: false,
        message: decodeMessageV1Raw(e.data.encodedMessage),
      }
    }
  }
}
export async function solPlan(c: Connection, t: Transfer, fee: bigint, version = '2.0.0') {
  const payer = key(t.jupiter)
  const { instructions, lookupTables } =
    version === '1.6.0'
      ? await generateUnsignedCcipSend(
          ctx(c),
          payer,
          router,
          t.evmSelector,
          { ...legacyMessage(t), fee },
          { approveMax: false },
        )
      : await generateUnsignedCcipSendV2(ctx(c), payer, router, t.evmSelector, { ...solMessage(t), fee })
  const { blockhash } = await c.getLatestBlockhash('confirmed')
  const build = (units: number) =>
    new VersionedTransaction(
      new TransactionMessage({
        payerKey: payer,
        recentBlockhash: blockhash,
        instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...instructions],
      }).compileToV0Message(lookupTables),
    )
  const simulation = await c.simulateTransaction(build(1_400_000), {
    sigVerify: false,
    commitment: 'confirmed',
    innerInstructions: true,
  })
  if (simulation.value.err || !simulation.value.unitsConsumed)
    throw Error('Solana 전송 시뮬레이션 실패 · 잔고, 수수료 및 풀 설정을 확인하세요.')
  const emitted = solEvent(simulation.value.logs || [], simulation.value.innerInstructions || [])
  const message = emitted?.message
  const delivery = message?.tokenTransfer[0]
  if (
    !message ||
    message.sourceChainSelector !== z.solSelector ||
    message.destChainSelector !== t.evmSelector ||
    message.tokenTransfer.length !== 1 ||
    !delivery ||
    delivery.amount !== t.solAmount ||
    (emitted?.legacy
      ? delivery.sourcePoolAddress !== t.asset.state
      : delivery.sourceTokenAddress !== bytesToHex(key(t.asset.mint).toBytes())) ||
    ![t.rabby.toLowerCase(), pad(t.rabby).toLowerCase()].includes(delivery.tokenReceiver) ||
    ![t.asset.token.toLowerCase(), pad(t.asset.token).toLowerCase()].includes(delivery.destTokenAddress)
  )
    throw Error('Solana 시뮬레이션에서 수신 토큰·주소·수량을 검증하지 못했습니다.')
  const tx = build(Math.min(1_400_000, Math.ceil(simulation.value.unitsConsumed * 1.2)))
  const { value } = await c.getFeeForMessage(tx.message)
  if (value === null) throw Error('SOL 네트워크 수수료 확인 불가')
  const bytes = tx.serialize()
  if (bytes.length > 1232) throw Error('단일 Solana 지갑 서명에 필요한 거래 크기를 초과합니다.')
  return { kind: 'sol-send' as const, bytes, networkFee: BigInt(value) }
}
