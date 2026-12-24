import { getWallets } from '@wallet-standard/app'
import { bytesToHex, concat, pad, type Hex } from 'viem'
import { BcsEVMExtraArgsV2Codec } from '@chainlink/ccip-sdk/dist/shared/bcs-codecs.js'
import type { RampPair } from './ccipNetworks'
import type { Intent } from './ccipTransfer'

const base = 'https://api.mainnet.aptoslabs.com/v1'
type Account = { address: { toString(): string } }
type Payload = { function: string; typeArguments: string[]; functionArguments: unknown[] }
type SignInput = { payload: Payload; gasUnitPrice: number; maxGasAmount: number }
export type AptosWallet = {
  name: string
  features: {
    'aptos:connect': { connect(): Promise<{ status: string }> }
    'aptos:network': { network(): Promise<{ chainId: number }> }
    'aptos:account': { account(): Promise<Account> }
    'aptos:signAndSubmitTransaction': {
      signAndSubmitTransaction(p: SignInput): Promise<{ status: string; args?: { hash: string } }>
    }
  }
}
export function aptosWallets(): AptosWallet[] {
  return getWallets()
    .get()
    .filter((w) =>
      ['aptos:connect', 'aptos:network', 'aptos:account', 'aptos:signAndSubmitTransaction'].every(
        (k) => k in w.features,
      ),
    ) as unknown as AptosWallet[]
}
export function aptosAddress(value: string) {
  if (!/^0x[0-9a-f]{1,64}$/i.test(value) || BigInt(value) === 0n) throw Error('Aptos 주소 확인 불가')
  return ('0x' + BigInt(value).toString(16).padStart(64, '0')) as Hex
}
export async function aptosAccount(w: AptosWallet) {
  if (!aptosWallets().includes(w) || Number((await w.features['aptos:network'].network()).chainId) !== 1)
    throw Error('Aptos 지갑을 메인넷에 연결하세요.')
  const a = await w.features['aptos:account'].account()
  return { address: aptosAddress(a.address.toString()) }
}
async function api(path: string, body?: unknown) {
  const r = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  })
  if (!r.ok) throw Error('Aptos 공개 RPC 조회 실패 (' + r.status + ') · ' + path.split('?')[0])
  return r.json()
}
const view = async (fn: string, args: unknown[] = [], version = '', types: string[] = []) =>
  (
    await api('/view' + (version ? '?ledger_version=' + version : ''), {
      function: fn,
      type_arguments: types,
      arguments: args,
    })
  )[0]
export async function aptosTokenBalance(owner: string, address: string, decimals: number) {
  const ledger = await api('')
  if (ledger.chain_id !== 1 || !(Math.abs(Date.now() - Number(ledger.ledger_timestamp) / 1000) < 120000))
    throw Error('최신 Aptos 원장을 확인할 수 없습니다.')
  const token = aptosAddress(address), type = ['0x1::fungible_asset::Metadata']
  const [raw, units] = await Promise.all([
    view('0x1::primary_fungible_store::balance', [aptosAddress(owner), token], ledger.ledger_version, type),
    view('0x1::fungible_asset::decimals', [token], ledger.ledger_version, type),
  ])
  if (Number(units) !== decimals || typeof raw !== 'string' || !/^\d+$/.test(raw)) throw Error('Aptos 잔고 확인 실패')
  return BigInt(raw)
}

export async function aptosReceipt(hash: string) {
  return api('/transactions/by_hash/' + encodeURIComponent(hash))
}
export async function aptosPool(i: Intent, l: RampPair, out: boolean) {
  const { source, dest, sendToken, receiveToken } = i.path
  const [n, other, asset, remote] = out
    ? ([source, dest, sendToken, receiveToken] as const)
    : ([dest, source, receiveToken, sendToken] as const)
  if (other.family !== 'evm' || !l.version.startsWith('1.6.')) throw Error('Aptos 경로의 풀 인터페이스 확인 불가')
  const ledger = await api('')
  if (ledger.chain_id !== 1 || Math.abs(Date.now() - Number(ledger.ledger_timestamp) / 1000) > 120000)
    throw Error('Aptos 최신 메인넷 원장 확인 불가')
  const mod = (
    {
      ManagedTokenPool: 'managed_token_pool',
      RegulatedTokenPool: 'regulated_token_pool',
      LockReleaseTokenPool: 'lock_release_token_pool',
    } as Record<string, string>
  )[asset.pool.rawType]
  if (!mod) throw Error('Aptos 풀 유형 확인 불가 · ' + asset.pool.rawType)
  const pool = asset.pool.address + '::' + mod + '::',
    router = n.router + '::',
    sel = other.selector,
    token = asset.tokenAddress
  const get = (fn: string, a: unknown[] = []) => view(fn, a, ledger.ledger_version)
  const [
    registered,
    local,
    peer,
    pools,
    configured,
    units,
    bucket,
    store,
    suspended,
    allHalted,
    enabled,
    allowList,
    resources,
  ] = await Promise.all([
    get(router + 'token_admin_registry::get_pool', [token]),
    get(pool + 'get_token'),
    get(pool + 'get_remote_token', [sel]),
    get(pool + 'get_remote_pools', [sel]),
    get(pool + 'get_router'),
    get(pool + 'get_token_decimals'),
    get(pool + (out ? 'get_current_outbound_rate_limiter_state' : 'get_current_inbound_rate_limiter_state'), [
      sel,
    ]),
    get(pool + 'get_store_address'),
    get(router + 'rmn_remote::is_cursed_u128', [sel]),
    get(router + 'rmn_remote::is_cursed_global'),
    get(pool + 'is_supported_chain', [sel]),
    get(pool + 'get_allowlist_enabled'),
    api('/accounts/' + token + '/resources?ledger_version=' + ledger.ledger_version),
  ])
  if (
    aptosAddress(registered) !== aptosAddress(asset.pool.address) ||
    aptosAddress(local) !== aptosAddress(token) ||
    aptosAddress(configured) !== aptosAddress(n.router!) ||
    aptosAddress(peer) !== aptosAddress(remote.tokenAddress) ||
    !pools.some((p: string) => aptosAddress(p) === aptosAddress(remote.pool.address)) ||
    Number(units) !== asset.decimals ||
    !enabled ||
    suspended ||
    allHalted
  )
    throw Error('Aptos 공식 토큰·풀·원격 등록 또는 운영 상태 불일치')
  const now = BigInt(ledger.ledger_timestamp) / 1000000n,
    elapsed = now - BigInt(bucket.last_updated)
  if (elapsed < 0n || typeof bucket.is_enabled !== 'boolean') throw Error('Aptos 한도 갱신 상태 확인 불가')
  const refilled = BigInt(bucket.tokens) + elapsed * BigInt(bucket.rate),
    cap = BigInt(bucket.capacity)
  const limit = bucket.is_enabled ? (refilled < cap ? refilled : cap) : null
  if (out) {
    const [on, active] = await Promise.all([
      get(router + 'router::get_on_ramp', [sel]),
      get(router + 'router::is_chain_supported', [sel]),
    ])
    if (!active || aptosAddress(on) !== aptosAddress(l.onRampAddress))
      throw Error('Aptos 공식 출발 경로 확인 불가')
    if (allowList && !(await get(pool + 'get_allowlist')).some((a: string) => aptosAddress(a) === i.sender))
      throw Error('Aptos 출발 풀 허용 계정 확인 불가')
    return { reserve: 0n, minting: false, limit }
  }
  const state = await get(router + 'offramp::get_source_chain_config', [sel])
  if (
    !state.is_enabled ||
    aptosAddress(state.on_ramp) !== aptosAddress(l.onRampAddress) ||
    aptosAddress(n.router!) !== aptosAddress(l.offRampAddress) ||
    aptosAddress(state.router) !== aptosAddress(n.router!)
  )
    throw Error('Aptos 수신 램프의 출발 경로 확인 불가')
  if (mod === 'lock_release_token_pool') {
    const balance = await view('0x1::primary_fungible_store::balance', [store, token], ledger.ledger_version, [
      '0x1::fungible_asset::Metadata',
    ])
    return { reserve: BigInt(balance), minting: false, limit }
  }
  const registeredReceiver = await get(router + 'receiver_registry::is_registered_receiver', [i.recipient])
  if (registeredReceiver) throw Error('Aptos 계약 수신자의 실행 가스 확인 불가')
  const issuerModule = mod === 'managed_token_pool' ? 'managed_token' : 'regulated_token'
  const refs = resources.find((r: { type: string }) =>
    r.type.endsWith('::' + issuerModule + '::TokenMetadataRefs'),
  )
  if (!refs) throw Error('Aptos 민트의 소유 모듈 확인 불가')
  const issuer = refs.type.split('::')[0] + '::' + issuerModule + '::'
  const [metadata, allowed, supply, max] = await Promise.all([
    get(issuer + 'token_metadata'),
    issuerModule === 'managed_token'
      ? get(issuer + 'is_minter_allowed', [store])
      : Promise.all([
          get(issuer + 'get_bridge_minters_or_burners'),
          get(issuer + 'is_paused'),
          get(issuer + 'is_frozen', [store]),
          get(issuer + 'is_frozen', [i.recipient]),
        ]).then(
          ([minters, paused, blocked, frozen]) =>
            Array.isArray(minters) &&
            minters.some((a: string) => aptosAddress(a) === aptosAddress(store)) &&
            !paused &&
            !blocked &&
            !frozen,
        ),
    view('0x1::fungible_asset::supply', [token], ledger.ledger_version, ['0x1::fungible_asset::Metadata']),
    view('0x1::fungible_asset::maximum', [token], ledger.ledger_version, ['0x1::fungible_asset::Metadata']),
  ])
  if (
    !allowed ||
    aptosAddress(metadata) !== aptosAddress(token) ||
    !Array.isArray(supply?.vec) ||
    supply.vec.length !== 1 ||
    !Array.isArray(max?.vec)
  )
    throw Error('Aptos 풀의 발행 가능량 확인 불가')
  return {
    reserve: (max.vec.length ? BigInt(max.vec[0]) : (1n << 128n) - 1n) - BigInt(supply.vec[0]),
    minting: true,
    limit,
  }
}
function aptosArgs(i: Intent) {
  const extra = concat([
    '0x181dcf10',
    bytesToHex(BcsEVMExtraArgsV2Codec.serialize({ gasLimit: 0n, allowOutOfOrderExecution: true }).toBytes()),
  ])
  return [
    i.path.dest.selector,
    pad(i.recipient as Hex),
    '0x',
    [i.path.sendToken.tokenAddress],
    [String(i.amount)],
    ['0x0'],
    '0xa',
    '0x0',
    extra,
  ]
}
export const aptosFee = async (i: Intent) =>
  BigInt(await view(i.path.source.router + '::router::get_fee', aptosArgs(i)))
export async function aptosPlan(i: Intent, fee: bigint) {
  const [account, price] = await Promise.all([api('/accounts/' + i.sender), api('/estimate_gas_price')])
  const fn = i.path.source.router + '::router::ccip_send',
    args = aptosArgs(i),
    gasPrice = Number(price.gas_estimate)
  if (!Number.isSafeInteger(gasPrice) || gasPrice <= 0) throw Error('APT 가스 단가 확인 불가')
  const [r] = await api('/transactions/simulate?estimate_max_gas_amount=true', {
    sender: i.sender,
    sequence_number: account.sequence_number,
    max_gas_amount: '200000',
    gas_unit_price: String(gasPrice),
    expiration_timestamp_secs: String(Math.floor(Date.now() / 1000) + 150),
    payload: { type: 'entry_function_payload', function: fn, type_arguments: [], arguments: args },
    signature: { type: 'no_account_signature' },
  })
  if (!r?.success || BigInt(r.gas_used) <= 0n)
    throw Error('Aptos 미서명 전송 시뮬레이션 실패 · ' + (r?.vm_status || '응답 확인 불가'))
  const event = r.events?.find(
    (e: { type: string }) => e.type === i.path.source.router + '::onramp::CCIPMessageSent',
  )?.data?.message
  const sent = event?.token_amounts?.[0]
  if (
    !event ||
    event.header?.source_chain_selector !== i.path.source.selector ||
    event.header?.dest_chain_selector !== i.path.dest.selector ||
    aptosAddress(event.sender) !== aptosAddress(i.sender) ||
    aptosAddress(event.receiver) !== aptosAddress(i.recipient) ||
    event.token_amounts.length !== 1 ||
    !sent ||
    aptosAddress(sent.source_pool_address) !== aptosAddress(i.path.sendToken.pool.address) ||
    aptosAddress(sent.dest_token_address) !== aptosAddress(i.path.receiveToken.tokenAddress) ||
    BigInt(sent.amount) !== i.amount ||
    BigInt(event.fee_token) !== 10n ||
    BigInt(event.fee_token_amount) > fee
  )
    throw Error('Aptos 시뮬레이션의 수수료·수신 토큰·주소·수량이 견적과 다릅니다.')
  const cap = Math.ceil(Number(r.gas_used) * 1.25)
  return {
    kind: 'aptos-send' as const,
    request: {
      payload: { function: fn, typeArguments: [], functionArguments: args },
      gasUnitPrice: gasPrice,
      maxGasAmount: cap,
    },
    networkFee: BigInt(cap) * BigInt(gasPrice),
  }
}
