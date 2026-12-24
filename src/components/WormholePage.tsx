import {useCatalogSync} from './CatalogSync'
import {useEffect,useRef,useState} from 'react'
import {formatUnits} from 'viem'
import LiBridgePage from './LiBridgePage'
import {CcipPicker} from './CcipPicker'
import {BalanceAmount} from './BalanceAmount'
import {connectionTest,useBridgeWallet,useWalletTarget} from './BridgeWallet'
import {withSigningLock} from '../lib/ccipPending'
import {APP_CONFIG} from '../config'
import type {ShortcutProps} from '../lib/recentRoutes'
import type {Launch} from '../lib/bridgeFinder'
import { plusKey } from '../lib/assetIdentity'
import { Provenance } from './AssetStatus'
import {net,wttReceipt,options,idOf,fromList,toList,customToken,type Kind,type PlusChain} from '../lib/whCatalogPlus'
import {attach,choicesFor,connected,walletName,type Connections} from '../lib/whWallets'
import type {Job,Draft} from '../lib/whFlow'
import type {Stage} from '../lib/whStages'
import './WormholePlus.css'

type Mode='evm'|'WTT'|'NTT'|'claim'
const modes:Record<Mode,string>={evm:'EVM WTT',WTT:'Solana 등 WTT',NTT:'NTT',claim:'수령·기록'}
const lastKey='bridge:wh-plus:view'
type Fields={from:string;to:string;token:string;amount:string;hash:string;kind:Kind}
type Receipt=Fields&{sender:string;recipient:string;symbol:string;time:number;status:string;destHash?:string}
const prefix='bridge:wh-plus:tx:'
function historyRows(){
  try{return Object.keys(localStorage).filter(k=>k.startsWith(prefix)).flatMap(k=>{
    try{const r=JSON.parse(localStorage.getItem(k)!) as Receipt
      if(!r.hash||!net(r.from)||!net(r.to)||!['NTT','WTT'].includes(r.kind))return []
      return [r]}catch{return []}
  }).sort((x,y)=>y.time-x.time)}catch{return []}
}
function first(kind:Kind,from:string,to:string):Fields {
  const list=options(kind,from,to)
  return {kind,from,to,token:idOf(list.find(t=>t.symbol==='W'&&t.src&&(t.address.startsWith('85VB')||t.dst?.address.startsWith('85VB')))||list[0]),hash:'',amount:''}
}
function targetFor(n:PlusChain){
  return {id:n.id,name:n.name,add:async()=>({nativeCurrency:{name:n.symbol,symbol:n.symbol,decimals:n.decimals},
    rpcUrls:n.rpc,...(n.explorer?{blockExplorerUrls:[n.explorer]}:{})})}
}
function readable(e:unknown){
  const m=e instanceof Error?e.message:''
  if(/reject|denied|4001/i.test(m))return '지갑에서 거절했습니다.'
  if(/[가-힣]/.test(m)&&!/https?:/.test(m))return m.slice(0,180)
  if(/wrapped|unregistered|not attested|not a valid (mint|token)/i.test(m))return '이 두 체인에 등록된 동일 원본 토큰이 없습니다.'
  if(/insufficient|funds|gas|lamports/i.test(m))return '가스비와 토큰 잔고, 수령 계정 생성 비용을 확인하세요.'
  return '지원 경로, 네트워크 응답 또는 거래 시뮬레이션을 확인할 수 없습니다. 서명을 중단했습니다.'
}
const defaultView=():Mode=>{try{const k=sessionStorage.getItem(lastKey);if(k&&Object.keys(modes).includes(k))return k as Mode}catch{}return 'WTT'}
type Initial = Extract<Launch,{type:'plus'}> | 'claim' | 'evm' | 'manual'
export default function WormholePage({initial,...props}:ShortcutProps & {initial?:Initial}){
  const [mode,set]=useState<Mode>(()=>props.request ? 'evm' :
    initial==='manual' ? 'WTT' : typeof initial==='string' ? initial : initial?.kind || defaultView()),[busy,setBusy]=useState(false)
  const [load,setLoad]=useState<Fields|undefined>(()=>{
    if(initial==='manual')return {...first('WTT','Ethereum','Solana'),token:'custom:'}
    if(typeof initial==='object')return {kind:initial.kind,from:initial.from,to:initial.to,token:initial.token,amount:'',hash:''}
  })
  const {signing,working,prompt}=useBridgeWallet()
  function show(m:Mode,r?:Fields){
    if(busy||working||signing||prompt)return
    setLoad(r);set(m)
  }
  useEffect(()=>{if(props.request?.protocol==='wormhole')show('evm')},[props.request])
  useEffect(()=>{try{sessionStorage.setItem(lastKey,mode)}catch{}},[mode])
  const [links,setLinks]=useState<Connections>({})
  return <>
    {!props.guided && <nav className="wh-tabs" aria-label="Wormhole 방식">
      {(Object.keys(modes) as Mode[]).map(k=><button key={k} aria-pressed={mode===k} disabled={busy||signing||!!working||!!prompt} onClick={()=>show(k)}>{modes[k]}</button>)}
    </nav>}
    {mode==='evm'?<LiBridgePage wormhole {...props}/>:<Plus key={mode+(load?.hash||'')} mode={mode} initial={load} show={show} setBusy={setBusy} links={links} setLinks={setLinks}/>}
  </>
}
type Review={j:Job;seq:AsyncGenerator<Stage>;part:Stage;time:number;count:number}
function Plus({mode,initial,show,setBusy,links,setLinks}:{mode:Exclude<Mode,'evm'>;initial?:Fields;
  show:(m:Mode,f?:Fields)=>void;setBusy:(v:boolean)=>void;links:Connections;setLinks:(v:Connections)=>void}){
  const claim=mode==='claim',cache='bridge:wh-plus:form:'+mode
  const [form,setForm]=useState<Fields>(()=>{
    if(initial)return initial
    try{
      const s=JSON.parse(sessionStorage.getItem(cache)||'null')
      if(s&&fromList(s.kind).some(n=>n.key===s.from)&&(claim?net(s.to)&&s.to!==s.from:
        s.kind===mode&&toList(s.kind,s.from).some(n=>n.key===s.to)&&(options(s.kind,s.from,s.to).some(t=>idOf(t)===s.token)||mode==="WTT"&&customToken(net(s.from),s.token))))return s
    }catch{}
    return first(mode==='NTT'?'NTT':'WTT','Ethereum','Solana')
  })
  const {kind,from,to,amount,hash,token}=form,a=net(from),b=net(to),active=claim?b:a
  const manual=!claim&&kind==='WTT'&&token.startsWith('custom:')
  const rows=options(kind,from,to),item=manual?customToken(a,token):rows.find(t=>idOf(t)===token)
  const targetToken=item&&(item.dst??(kind==='WTT'?wttReceipt(from,to,item.address):undefined))
  const sh=useBridgeWallet(),src=connected(a,sh,links),dst=connected(b,sh,links),signer=claim?dst:src
  const draft:Draft={...form,sender:src?.address||'',recipient:dst?.address||''}
  const [work,busy]=useState(''),[note,say]=useState(''),[review,setReview]=useState<Review>()
  const [saved,setSaved]=useState(historyRows)
  const [sent,setSent]=useState('')
  const pendingKey='bridge:wh-plus:pending:'+active.key+':'+(signer?.address||'')+':'+(claim?from+':'+hash:'send')
  const readPending=()=>{try{return localStorage.getItem(pendingKey)||''}catch{return '저장 공간을 확인하세요.'}}
  const [pending,setPending]=useState(readPending)
  useEffect(()=>{
    const update=()=>setPending(readPending())
    update();window.addEventListener('storage',update)
    return ()=>window.removeEventListener('storage',update)
  },[pendingKey])
  function markPending(text:string){
    if(text)localStorage.setItem(pendingKey,text)
    else localStorage.removeItem(pendingKey)
    setPending(text)
  }
  async function release(){
    if(!pending||lock||!confirm('지갑과 탐색기에서 해당 거래의 처리 결과를 확인했나요? 이 화면의 대기 잠금만 풉니다. 제출된 거래는 취소되지 않습니다.'))return
    await run('대기 해제 중…',()=>withSigningLock(async()=>{
      if(readPending()!==pending)throw Error('거래 상태가 바뀌었습니다. 새로고침하세요.')
      markPending('');reset();say('이 브라우저의 대기 잠금을 해제했습니다.')
    }))
  }
  const [picker,pick]=useState('')
  const lock=!!work||!!sh.working||sh.signing||!!sh.prompt
  const sync=useCatalogSync({
    scope:'wh:'+kind+':'+from+':'+to,
    paused:lock||!!review,
    read:async signal=>(await import('../lib/whPlusSync')).syncPlus(kind,from,to,signal),
  })
  const switchNeeded=active.platform==='Evm'&&!!sh.evm&&sh.evm.chain!==active.id
  useWalletTarget(active.platform==='Evm'?targetFor(active):undefined,!!work)
  const seq=useRef(0)
  function reset(){seq.current++;setReview(undefined);say('');setSent('');pick('')}
  function change(fields:Partial<Fields>){reset();setForm(v=>({...v,...fields}))}
  useEffect(()=>{try{sessionStorage.setItem(cache,JSON.stringify(form))}catch{}},[form,cache])
  useEffect(()=>{reset();return ()=>{seq.current++}},[sh.evm?.address,sh.evm?.chain,sh.evm?.provider,sh.wallet,sh.jupiter,links])
  useEffect(()=>{if(!review)return
    const id=setTimeout(()=>{if(!work){setReview(undefined);say('검토 시간이 만료됐습니다. 같은 거래를 다시 조회하세요.')}},Math.max(0,review.time+75000-Date.now()))
    return ()=>clearTimeout(id)},[review,work])
  async function run(title:string,fn:()=>Promise<void>){
    if(lock)return
    busy(title);setBusy(true);say('')
    try{await fn()}catch(e){say(readable(e))}finally{busy('');setBusy(false)}
  }
  function save(r:Receipt){
    try{localStorage.setItem(prefix+r.from+':'+r.hash,JSON.stringify(r));setSaved(historyRows())}
    catch{throw Error('거래 번호를 별도로 보관하세요. '+r.hash)}
  }
  function wallet(n:PlusChain){
    const l=connected(n,sh,links)
    const shared=n.platform==='Evm'||n.key==='Solana'
    const choices=picker===n.key?choicesFor(n):[]
    return <div className="wh-wallet"><span>{n.name} · {l?.name||'지갑'}</span>
      <code>{l?.address||(shared?'상단 공통 지갑에서 연결하세요.':'연결 필요')}</code>
      {!shared&&(l?<button disabled={lock} onClick={()=>{setLinks({...links,[n.key]:undefined})}}>연결 해제</button>:
        <button disabled={lock} onClick={()=>pick(picker===n.key?'':n.key)}>{picker===n.key?'닫기':'지갑 선택'}</button>)}
      {!l&&picker===n.key&&<div>{choices.map((w,i)=><button disabled={lock} key={i} onClick={()=>void run('지갑 연결 중…',async()=>{
        const linked=await attach(n,w);setLinks({...links,[n.key]:linked});pick('')
      })}>{walletName(n,w)} 연결</button>)}
        {!choices.length&&<small>{n.name} 메인넷을 지원하는 {n.key==='Near'?'Sender':n.key==='Algorand'?'AlgoSigner':n.platform==='Cosmwasm'?'Keplr 또는 Leap':'Wallet Standard 지갑'}을 찾지 못했습니다.</small>}</div>}
    </div>
  }
  function pair(x:string,y:string){
    if(claim){change({from:x,to:y,hash:''});return}
    const next=first(kind,x,y)
    const sameAsset=options(kind,x,y).find(t=>x===from?t.address===item?.address:
      t.src?t.src.manager===item?.dst?.manager:t.origin===item?.origin&&t.symbol===item?.symbol)
    if(sameAsset)next.token=idOf(sameAsset)
    change(next)
  }
  function chains(source:boolean){
    const avail=source?fromList(kind):claim&&kind==='WTT'?fromList(kind).filter(n=>n.key!==from):toList(kind,from)
    return <CcipPicker label={source?'출발 체인':'도착 체인'} value={source?from:to} disabled={lock}
      options={avail.map(n=>({value:n.key,label:n.name,chain:n.name,terms:[n.key,n.symbol,n.id,n.key==='Solana'?'솔라나':n.key==='Ethereum'?'이더리움':n.key==='Sui'?'수이':n.key==='Aptos'?'앱토스':''].join(' ')}))}
      onChange={s=>{
        if(!source)return pair(from,s)
        const dests=claim&&kind==='WTT'?fromList(kind).filter(n=>n.key!==s):toList(kind,s)
        pair(s,dests.some(x=>x.key===to)?to:dests[0].key)
      }}/>
  }
  const canStart=!!signer&&!switchNeeded&&(claim?!!hash:!!amount&&!!item&&!!dst)
  function saveClaim(status:string,destHash?:string,job?:Job){
    const existing=historyRows().find(x=>x.from===from&&x.hash===hash)
    if(existing&&existing.recipient===draft.recipient)save({...existing,status,destHash:destHash||existing.destHash})
    else if(!existing&&job)save({...form,token:job.draft.token,amount:job.receive,symbol:job.destSymbol,sender:'',recipient:draft.recipient,time:Date.now(),status,destHash})
  }
  async function register(){
    if(!dst||connectionTest()||!APP_CONFIG.enableMainnetBridge||b.key!=='Near')return
    const revision=seq.current
    await run('NEAR 계정 등록 확인 중…',async()=>{
      const near=await import('../lib/whNear')
      if(await near.nearRegistered(dst.address)){say('이미 등록된 주소입니다.');return}
      const tx=near.registerNear(dst.address)
      const stage=await near.nearStage(tx.transaction,dst.address,'수신 등록')
      sh.setSigning(true)
      try{await withSigningLock(async()=>{
        const id=await stage.sign(dst,()=>{if(revision!==seq.current||location.hash!=='#wormhole')throw Error('지갑을 다시 확인하세요.')})
        setSent(id);say('NEAR 수신 등록 결과를 확인한 뒤 경로를 다시 조회하세요.')
      })}finally{sh.setSigning(false)}
    })
  }
  async function prepare(){
    if(!canStart)return
    reset()
    const revision=seq.current
    await run(claim?'출발 증명과 수령 여부를 확인하고 있습니다.':'토큰·계약·한도·잔고와 비용을 확인하고 있습니다.',async()=>{
      const [flow,{stages}]=await Promise.all([import('../lib/whFlow'),import('../lib/whStages')])
      const j=claim?await flow.claimJob(kind,from,to,hash,draft.recipient,draft.sender):await flow.prepare(draft)
      if(seq.current!==revision)return
      if(j.complete){saveClaim('도착 완료',undefined,j);say('이미 수령 완료된 메시지입니다. 추가 서명이 필요 없습니다.');return}
      const gen=stages(j),s=await gen.next()
      if(seq.current!==revision)return
      if(s.done)throw Error('처리할 거래가 없습니다. 도착 지갑을 확인하세요.')
      setReview({j,seq:gen,part:s.value,time:Date.now(),count:1})
    })
  }
  async function sign(v:Review){
    if(!signer||!canStart||!APP_CONFIG.enableMainnetBridge||connectionTest()||lock||v!==review)return
    const revision=seq.current
    const active=()=>{
      if(revision!==seq.current||location.hash!=='#wormhole'||Date.now()-v.time>=75000||connectionTest())
        throw Error('지갑 또는 검토 상태가 바뀌었습니다. 다시 조회하세요.')
    }
    await run('서명 전 네트워크와 지갑을 확인합니다.',async()=>{
      sh.setSigning(true)
      setReview(undefined)
      try{await withSigningLock(async()=>{
        active()
        if(!claim){
          const fresh=await (await import('../lib/whFlow')).prepare(draft)
          if(fresh.fee!==v.j.fee||fresh.receive!==v.j.receive||fresh.destToken!==v.j.destToken||
            fresh.beneficiary!==v.j.beneficiary||fresh.manager!==v.j.manager||fresh.dstManager!==v.j.dstManager)
            throw Error('토큰·계약 또는 수수료가 바뀌었습니다. 다시 확인하세요.')
        }else if(await v.j.done?.()){saveClaim('도착 완료');say('이미 수령했습니다.');return}
        active()
        busy(v.part.label+' · 지갑에서 직접 확인하세요.')
        if(readPending())throw Error('이전 서명 결과를 확인하세요.')
        const detail=v.part.label+' · '+from+' → '+to+' · '+(claim?hash:amount+' '+v.j.symbol)
        markPending(detail+' · 지갑 응답 확인 필요')
        let id:string
        try{id=await v.part.sign(signer,active)}catch(e:any){
          if(e?.code===4001||/user rejected|user denied|지갑에서 서명을 거절/i.test(e?.message))markPending('')
          throw e
        }
        setSent(id)
        markPending(detail+' · 제출 '+id)
        if(claim)saveClaim('수령 단계 제출 · 결과 확인 필요',id,v.j)
        const sending=!claim&&v.part.label==='브릿지 전송'
        const row={...form,sender:draft.sender,recipient:draft.recipient,symbol:v.j.symbol,time:Date.now(),hash:id,status:'출발 제출'}
        if(sending){save(row);setForm(f=>({...f,amount:''}))}
        busy('거래 제출 · 확정 결과 확인 중입니다.')
        await v.part.wait(id)
        markPending('')
        if(sending)save({...row,status:'출발 성공 · 수령 대기'})
        if(revision!==seq.current)return
        const next=await v.seq.next()
        if(!next.done){
          setReview({...v,part:next.value,count:v.count+1,time:Date.now()})
          say(v.part.label+' 완료 · 다음 서명 내용을 검토하세요.')
        }else if(claim){
          const done=await v.j.done?.()
          saveClaim(done?'도착 완료':'수령 확인 중',id)
          say(done?'도착 완료 · 수령 처리가 확인됐습니다.':'수령 거래가 제출됐습니다. 한도 대기 여부와 완료 상태를 다시 확인하세요.')
        }else say('출발 성공 · 수령·기록에서 Guardian 서명 후 도착 지갑으로 수령하세요.')
      })}finally{sh.setSigning(false)}
    })
  }
  const j=review?.j
  return <section className="zeta-main li-shell wh-plus">
    <div className="official-token-count"><strong>{claim?'메시지 수령':kind==='NTT'?'NTT · 네이티브 토큰':'WTT · 멀티체인'}</strong>
      <span>{claim?'지갑에서 수령 단계별 서명':fromList(kind).length+'개 체인 · '+rows.length+'개 출발 토큰'}</span></div>
    {sync}
    {claim&&<div className="li-modes">{(['WTT','NTT'] as const).map(k=><button key={k} disabled={lock} aria-pressed={kind===k} onClick={()=>change(first(k,'Ethereum','Solana'))}>{k}</button>)}</div>}
    <div className="li-box">
      <div className="ccip-pair">{chains(true)}{chains(false)}</div>
      <button className="wh-flip" disabled={lock} onClick={()=>pair(to,from)}>방향 바꾸기</button>
      {claim?<label>출발 거래 번호<input aria-label="출발 거래 번호" autoComplete="off" placeholder="출발 체인에서 받은 거래 해시 또는 서명" value={hash} maxLength={128} disabled={lock} onChange={e=>change({hash:e.target.value.trim()})}/></label>:
        <>
          <CcipPicker label="보낼 토큰" value={manual?'custom:':token} disabled={lock} pageSize={40} options={[...rows.map(t=>({
            value:idOf(t),asset:{chain:plusKey(a),address:t.address},label:t.symbol,chain:a.name,token:t.symbol,terms:[t.origin,t.address,t.dst?.address,t.dst?.symbol,t.src?.manager].join(' '),
            detail:(t.src?'NTT · '+t.dst?.symbol:t.live?'자동 수집 · 경로 확인 필요':t.origin+' 원본')+' · '+(t.address==='native'?'네이티브':t.address.slice(0,9)+'…'+t.address.slice(-5))
          })),...(kind==='WTT'?[{value:'custom:',label:'토큰 주소로 조회',terms:'직접 입력 contract mint 주소 ASA'}]:[])]} onChange={token=>change({token,amount:''})}/>
          {kind==='WTT'&&<button disabled={lock} onClick={()=>change({token:manual?idOf(rows[0]):'custom:',amount:''})}>{manual?'목록에서 선택':'목록에 없는 토큰 주소로 조회'}</button>}
          {manual&&<label>출발 토큰 주소 · {a.name}<input aria-label="출발 토큰 주소" value={token.slice(7)} disabled={lock} maxLength={200} autoComplete="off" spellCheck={false}
            onChange={e=>change({token:'custom:'+e.target.value.trim(),amount:''})}/><small>{item?'발행사가 공지한 주소와 양쪽 토큰을 대조하세요. 브릿지 등록은 토큰의 안전성을 보장하지 않습니다.':'출발 토큰의 공식 주소 또는 자산 ID를 입력하세요.'}</small></label>}
          <div className="wh-address"><small>출발 토큰</small><code>{item?.address==='native'?a.name+' 네이티브':item?.address}</code>
            {item?.live&&<small>공식 데이터에서 수집한 후보입니다. 발행사의 주소를 확인하세요. 양쪽 등록이 일치해야 서명할 수 있습니다.</small>}
            {item?.dst&&<><small>도착 토큰 · {item.dst.symbol}</small><code>{item.dst.address}</code></>}</div>
          {manual&&item&&<Provenance prefix="출발" asset={{chain:plusKey(a),address:item.address}}/>}
          {item&&<Provenance prefix="도착" asset={targetToken&&{chain:plusKey(b),address:targetToken.address}}/>}
          {wallet(a)}
          <label>보낼 수량 · {item?.symbol}<input aria-label="보낼 수량" value={amount} autoComplete="off" placeholder="0.0" inputMode="decimal" maxLength={78} disabled={lock}
            onChange={e=>change({amount:e.target.value.trim().replace(',','.')})}/></label>
          <BalanceAmount amount={amount} symbol={item?.symbol} owner={src?.address} scope={[kind,from,to,token,dst?.address].join(':')} assetKey={from+token}
            disabled={lock} onChange={amount=>change({amount})}
            read={src&&item?async()=>(await import('../lib/whFlow')).plusFunds(draft):undefined}
            estimate={item?.address==='native'?async()=>{throw Error('가스 자산은 수수료와 계정 예치금을 남겨 100% 미만으로 입력하세요.')}:undefined}/>
        </>}
      {claim&&a.key==='Near'&&wallet(a)}
      {wallet(b)}
      {b.key==='Near'&&dst&&<button disabled={lock||!APP_CONFIG.enableMainnetBridge||connectionTest()} onClick={()=>void register()}>NEAR 수신 계정 등록 · 최대 0.002 NEAR와 가스비</button>}
    </div>
    <div className="official-note">
      <strong>{a.name} → {b.name} · {kind}</strong>
      {claim?<p>출발이 확정된 거래의 번호를 입력하세요. 메시지 증명과 토큰 수령에 여러 번 서명이 필요할 수 있습니다.</p>:
        <p>{kind==='WTT'?'출발 토큰 목록에서 선택하면 양쪽 체인의 등록 여부를 조회합니다. Solana Token-2022는 WTT 직접 수령에서 제외됩니다.':'양쪽 관리자와 한도를 대조합니다. 같은 이름의 토큰도 발행사와 주소를 확인하세요.'}</p>}
      <small>도착 지갑에서 직접 수령합니다. {b.name}의 가스비로 {b.symbol} 잔고가 필요합니다. 계정 생성 비용이 추가될 수 있습니다.</small>
    </div>
    {j&&review&&<section className="li-details">
      <div><strong>{review.count}단계 · {review.part.label}</strong><span>{active.name}</span></div>
      <Provenance prefix="도착" asset={{chain:plusKey(b),address:j.destToken}}/>
      <strong className="li-output">{j.receive} {j.destSymbol}</strong>
      <dl>
        {!claim&&<><dt>전송 수량</dt><dd>{amount} {j.symbol}</dd><dt>출발 지갑</dt><dd>{j.draft.sender}</dd>
          <dt>출발 토큰</dt><dd>{j.token}</dd><dt>출발 계약</dt><dd>{j.manager}</dd>
          {j.limits&&<><dt>출발 / 도착 한도</dt><dd>{j.limits}</dd></>}
          <dt>메시지 비용</dt><dd>{kind==='WTT'&&['Sui','Aptos','Cosmwasm'].includes(a.platform)?'지갑의 거래 내역에서 확인':formatUnits(j.fee,a.decimals)+' '+a.symbol}</dd></>}
        {j.message&&<><dt>메시지 번호</dt><dd>{j.message}</dd></>}
        <dt>도착 지갑</dt><dd>{j.draft.recipient}</dd>
        {j.beneficiary!==j.draft.recipient&&<><dt>수신 계정</dt><dd>{j.beneficiary}</dd></>}
        <dt>도착 토큰</dt><dd>{j.destToken}</dd><dt>도착 계약</dt><dd>{j.dstManager}</dd>
        <dt>이번 서명 대상</dt><dd>{review.part.target}</dd><dt>예상 가스비</dt><dd>{review.part.cost}</dd>
      </dl>
      <small>금액과 주소를 확인하세요. 지갑에서 승인한 단계만 실행됩니다.</small>
    </section>}
    <div className="li-ctas">
      {switchNeeded?<button className="bridge-primary-cta" disabled={lock} onClick={()=>void sh.connect(targetFor(active))}>{active.name} 전환</button>:
        <button className={review?'':'bridge-primary-cta'} disabled={!canStart||lock} onClick={()=>void prepare()}>{claim?'증명·수령 상태 확인':'잔고·경로·비용 확인'}</button>}
      {review&&<button className="bridge-primary-cta" disabled={!!pending||lock||!canStart||connectionTest()||!APP_CONFIG.enableMainnetBridge} onClick={()=>void sign(review)}>{review.part.label} 서명</button>}
    </div>
    <p role="status">{work||note||(!signer||!dst?'필요한 지갑을 먼저 연결하세요.':switchNeeded?active.name+'으로 지갑을 전환하세요.':'전송과 수령에는 각각 지갑 확인이 필요합니다.')}</p>
    {pending&&signer&&<div className="wh-wallet"><strong>이전 요청 확인 필요</strong><code>{pending}</code>
      <small>지갑과 탐색기에서 처리 결과를 확인하기 전에는 다시 서명하지 마세요.</small>
      <button disabled={lock} onClick={()=>void release()}>처리 결과 확인 후 대기 해제</button></div>}
    {sent&&<div className="wh-address"><small>마지막 제출 거래 · 결과 확인 전 다시 보내지 마세요.</small><code>{sent}</code></div>}
    <section className="official-tasks"><strong>멀티체인·NTT 기록</strong>
      <small>이 브라우저에 보관됩니다. 다른 기기에서는 출발 거래 번호로 수령을 이어갈 수 있습니다.</small>
      {saved.filter(r=>connected(net(r.from),sh,links)?.address===r.sender||connected(net(r.to),sh,links)?.address===r.recipient).map(r=>
        <div key={r.from+r.hash} className="li-box"><strong>{r.kind} · {r.amount} {r.symbol} · {net(r.from).name} → {net(r.to).name}</strong>
          <small>{r.status}</small><code>{r.hash}</code>{r.destHash&&<code>도착 거래 {r.destHash}</code>}
          {r.status==='도착 완료'?r.sender&&<button disabled={lock} onClick={()=>show(r.kind,{...r,amount:'',hash:''})}>경로 다시 선택</button>:
            <button disabled={lock} onClick={()=>{if(claim)change({...r,amount:''});else show('claim',{...r,amount:''})}}>수령 이어가기</button>}
        </div>)}
    </section>
  </section>
}
