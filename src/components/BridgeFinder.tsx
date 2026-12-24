import { reviewedOn, reviews, statusLabels, type Review } from '../lib/routeReviews'
import { useEffect, useMemo, useState } from 'react'
import type { Token } from '../lib/liCatalog'
import {
  connectedTransfers, findCoins, liOption, shortAsset, tokenList, type Asset, type Candidate, type Coin,
  type Launch, type Selection, type Chain, wethQuote,
} from '../lib/bridgeFinder'
import type { ShortcutProps } from '../lib/recentRoutes'
import { BridgeHistoryPanel } from './BridgeHistoryPanel'
import { useWalletTarget } from './BridgeWallet'
import { identify, rank } from '../lib/assetIdentity'
import { makeCoinDirectory } from '../lib/coinDirectory'
import { CoinChooser } from './CoinChooser'
import { Badge, Provenance, Visibility, useUnverified } from './AssetStatus'
import { CcipPicker } from './CcipPicker'
import { Mark } from './Mark'
import { RecentRoutes } from './RecentRoutes'
import { useFinderCatalog } from './useFinderCatalog'
import './ZetaBridgePage.css'
import './BridgeFinder.css'

type Props = {
  value: Selection
  change: (value: Selection)=>void
  start: (launch: Launch)=>void
  locked: boolean
  openRoute: ShortcutProps['openRoute']
  tools: React.ReactNode
}

const assetLabel = (asset: Asset) => shortAsset(asset.address) === '네이티브' ? '네이티브' : asset.address

function ReviewList({chains,change,locked}:Pick<Props,'change'|'locked'> & {chains:Map<string,Chain>}) {
  const showUnknown=useUnverified()
  const identity=(r:Review)=>identify({chain:r.src,address:r.token})
  const [open,setOpen]=useState(false)
  const [term,setTerm]=useState('')
  const [filter,setFilter]=useState('')
  const [limit,show]=useState(15)
  const rows=useMemo(()=>{
    if(!open)return []
    const tokens=term.toLowerCase().trim().split(/\s+/)
    return reviews.filter(r=>{
      if((!showUnknown&&identity(r).kind==='unknown')||(filter&&r.state!==filter))return false
      const text=[r.symbol,r.token,...r.targets,...[r.src,r.dst].map(id=>chains.get(id)?.terms||id)].join(' ').toLowerCase()
      return tokens.every(t=>text.includes(t))
    }).sort((a,b)=>rank[identity(a).kind]-rank[identity(b).kind]||a.symbol.localeCompare(b.symbol)||a.src.localeCompare(b.src)||a.dst.localeCompare(b.dst))
  },[open,term,filter,chains,showUnknown])
  return <details className="finder-route finder-index" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>코인별 지원 현황 <small>재검토한 {reviews.length.toLocaleString('ko-KR')}개 조합</small></summary>
    {open&&<>
      <p>{reviewedOn}에 확인한 출발·도착 체인과 토큰 주소 기준입니다. ‘경로 없음’은 확인한 경로로 전송할 수 없는 경우, ‘조사 중’은 판단할 정보가 부족한 경우입니다.</p>
      <div className="finder-line finder-preview">
        <input type="search" aria-label="지원 현황 검색" placeholder="코인, 체인, 주소" value={term} onChange={e=>{setTerm(e.target.value);show(15)}}/>
        <select aria-label="지원 상태" value={filter} onChange={e=>{setFilter(e.target.value);show(15)}}>
          <option value="">전체 상태</option>
          {Object.entries(statusLabels).map(([code,name])=><option key={code} value={code}>{name}</option>)}
        </select>
      </div>
      <Visibility disabled={locked}/>
      <p role="status">{rows.length?rows.length.toLocaleString('ko-KR')+'개 · 선택하면 해당 경로를 표시합니다.':'재검토 목록에 일치하는 항목이 없습니다.'}</p>
      {rows.slice(0,limit).map(r=><button key={r.src+r.dst+r.token} type="button" disabled={locked} className="finder-line review-item" onClick={()=>{
        change({from:r.src,to:r.dst,token:r.token})
        setOpen(false)
        document.getElementById('finder-title')?.scrollIntoView({block:'start'})
      }}>
        <span><b>{r.symbol}</b> <Badge info={identity(r)}/> <small>{shortAsset(r.token)}</small><small>{chains.get(r.src)?.name} → {chains.get(r.dst)?.name}</small></span>
        <b className={'review-state '+r.state}>{statusLabels[r.state]}</b>
      </button>)}
      {limit<rows.length&&<button type="button" className="finder-mode" onClick={()=>show(limit+25)}>더 보기</button>}
    </>}
  </details>
}

function ReviewNote({review,alternative}:{review:Review;alternative:boolean}){
  const unavailable=review.state==='none'||review.state==='pending'
  return <aside className={'review-note '+review.state} role="status">
    <div className="finder-line"><strong className={'review-state '+review.state}>{statusLabels[review.state]}</strong><small>{reviewedOn} 확인</small></div>
    <p>{review.reason}</p>
    {unavailable&&alternative&&<p>아래 전송 경로는 수령 토큰 주소가 다릅니다. 같은 티커라도 주소를 확인하세요.</p>}
    {review.targets.length>0&&<details className="finder-token"><summary>검토한 수령 토큰 주소</summary>
      {review.targets.map(t=><code key={t}>{assetLabel({symbol:review.symbol,address:t})}</code>)}
    </details>}
  </aside>
}

function QuotePreview({from,to,locked,onReady}:{from:Token;to:Token;locked:boolean;onReady?:(until:number)=>void}){
  const [amount,change]=useState('')
  const [hint,setHint]=useState('')
  const [busy,setBusy]=useState(false)
  async function preview(){
    onReady?.(0)
    setBusy(true)
    try{
      const q=await (await import('../lib/liEngine')).quote({from,to,amount,order:'RECOMMENDED'})
      onReady?.(Date.now()+60000)
      setHint(q.label+' · 예상 '+q.expected+' '+to.symbol+' · 최소 '+q.minimum+' '+to.symbol+
        (q.gas.length?' · 예상 가스비 '+q.gas.join(', '):'')+' · 전송 전 지갑으로 다시 견적을 확인하세요.')
    }catch(e){
      setHint(e instanceof Error&&/[가-힣]/.test(e.message)?e.message:'지금 견적을 가져오지 못했습니다. 잠시 후 다시 확인하세요.')
    }finally{setBusy(false)}
  }
  return <div className="finder-preview">
    <div className="finder-line">
      <input aria-label="견적용 수량" placeholder={from.symbol+' 수량'} inputMode="decimal" autoComplete="off"
        disabled={locked||busy} value={amount} onChange={e=>{change(e.target.value);setHint('');onReady?.(0)}}/>
      <button type="button" className="finder-next" disabled={locked||busy||!amount} onClick={preview}>{busy?'조회 중':'견적 미리보기'}</button>
    </div>
    {hint&&<p role="status">{hint}</p>}
  </div>
}

function CandidateRow({path,source,chain,start,locked,children}:Pick<Props,'start'|'locked'> & {
  path: Candidate; source: Asset; chain: Chain; children?: React.ReactNode
}) {
  const { project, name, note, receive, launch, documentation } = path
  const [eligible,allow]=useState(false)
  const [checking,check]=useState(false)
  const [message,inform]=useState('')
  async function probe(){
    if(launch?.type!=='chiliz')return
    check(true)
    try{
      await (await import('../lib/chzTransfer')).probeConditional(launch)
      allow(true)
      inform('최소 단위 견적이 확인됐습니다. 보낼 수량으로 한도를 다시 확인하세요.')
    }catch(e){
      inform(e instanceof Error&&/[가-힣]/.test(e.message)?e.message:'한도를 확인하지 못했습니다. 잠시 후 다시 조회하세요.')
    }finally{check(false)}
  }
  const title = project ? project + ' 공식 브릿지' : name
  return <article className="finder-route">
    <div className="finder-line">
      <div>
        <strong>{title}</strong>
        {project && launch && <span className="finder-method">{name}</span>}
        <p>{note}</p>
      </div>
      {path.conditional&&!eligible?<button type="button" className="finder-next" disabled={locked||checking} onClick={probe}>
        {checking?'조회 중':'한도 재조회'}</button>:launch ? <button type="button" className="finder-next" disabled={locked}
        aria-label={title+' 선택'+(receive ? ' · '+receive.symbol+' 수령' : '')}
        onClick={()=>start(launch)}>선택</button> : null}
    </div>
    {message&&<p role="status">{message}</p>}
    {children}
    {receive&&!children&&<Provenance prefix={'도착 · '+chain.name} asset={{chain:chain.id,address:receive.address}}/>}
    {receive ? <details className="finder-token">
      <summary>{identify({chain:chain.id,address:receive.address}).kind!=='unknown'&&<Mark token={receive.symbol} chain={chain.name}/>}<b>{receive.symbol}</b>
        <span>{shortAsset(receive.address)}</span><span className="finder-more">주소 확인</span></summary>
      <div>출발 · {source.symbol}<code>{assetLabel(source)}</code></div>
      <div>도착 · {receive.symbol}<code>{assetLabel(receive)}</code></div>
      {launch?.type === 'transfer' && launch.route.adapter && <div>출발 어댑터<code>{launch.route.adapter}</code></div>}
    </details> : !children && <small>도착 토큰은 경로 조회 시 확인합니다.</small>}
    {documentation && !locked && <footer><a href={documentation} rel="noopener noreferrer" target="_blank">공식 안내</a></footer>}
  </article>
}

export function BridgeFinder({ value,change,start,locked,openRoute,tools }: Props) {
  const { data,chains,from,to,sync } = useFinderCatalog(value,locked)
  const same = !!from && from===to
  const evm = from?.evm ? from : to
  useWalletTarget(evm?.evm ? {id:evm.evm,name:evm.name} : undefined,false)
  const showUnknown=useUnverified()
  const directory=useMemo(()=>makeCoinDirectory(chains,data),[chains,data])
  const coins=useMemo(()=>from&&to?findCoins(from,to,data):[],[data,from,to])
  const selected=useMemo(()=>{
    const entry=directory.get(value.from)?.get(value.token)
    if(entry)return entry
    const item=coins.find(c=>c.id===value.token)
    if(item)return {chain:value.from,id:item.id,address:item.address,symbol:item.symbol,kind:identify({chain:value.from,address:item.address}).kind}
  },[directory,coins,value.from,value.token])
  const hiddenSource=!!selected&&!showUnknown&&selected.kind==='unknown'
  const source=hiddenSource?undefined:selected
  const coin=useMemo<Coin|undefined>(()=>{
    if(!source||!to)return
    // Issuer-only entries must never inherit a namesake's routes or quote input.
    return coins.find(c=>c.id===source.id)??{...source,routes:[],aliases:new Set([source.symbol])}
  },[coins,source,to])
  const allowed=(address:string,chain=value.to)=>showUnknown||identify({chain,address}).kind!=='unknown'
  const hiddenTarget=value.receive&&!allowed(value.receive)
  useEffect(()=>{
    if(!locked&&(hiddenSource||hiddenTarget))change({...value,token:hiddenSource?'':value.token,
      symbol:hiddenSource?undefined:value.symbol,receive:undefined})
  },[hiddenSource,hiddenTarget,value,locked,change])
  const targets = useMemo(()=>to && coin?.li ? tokenList(data,to) : [],[to,data,coin])
  const receiveOptions = useMemo(()=>targets.map(t=>({
    value:t.address,asset:{chain:to!.id,address:t.address},label:t.symbol,terms:[t.address,t.name,t.coinKey].join(' '),token:t.symbol,chain:to?.name,
    detail:shortAsset(t.address),
  })),[targets,to])
  const quote = from && to && coin && liOption(from,to,coin,targets,value.receive)
  const li=quote?.receive&&!allowed(quote.receive.address)?{receive:undefined,launch:undefined}:quote
  const paths = coin?.routes.filter(p=>!p.receive||allowed(p.receive.address)) || []
  const local = paths.filter(p=>p.launch&&!p.conditional)
  const conditional=paths.filter(p=>p.launch&&p.conditional)
  const journey=useMemo(()=>connectedTransfers(coin,chains,data),[coin,chains,data])
  const steps=journey?.every((leg,i)=>allowed(leg.receive,coin!.journey![i].to))?journey:undefined
  const suppressed=(coin?.routes.length??0)-paths.length+Number(!!journey&&!steps)+Number(!!quote?.receive&&!li?.receive)
  const reviewed=coin?.review
  const quoteStep=coin?.journey?.[1]?.path==='lifi:weth-bsc'
  const [until,allowFirst]=useState(0)
  useEffect(()=>{ allowFirst(0) },[value.from,value.to,value.token])
  useEffect(()=>{
    if(!until)return
    const timer=setTimeout(()=>allowFirst(0),Math.max(0,until-Date.now()))
    return ()=>clearTimeout(timer)
  },[until])
  const count = local.filter(p=>!(p.launch?.type==='transfer'&&p.launch.route.dln)).length + (steps&&!quoteStep?1:0)
  const onlyReview=reviewed&&(reviewed.state==='access'||!count)
    ? reviewed.state==='none'?'없음':statusLabels[reviewed.state]
    : undefined
  return <>
    <section className="finder-form zeta-main" aria-labelledby="finder-title">
      <CoinChooser {...{value,change,locked,chains,data,coins,source,directory,showUnknown}}/>
      <div className="asset-filter">
        <details className="asset-guide"><summary>발행 구분 기준</summary>
          <p>체인과 전체 주소를 대조합니다. 공식 발행은 발행처가 확인된 자산과 네이티브 코인입니다. 브릿지 발행은 다른 체인의 자산을 나타내는 토큰입니다.</p>
          <p>브릿지 등록만으로 원본의 진위나 상환이 보장되지는 않습니다. 미검증은 발행 근거를 확인하지 못한 주소입니다. 전송 전 도착 주소를 확인하세요.</p>
        </details>
        <Visibility disabled={locked}/>
      </div>
      {sync}
    </section>
    <section className="finder-results" aria-label="경로 목록">
      <div className="finder-line">
        <h2 aria-live="polite">{same ? '변환 방법' : '브릿지 경로'} {coin && <span className={onlyReview?reviewed?.state:undefined}>{onlyReview||count|| (suppressed?'미검증 숨김':conditional.length?'한도 확인':li?'견적 확인':'없음')}</span>}</h2>
        {coin && <small>{coin.symbol} → {to?.name}</small>}
      </div>
      {coin && to ? <>
        {!!suppressed&&<p className="finder-hint">수령 토큰이 미검증인 경로 {suppressed}개를 숨겼습니다. ‘미검증 포함’을 켜면 볼 수 있습니다.</p>}
        {!reviewed&&!li&&!coin.routes.length&&!coin.journey&&<p className="finder-empty" role="status">경로 없음 · 이 주소로 확인된 전송 경로가 없습니다. 같은 티커의 다른 주소와 구분하세요.</p>}
        {showUnknown&&identify({chain:value.from,address:coin.address}).kind==='unknown'&&<p className="asset-note">발행처를 확인하지 못한 토큰입니다. 전송 전 발행처와 전체 주소를 대조하세요.</p>}
        {reviewed&&<ReviewNote review={reviewed} alternative={count>0}/>}
        {local.map(path=><CandidateRow key={path.key} path={path} source={coin} chain={to} start={start} locked={locked}/>)}
        {steps&&<article className="finder-route finder-stages">
          <div className="finder-line"><strong>{steps.slice(0,-1).map(x=>x.to).join(' · ')} 경유</strong><span className="finder-method">{steps.length}회 전송</span></div>
          {steps[steps.length-1].launch.type==='plus'&&<p>도착 자산은 Wormhole 래핑 토큰입니다. 기존 NTT 토큰과 주소가 다릅니다. 먼저 수령 주소를 확인하세요.</p>}
          {steps[0].symbol==='FXS'&&<p>Base에서 받는 자산은 WFRAX입니다. 이전 Base FXS와 주소가 다릅니다. Fraxtal에서 다음 전송에 쓸 FRAX 가스비를 남기세요.</p>}
          <p>각 단계를 따로 진행합니다. 본인 지갑에 입금된 것을 확인한 뒤 이 화면으로 돌아와 실제 받은 수량으로 다음 단계를 여세요. 각 체인에 가스비가 필요합니다.</p>
          {quoteStep&&<>
            <p>먼저 Ethereum → BNB Chain 견적을 확인하면 60초 동안 1단계를 열 수 있습니다. 교환과 수수료가 포함될 수 있으며, 2단계에서 견적이 바뀌거나 경로가 사라질 수 있습니다.</p>
            <QuotePreview key={value.from+value.token} {...wethQuote} locked={locked} onReady={allowFirst}/>
          </>}
          {steps.map((leg,i)=><div className="finder-line" key={i}>
            <div><b>{leg.from} → {leg.to}</b><small>{leg.name} · {leg.symbol} → {leg.end}</small>
              <Provenance prefix="도착" asset={{chain:coin.journey![i].to,address:leg.receive}}/></div>
            <button type="button" className="finder-next" disabled={locked||i===0&&quoteStep&&!until} onClick={()=>{if(i!==0||!quoteStep||until>Date.now())start(leg.launch)}}>{i+1}단계 열기</button>
          </div>)}
          <details className="finder-token"><summary>단계별 토큰 주소 확인</summary>
            {steps[0].from}<code>{assetLabel({address:steps[0].token,symbol:steps[0].symbol})}</code>
            {steps.map((leg,i)=><div key={i}>{leg.to}<code>{assetLabel({address:leg.receive,symbol:leg.end})}</code></div>)}</details>
        </article>}
        {conditional.map(path=><CandidateRow key={[value.from,value.to,path.key].join('/')} path={path} source={coin} chain={to} start={start} locked={locked}/>)}
        {li && <CandidateRow path={{key:'li',name:reviewed&&['none','pending'].includes(reviewed.state)?'다른 코인으로 교환 견적':'LI.FI',note:'토큰 교환이 포함될 수 있습니다. 수량을 입력해 가능한 경로를 먼저 확인하세요.',...li}}
          source={coin} chain={to} start={start} locked={locked}>
          <div className="zeta-main">
            <CcipPicker key={coin.id} label="LI.FI 수령 코인" value={li.receive?.address || ''} pageSize={40}
              options={receiveOptions} disabled={locked || !targets.length} placeholder="수령할 코인을 선택하세요"
              onChange={receive=>change({...value,receive})}/>
          </div>
          {li.receive&&coin.li&&<QuotePreview key={[value.from,value.to,coin.id,li.receive.address].join('/')} from={coin.li} to={li.receive} locked={locked}/>}
        </CandidateRow>}
        {count>0 && <p className="finder-hint">{same ? '선택 후 수량을 입력하고 변환 조건을 확인하세요.' :
          '경로를 선택하면 수량과 수수료를 확인할 수 있습니다. 실제 전송 가능 여부는 견적과 계약 확인 후 결정됩니다.'}</p>}
      </> : <p className="finder-empty" role="status">{
        !from ? value.symbol ? '출발 체인에서 발행처와 토큰 주소를 확인하고 선택하세요.' : '코인이나 출발 체인을 먼저 선택하세요.' :
        !to ? source ? '도착 체인을 선택하면 경로와 수령 코인을 확인할 수 있습니다.' : '보낼 코인을 선택하면 도착 체인 후보가 표시됩니다.' :
        !coins.length ? same ? '이 체인에서 확인된 랩·언랩 코인이 없습니다.' : '경로 없음 · 현재 목록에서 이 방향으로 보낼 수 있는 코인이 없습니다. 체인을 바꾸거나 목록을 갱신하세요.' :
        value.token ? '선택한 주소를 현재 목록에서 찾을 수 없습니다. 코인을 다시 선택하세요.' :
        '보낼 코인을 선택하면 '+(same ? '변환 방법이' : '이용할 수 있는 경로가')+' 표시됩니다.'
      }</p>}
    </section>
    <ReviewList chains={chains} change={change} locked={locked}/>
    <RecentRoutes current="finder" disabled={locked} openRoute={openRoute}/>
    {tools}
    <BridgeHistoryPanel/>
  </>
}
