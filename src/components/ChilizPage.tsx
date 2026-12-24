import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatUnits } from 'viem'
import { APP_CONFIG } from '../config'
import { stationName, issuerNotice } from '../lib/verifiedOft'
import { remoteHop } from '../lib/bridgeFees'
import { chainFor, fbtcStatus, chzAmount, chzFunds, chzRoute, decimals, minimumSnapshot, precision, quantum, readLegacy, receiptChz, reviewChz, submitChz,
  type ChzPair, type ChzRecord, type ChzReview } from '../lib/chzTransfer'
import { withSigningLock } from '../lib/ccipPending'
import { Provenance } from './AssetStatus'
import { connectionTest, useBridgeWallet, useWalletTarget } from './BridgeWallet'
import { BalanceAmount } from './BalanceAmount'
import { tempoCharge } from '../lib/bridgeFees'
import { CircleClaim } from './CircleClaim'
import { Mark } from './Mark'
import './ChilizPage.css'

const prefix='bridge:chz:v1:'
const last=prefix+'pair'
function resume(){
  try{
    const pair=JSON.parse(sessionStorage.getItem(last)||'null')
    if(pair&&chzRoute(pair))return pair as ChzPair
  }catch{}
  return {from:'evm:1',to:'evm:88888'}
}
function records(account?:string):ChzRecord[]{
  if(!account)return []
  try{
    return Object.keys(localStorage).filter(k=>k.startsWith(prefix+'tx:')).flatMap(k=>{
      try{
        const r=JSON.parse(localStorage.getItem(k)!)
        if(r?.sender!==account||typeof r.recipient!=='string'||typeof r.amount!=='string'||!Number.isFinite(r.time)||
           !['approve','send'].includes(r.action)||!['pending','failed','confirmed'].includes(r.status))return []
        const route=chzRoute(r)
        if(!(route.from.evm ? /^0x[0-9a-f]{64}$/i : /^[1-9A-HJ-NP-Za-km-z]{80,90}$/).test(r.hash))return []
        return [r]
      }catch{return []}
    }).sort((a,b)=>b.time-a.time)
  }catch{return []}
}
const message=(e:unknown)=>{
  const msg=e instanceof Error?e.message:'전송 상태를 확인하지 못했습니다.'
  if((e as {code?:number})?.code===4001||/rejected|denied/i.test(msg))return '지갑에서 요청을 취소했습니다.'
  return /[가-힣]/.test(msg)?msg.slice(0,230):'네트워크 응답이나 전송 시뮬레이션을 확인하지 못했습니다. 잔고와 수수료를 확인한 뒤 다시 조회하세요.'
}

export default function ChilizPage({route}:{route?:ChzPair}){
  const [pair]=useState<ChzPair>(()=>route||resume())
  const r=chzRoute(pair)
  const {evm,jupiter,wallet,connect,connectSolana,setSigning,working,prompt,signing}=useBridgeWallet()
  const owner=r.from.evm?evm?.address:jupiter
  const suggested=r.to.evm?evm?.address:jupiter
  const source=chainFor(r.from),symbol=r.send.symbol
  const currency=r.from.evm===4217?'USD':r.from.evm===6714?'gasDAI':source.gas
  const target=r.from.evm?{id:r.from.evm,name:r.from.name,
    add:async()=>({nativeCurrency:{name:currency,symbol:currency,decimals:r.from.evm===4217?6:18},rpcUrls:source.rpc,blockExplorerUrls:source.explorer?[source.explorer]:[]})}:undefined
  const ready=!!owner&&(!target||target.id===evm?.chain)
  const [custom,setCustom]=useState(false)
  const [input,setInput]=useState('')
  const recipient=(custom?input:suggested||'').trim()
  const [amount,setAmount]=useState('')
  const [policy,setPolicy]=useState<Awaited<ReturnType<typeof readLegacy>>>()
  const [readError,setReadError]=useState('')
  const [q,setQ]=useState<ChzReview>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [uncertain,setUncertain]=useState(false)
  const [list,setList]=useState<ChzRecord[]>([])
  const [refresh,setRefresh]=useState(0)
  const [claimHash,setClaimHash]=useState<string>()
  const circle=!!r.from.circle
  const claiming=circle&&claimHash!==undefined
  const pending=list.find(t=>t.sender===owner && t.status==='pending')
  const active=useRef(false),version=useRef(0)
  const key=prefix+'signing:'+owner
  const locked=busy||!!working||signing||!!prompt
  const disabled=locked||!!pending||uncertain
  const noSign=connectionTest()||!APP_CONFIG.enableMainnetBridge||!navigator.locks
  const gas=(v:bigint)=>q?.gasAsset?formatUnits(tempoCharge(v),6)+' '+q.gasAsset.symbol:formatUnits(v,r.from.evm?18:9)+' '+currency
  const bridgeFee=q?.feeAsset?formatUnits(q.fee,q.feeAsset.decimals)+' '+q.feeAsset.symbol:q?gas(q.fee):''
  const chz=(v:bigint,unit=symbol)=>formatUnits(v,decimals(r.from))+' '+unit
  useWalletTarget(claiming?undefined:target,busy)
  useLayoutEffect(()=>{
    setQ(undefined)
    setError('')
    version.current++
    return ()=>{version.current++}
  },[owner,evm?.chain,evm?.provider,wallet,recipient,amount,custom])
  useEffect(()=>{
    try{sessionStorage.setItem(last,JSON.stringify({from:pair.from,to:pair.to,path:pair.path}))}catch{}
    if(!r.ethereum)return
    let cancelled=false
    setReadError('')
    readLegacy(r).then(v=>{if(!cancelled)setPolicy(v)}).catch(e=>{if(!cancelled)setReadError(message(e))})
    return ()=>{cancelled=true}
  },[pair,refresh])
  useEffect(()=>{
    if(!q)return
    const t=setTimeout(()=>{setQ(undefined);setError('견적이 만료됐습니다. 다시 조회하세요.')},90000)
    return ()=>clearTimeout(t)
  },[q])
  useLayoutEffect(()=>{
    const load=()=>{
      setList([...records(evm?.address),...records(jupiter)].sort((a,b)=>b.time-a.time))
      try{setUncertain(!!owner&&!!localStorage.getItem(key))}catch{setUncertain(true)}
    }
    load()
    window.addEventListener('storage',load)
    return ()=>window.removeEventListener('storage',load)
  },[key,evm?.address,jupiter,refresh,owner])
  useEffect(()=>{
    if(!pending)return
    let cancelled=false
    let timer:ReturnType<typeof setTimeout>
    async function check(item:ChzRecord){
      try{
        const status=await receiptChz(item)
        if(cancelled)return
        if(status!=='pending'){
          localStorage.setItem(prefix+'tx:'+item.hash,JSON.stringify({...item,status}))
          setRefresh(n=>n+1)
          setQ(undefined)
          if(status==='confirmed'&&item.action==='send'&&circle&&item.path===pair.path&&item.from===pair.from&&item.to===pair.to)
            setClaimHash(item.hash)
          setNotice(status==='failed'?'출발 체인에서 거래가 실패했습니다.':
            item.action==='approve'?'승인이 확인됐습니다. 수수료를 다시 조회한 뒤 전송을 확인하세요.':
            '출발 거래가 확인됐습니다. 도착 체인에서 수령 내역을 확인하세요.')
          return
        }
      }catch{/* Temporary RPC failure must not release the pending transfer. */}
      if(!cancelled)timer=setTimeout(()=>void check(item),11000)
    }
    void check(pending)
    return ()=>{cancelled=true;clearTimeout(timer)}
  },[pending])
  async function act(){
    if(disabled||active.current)return
    if(!ready||!owner)return target?connect(target):connectSolana()
    if(!custom&&!recipient)return r.to.evm?connect():connectSolana()
    const rev=version.current
    active.current=true
    setBusy(true);setError('');setNotice('')
    try{
      const raw=chzAmount(r,amount)
      if(!q){
        const quote=await reviewChz(pair,owner,recipient,raw)
        if(version.current===rev)setQ(quote)
        return
      }
      function current(){
        if(!q||rev!==version.current||q.amount!==raw||q.account!==owner||q.recipient.toLowerCase()!==recipient.toLowerCase()||
           (r.to.key==='solana'&&q.recipient!==recipient)||connectionTest()||noSign||location.hash!=='#chiliz')
          throw Error('지갑, 수량 또는 수령 주소가 바뀌었습니다. 다시 확인하세요.')
      }
      current()
      setSigning(true)
      await withSigningLock(async()=>{
        if(localStorage.getItem(key)||records(owner).some(x=>x.status==='pending'))
          throw Error('처리 중인 거래가 있습니다. 전송 기록을 먼저 확인하세요.')
        let started=false
        try{
          const tx=await submitChz(q,evm?.provider,wallet,()=>{
            current()
            localStorage.setItem(key,String(Date.now()))
            started=true
          })
          const entry:ChzRecord={...tx,from:pair.from,to:pair.to,path:pair.path,sender:owner,recipient:q.recipient,
            approvedFee:q.feeApproval?bridgeFee:undefined,
            action:q.action,amount:formatUnits(q.amount,decimals(r.from)),time:Date.now(),status:'pending'}
          localStorage.setItem(prefix+'tx:'+entry.hash,JSON.stringify(entry))
          localStorage.removeItem(key)
          if(q.action==='send')setAmount('')
          setRefresh(n=>n+1)
        }catch(e){
          if(started){
            if((e as {code?:number})?.code===4001)localStorage.removeItem(key)
            else setUncertain(true)
          }
          throw e
        }
      })
    }catch(e){setError(message(e))}
    finally{
      if(q){setSigning(false);setQ(undefined)}
      active.current=false;setBusy(false)
    }
  }
  const min=policy?.minimum??minimumSnapshot
  const next=busy?'확인 중…':pending?'출발 거래 확인 중':!ready?(owner?'출발 체인으로 전환':'출발 지갑 연결'):
    !custom&&!recipient?'수령 지갑 연결':!q?'수수료 및 수령량 확인':q.feeApproval?bridgeFee+' 수수료 사용 승인':q.action==='approve'?symbol+' 사용 승인':symbol+' 전송 서명'
  return <section className="chz-panel">
    <header><strong>{symbol} {claiming?'수령':'전송'}</strong><span>{circle?'Circle CCTP V2':r.ethereum?'Chiliz Bridge':stationName(r.from.station)}</span></header>
    <div className="chz-pair">
      <div><small>출발 · {symbol}</small><b><Mark chain={r.from.name}/>{r.from.name}</b></div>
      <span aria-hidden="true">→</span>
      <div><small>도착 · {r.receive.symbol}</small><b><Mark chain={r.to.name}/>{r.to.name}</b></div>
    </div>
    <Provenance prefix="출발" asset={{chain:pair.from,address:r.from.address}}/>
    <Provenance prefix="도착" asset={{chain:pair.to,address:r.to.address}}/>
    {circle&&<>
      <small>표준 전송 후 Circle 확인을 기다립니다. 도착 체인에서 한 번 더 서명하며 {chainFor(r.to).gas} 가스비가 필요합니다.</small>
      <button className="chz-edit" type="button" disabled={locked||!!q} onClick={()=>{
        const previous=list.find(t=>t.path===pair.path&&t.from===pair.from&&t.to===pair.to&&t.action==='send'&&t.status==='confirmed')
        setClaimHash(claiming?undefined:previous?.hash||'')
      }}>{claiming?'새 전송으로 돌아가기':'전송한 USDC 수령 · 거래 해시로 조회'}</button>
    </>}
    {claiming?<CircleClaim key={claimHash} pair={pair} route={r} initial={claimHash}
      locked={disabled} blocked={noSign} setBusy={setBusy}/>:<>
    <label>보낼 수량
      <div className="chz-input"><input aria-label="보낼 수량" disabled={disabled||!!q} inputMode="decimal"
        placeholder="0.00" maxLength={80} value={amount} onChange={e=>setAmount(e.target.value)}/><b>{symbol}</b></div>
    </label>
    <BalanceAmount owner={owner} amount={amount} scope={pair.from+pair.to+refresh} assetKey={r.from.address}
      symbol={symbol} disabled={disabled||!!q} onChange={setAmount} read={()=>chzFunds(r,owner!)}
      estimate={r.from.address==='native'?async raw=>{
        const rounded=raw/quantum(r)*quantum(r)
        const quote=await reviewChz(pair,owner!,recipient,rounded)
        return {network:quote.gas,extra:r.ethereum?0n:quote.fee}
      }:undefined}/>
    {!r.ethereum&&<small>{precision(r)?'소수점 '+precision(r)+'자리까지 전송할 수 있습니다.':'정수 수량만 전송할 수 있습니다.'}</small>}
    {issuerNotice(r.from.station,r.to.station)&&<small>{issuerNotice(r.from.station,r.to.station)}</small>}
    {r.from.evm===202110&&<small>Dinari 거래 권한이 있는 지갑만 가능합니다. 가스비는 DGAS로, 전송 수수료는 VUSD로 지불합니다. 수수료만 별도로 승인하세요.</small>}
    {r.from.evm===4217&&<small>Tempo 가스비는 지갑에 설정한 결제 토큰으로 냅니다. 브릿지 수수료는 LZD 또는 지원되는 결제 토큰으로 별도 승인합니다.</small>}
    {r.from.evm===6714&&<small>Anubis 가스비는 gasDAI로, 브릿지 수수료는 DAI로 냅니다.</small>}
    {r.ethereum&&<div className="chz-summary">
      <p>{policy?.live?'최소 전송 수량':'최근 확인한 최소 수량'}<b>{chz(min)}</b></p>
      {!policy?.live&&<small>2026년 12월 23일 13시 09분(KST) 공식 조회 기준입니다. 실시간 최소 수량을 확인하지 못해 현재 기준과 다를 수 있습니다.</small>}
      {policy&&<p>브릿지 수수료<b>{gas(policy.fee)}</b></p>}
      {policy&&r.from.address==='native'&&<small>보낼 수량에서 브릿지 수수료를 차감합니다. 가스비는 별도입니다.</small>}
      {readError&&<small>{readError}</small>}
    </div>}
    {!r.from.station?.ondo&&!r.from.station?.compose&&!r.from.station?.legacy?.prime&&<label className="chz-custom"><input type="checkbox" checked={custom} disabled={disabled||!!q}
      onChange={e=>{setCustom(e.target.checked);setInput('')}}/>다른 지갑으로 받기</label>}
    <div className="chz-address">수령 주소 · {r.to.name}
      {custom?<input aria-label="수령 주소" autoComplete="off" spellCheck={false} disabled={disabled||!!q} value={input}
        onChange={e=>setInput(e.target.value)} placeholder={r.to.evm?'0x…':'Solana 지갑 주소'}/>:
        <code>{suggested||'수령 지갑을 연결하거나 주소를 입력하세요.'}</code>}
    </div>
    {q&&<div className="chz-summary" aria-live="polite">
      <p>예상 수령량<strong>{chz(q.expected,r.receive.symbol)}</strong></p>
      {!r.ethereum&&q.expected!==q.amount&&<p>{q.amount>q.expected?'전송 수량에서 차감':'추가 수령'}<b>{chz(q.amount>q.expected?q.amount-q.expected:q.expected-q.amount)}</b></p>}
      <p>{r.from.station?.fire||r.from.station?.ferry||r.from.station?.celer?'별도 네이티브 수수료':'브릿지 수수료'}<b>{bridgeFee}</b></p>
      {q.feeAsset&&<code>수수료 토큰 {q.feeAsset.address}</code>}
      <p>예상 {q.action==='approve'?'승인':'전송'} 가스비<b>{gas(q.gas)}</b></p>
      {q.action==='approve'?<>
        <small>이번 서명은 {q.feeApproval?bridgeFee+' 수수료':chz(q.amount)} 사용 승인입니다. 승인 후 전송을 한 번 더 확인합니다.</small>
        <code>승인 대상 {q.spender}</code>
      </>:<code>전송 계약 {q.target}</code>}
      <button className="chz-edit" disabled={disabled} onClick={()=>setQ(undefined)}>수량과 주소 수정</button>
    </div>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {q&&noSign&&<p role="alert">테스트 모드 또는 서명을 지원하지 않는 환경입니다.</p>}
    {uncertain&&<div role="alert">지갑 요청 결과가 확인되지 않았습니다. 지갑 기록을 먼저 확인하세요.
      <button disabled={locked} onClick={()=>{localStorage.removeItem(key);setUncertain(false);setQ(undefined)}}>중복 거래가 없음을 확인했습니다</button>
    </div>}
    <button className="bridge-primary-cta" disabled={disabled||!!q&&noSign} onClick={()=>void act()}>{next}</button>
    </>}
    <details><summary>토큰 주소와 전송 방식</summary>
      <code>출발 · {r.from.address==='native'?'네이티브 '+symbol:r.from.address}</code>
      <code>도착 · {r.to.address==='native'?'네이티브 '+r.receive.symbol:r.to.address}</code>
      {r.from.station&&<code>출발 브릿지 · {r.from.station.adapter}</code>}
      {r.from.station?.hub&&<><code>Frax 전송 계약 · {remoteHop}</code><code>Fraxtal OFT · {r.from.station.hub}</code></>}
      {r.from.station?.ondo&&<code>Ondo 메신저 · {r.from.station.ondo}</code>}
      {r.to.station&&<code>도착 브릿지 · {r.to.station.adapter}</code>}
      {circle?<><code>출발 브릿지 · {r.from.circle?.messenger}</code><code>수령 계약 · {r.to.circle?.transmitter}</code>
        <small>발행사가 출발 체인에서 USDC를 소각하고 도착 체인에서 발행합니다. 표준 수수료가 0인 경우에만 진행합니다.</small></>:
        <small>도착 체인에서 자동 지급됩니다. 거래소 입금 주소는 해당 브릿지 입금을 지원하는지 먼저 확인하세요.</small>}
    </details>
    <details open={list.length>0}><summary>전송 기록 · 이 브라우저</summary>
      {!list.length&&<small>연결한 지갑의 기록이 없습니다.</small>}
      {list.slice(0,15).map(e=>{
        const saved=chzRoute(e)
        return <div className="chz-entry" key={e.hash}>
          <b>{saved.from.name} → {saved.to.name} · {e.approvedFee?'수수료 '+e.approvedFee:e.amount+' '+saved.send.symbol}</b>
          <small>{e.action==='approve'?'사용 승인':'출발 거래'} · {e.status==='pending'?'확인 중':e.status==='failed'?'실패':'확인됨'}</small>
          {chainFor(saved.from).explorer&&<a target="_blank" rel="noopener noreferrer" href={chainFor(saved.from).explorer+'/tx/'+e.hash}>거래 확인</a>}
          {saved.from.circle&&e.action==='send'&&e.status==='confirmed'&&
            (e.from===pair.from&&e.to===pair.to&&e.path===pair.path?
              <button type="button" className="chz-edit" disabled={locked||!!q} onClick={()=>setClaimHash(e.hash)}>USDC 수령 확인</button>:
              <small>같은 경로의 Circle USDC에서 수령할 수 있습니다.</small>)}
          {saved.from.station?.fire&&e.action==='send'&&e.status==='confirmed'&&
            <button type="button" className="chz-edit" disabled={locked||!!q} onClick={async()=>{
              setBusy(true);setError('');setNotice('')
              try{setNotice(await fbtcStatus(e)?'FBTC 도착 체인 발행이 확인됐습니다.':'아직 FBTC 도착이 확인되지 않았습니다.')}
              catch(err){setError(message(err))}finally{setBusy(false)}
            }}>FBTC 수령 확인</button>}
          {saved.from.station?.gyfi&&e.action==='send'&&<a target="_blank" rel="noopener noreferrer" href={'https://ccip.chain.link/tx/'+e.hash}>도착 추적</a>}
          {!saved.from.circle&&!saved.ethereum&&!saved.from.station?.fire&&(!saved.from.station?.portal||saved.from.station.pyusd)&&!saved.from.station?.gyfi&&
            !saved.from.station?.celer&&!saved.from.station?.ferry&&!saved.from.station?.hopBridge&&e.action==='send'&&<a target="_blank" rel="noopener noreferrer" href={'https://layerzeroscan.com/tx/'+e.hash}>도착 추적</a>}
        </div>
      })}
    </details>
  </section>
}
