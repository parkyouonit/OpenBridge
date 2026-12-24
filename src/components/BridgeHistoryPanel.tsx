import { knownNetwork } from '../lib/liCatalog'
import { PendingRequest } from './PendingRequest'
import { useBridgeWallet } from './BridgeWallet'
import { myRecords } from '../lib/browserRecords'
import { useState, useSyncExternalStore } from 'react'
import {
  readSharedHistory,
  subscribeHistory,
  syncHistory,
  recordTime,
  type HistoryRow,
} from '../lib/bridgeHistorySync'
import rpcData from '../lib/ccipRpc.json'
import './BridgeHistoryPanel.css'
import { conversions } from '../lib/wrapCatalog'
const statusLabels: Record<string, string> = {
  SUBMITTED: '제출됨',
  INDEXING: '인덱싱 중',
  INFLIGHT: '전송 중',
  CONFIRMING: '확정 중',
  PAYLOAD_STORED: '실행 대기',
  DELIVERED: '도착 완료',
  FAILED: '실패',
  BLOCKED: '차단됨',
  UNKNOWN: '확인 중',
}
const sourceLabels = {
  dismissed: '대기 해제 · 미제출로 표시함',
  signing: '지갑 응답 대기',
  unknown: '지갑 결과 확인 필요',
  submitted: '출발 확인 중',
  success: '출발 성공',
  failed: '출발 실패',
}
const approvalLabels = {
  dismissed: '사용 승인 대기 해제 · 미제출로 표시함',
  signing: '사용 승인 서명 대기',
  unknown: '사용 승인 결과 확인 필요',
  submitted: '사용 승인 확인 중',
  success: '사용 승인 완료',
  failed: '사용 승인 실패',
}
function display(row: HistoryRow) {
  if(row.protocol==='lifi') {
    const r=row.record, a=knownNetwork(r.fromChain), b=knownNetwork(r.toChain), approval=r.kind==='approve'
    const arrival = r.outcome==='refunded' ? '환불됨' : r.outcome==='partial' ? '다른 토큰 수령 · 확인 필요' :
      {waiting:r.tool==='wh_wtt'?'Wormhole에서 수령 확인':r.tool==='native_bridge'?'공식 브릿지에서 도착·수령 확인':'도착 확인 중',success:'도착 완료',failed:'도착 실패'}[r.arrival]
    return {
      protocol:r.tool==='debridge_dln'?'deBridge · DLN':r.tool.startsWith('wh_')?'Wormhole':r.tool==='native_bridge'?'체인 공식 브릿지':r.tool.startsWith('native_')?'공식 브릿지 처리':'LI.FI · '+r.tool,
      title:/^(?:native|wh)_(claim|prove)_/.test(r.tool)?(a?.name||r.fromChain)+' · '+(r.tool.startsWith('native_prove_')?'출금 증명':'수령 요청'):(approval?'사용 승인 · ':'')+(a?.name||r.fromChain)+' → '+(b?.name||r.toChain)+(approval?'':' · '+r.targetSymbol),
      amount:r.amount+' '+r.symbol, sender:r.sender,recipient:r.recipient,
      tx:r.tx,link:a && r.tx ? a.explorer+'/tx/'+r.tx : undefined,
      destination:r.destinationHash, status:/^(?:native|wh)_(claim|prove)_/.test(r.tool)?({success:'처리 거래 성공 · 원래 전송에서 수령 확인',failed:'처리 거래 실패',submitted:'거래 확인 중'} as Record<string,string>)[r.source]||sourceLabels[r.source]:approval?approvalLabels[r.source]:sourceLabels[r.source]+(r.source==='success'?' · '+arrival:''),
    }
  }
  if (row.protocol === 'wrap') {
    const r = row.record,
      p = conversions.find((x) => x.id === r.pair)
    return {
      protocol: '랩·언랩',
      title: (p?.name || '') + ' · ' + { approve: '사용 승인', wrap: '랩', unwrap: '언랩' }[r.action],
      amount: r.amount + ' ' + (r.action === 'unwrap' ? p?.wrapped : p?.token),
      status: { pending: '확인 중', confirmed: '완료', failed: '실패' }[r.status],
      tx: r.hash,
      link: p ? p.explorer + '/tx/' + r.hash : undefined,
      recipient: r.account,
    }
  }
  if (row.protocol === 'layerzero') {
    const r = row.record
    return {
      protocol: 'LayerZero',
      title: r.fromChainName + ' → ' + r.toChainName,
      amount: r.amount + ' ' + r.tokenSymbol,
      status: statusLabels[r.status] || r.status,
      tx: r.hash,
      link: 'https://layerzeroscan.com/tx/' + r.hash,
      destination: r.destinationHash,
      recipient: r.recipient,
      sender: r.sender,
    }
  }
  if (row.protocol === 'orochi') {
    const r = row.record
    return {
      protocol: r.action === 'bridge' || r.action === 'approve' ? 'ON CCIP' : 'ON',
      title: {
        approve: '브릿지 사용 승인',
        'approve-wrap': '랩 사용 승인',
        bridge: 'BNB Chain → Ethereum',
        wrap: 'Ethereum 랩',
        unwrap: 'Ethereum 언랩',
      }[r.action],
      amount: r.amount + (r.action === 'unwrap' ? ' wON' : ' ON'),
      status: {
        pending: '확인 중',
        confirmed: r.action === 'bridge' ? '출발 성공' : '완료',
        failed: '실패',
        replaced: '거래 교체됨',
      }[r.status],
      tx: r.hash,
      link:
        'https://' +
        (['unwrap', 'wrap', 'approve-wrap'].includes(r.action) ? 'etherscan.io' : 'bscscan.com') +
        '/tx/' +
        r.hash,
      message: r.messageId,
      recipient: r.account,
    }
  }
  const r = row.record,
    n = r.route?.source
  const hosts: Record<string, { explorer?: string }> = rpcData
  const host =
    n?.family === 'aptos'
      ? 'https://explorer.aptoslabs.com'
      : n?.family === 'solana' || r.direction === 'sol-eth'
        ? 'https://explorer.solana.com'
        : n?.family === 'evm'
          ? hosts[String(n.chainId)]?.explorer ||
            (Number(n.chainId) === 61901
              ? 'https://scan.movan.movachain.com'
              : Number(n.chainId) === 5042
                ? 'https://explorer.arc.io'
                : undefined)
          : 'https://etherscan.io'
  const route = r.route
    ? r.route.source.name + ' → ' + r.route.dest.name
    : r.direction === 'eth-sol'
      ? 'Ethereum → Solana'
      : 'Solana → Ethereum'
  return {
    protocol: 'CCIP',
    title: (r.kind === 'approve' ? '사용 수량 승인 · ' : '') + route,
    amount: r.amount + ' ' + (r.symbol || 'ZETA'),
    status:
      r.kind === 'approve'
        ? approvalLabels[r.source]
        : sourceLabels[r.source] +
          (r.source === 'success'
            ? ' · ' + { waiting: '도착 확인 중', success: '도착 완료', failed: '도착 실패' }[r.arrival]
            : ''),
    tx: r.tx,
    link:
      host && r.tx
        ? host.replace(/\/$/, '') +
          (n?.family === 'aptos' ? '/txn/' : '/tx/') +
          r.tx +
          (n?.family === 'aptos' ? '?network=mainnet' : '')
        : undefined,
    message: r.messageId,
    recipient: r.recipient,
    sender: r.sender,
  }
}
export function BridgeHistoryPanel({ onRefresh, aptos }: { aptos?:string; onRefresh?: () => Promise<void> }) {
  const { rows: saved, status } = useSyncExternalStore(subscribeHistory, readSharedHistory, readSharedHistory)
  const { evm, jupiter, signing, prompt, working } = useBridgeWallet()
  const rows = myRecords(saved, [evm?.address, jupiter, aptos])
  const [busy, setBusy] = useState(false)
  return (
    <section className="shared-bridge-history">
      <header>
        <div>
          <h2>내 브릿지 기록</h2>
          <small>{status}</small>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              await onRefresh?.()
              await syncHistory()
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? '확인 중…' : '새로고침'}
        </button>
      </header>
      {!rows.length && <p>{evm || jupiter || aptos ? '저장된 거래가 없습니다.' : '지갑을 연결하면 이 브라우저의 기록을 볼 수 있습니다.'}</p>}
      {rows.map((row) => {
        const v = display(row),
          time = recordTime(row)
        return (
          <article id={row.protocol === 'ccip' || row.protocol === 'lifi' ? 'request-' + row.record.id : undefined}
            key={row.protocol + ':' + (row.protocol === 'ccip' || row.protocol === 'lifi' ? row.record.id : row.record.hash)}>
            <small>
              {v.protocol}
              {time ? ' · ' + new Date(time).toLocaleString('ko-KR') : ''}
            </small>
            <strong>
              {v.amount} · {v.title}
            </strong>
            <span>{v.status}</span>
            {(row.protocol === 'ccip' || row.protocol === 'lifi') && (row.record.source === 'signing' || row.record.source === 'unknown') && (
              <PendingRequest
                record={row.record}
                disabled={busy || signing || !!prompt || !!working}
                connected={row.record.kind === 'sol-send' ? jupiter === row.record.sender :
                  row.record.kind === 'aptos-send' ? aptos === row.record.sender :
                  evm?.address.toLowerCase() === row.record.sender.toLowerCase()}
              />
            )}
            <details>
              <summary>거래 상세</summary>
              {v.sender && (
                <p>
                  출발 지갑 <code>{v.sender}</code>
                </p>
              )}
              {v.recipient && (
                <p>
                  도착 지갑 <code>{v.recipient}</code>
                </p>
              )}
              {v.tx && (
                <p>
                  {v.link ? (
                    <a href={v.link} target="_blank" rel="noreferrer">
                      거래 영수증 <code>{v.tx}</code>
                    </a>
                  ) : (
                    <code>{v.tx}</code>
                  )}
                </p>
              )}
              {v.destination && (
                <p>
                  도착 거래 <code>{v.destination}</code>
                </p>
              )}
              {v.message && (
                <a href={'https://ccip.chain.link/msg/' + v.message} target="_blank" rel="noreferrer">
                  CCIP 배송 조회 <code>{v.message}</code>
                </a>
              )}
            </details>
          </article>
        )
      })}
    </section>
  )
}
