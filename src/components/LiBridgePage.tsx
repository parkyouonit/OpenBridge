import {useCatalogSync} from './CatalogSync'
import { dlnPair, dlnQuote } from '../lib/dln'
import { assetWarning, officialDirection, officialTokenIds as officialIds } from '../lib/officialAssets'
import { whChains, whDestinations, whChoices as whPairs, whPair, isWtt, whChain, type WhPair } from '../lib/wormholeCatalog'
import { whQuote, recheckWh } from '../lib/wormhole'
import { whProgress } from '../lib/wormholeProgress'
import { BalanceAmount } from './BalanceAmount'
import { evmFunds } from '../lib/amountBalance'
import { assetList, pairByAddress, exclusions, tokenSide, type Pair } from '../lib/officialAssets'
import { OfficialTasks } from './OfficialTasks'
import { canonicalInfo, canonicalToken, isOfficial, officialQuote, recheckCanonical } from '../lib/officialBridge'
import { officialProgress } from '../lib/officialProgress'
import { APP_CONFIG } from '../config'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { formatUnits, zeroAddress } from 'viem'
import { BridgeHistoryPanel } from './BridgeHistoryPanel'
import { useBridgeWallet, useWalletTarget, connectionTest } from './BridgeWallet'
import { RecentRoutes } from './RecentRoutes'
import { CcipPicker } from './CcipPicker'
import { Mark } from './Mark'
import { type ShortcutProps } from '../lib/recentRoutes'
import {
  available, groups, native, network, nets, pending, routeGroup, same,
  type Group, type LiRecord, type Token, type Net,
} from '../lib/liCatalog'
import { client, quote, inspect, matchReceipt, tokensFor, trackLi, requestSignature, walletMatches,
  fingerprint, reviewMs, type Quote, type Check } from '../lib/liEngine'
import { liHistory, saveLi, reserveLi, readSharedHistory, subscribeHistory, syncHistory } from '../lib/bridgeHistorySync'
import { withSigningLock, canRelease } from '../lib/ccipPending'
import './ZetaBridgePage.css'
import './LiBridgePage.css'

const aliases:Record<number,string>={1:'이더리움 eth',42161:'아비트럼 arb arbitrum one',59144:'리네아 라인아',10:'옵티미즘 optimism',8453:'베이스',56:'비앤비 bnb chain 바이낸스',534352:'스크롤',324:'지케이싱크',5000:'맨틀',8217:'카이아 klaytn kaia',137:'폴리곤 matic',43114:'아발란체',42220:'셀로',1284:'문빔',80094:'베라체인',1329:'세이',130:'유니체인',480:'월드체인',57073:'잉크',143:'모나드',1440000:'리플 xrpl',4326:'메가이더',16661:'제로지'}
const choices=(ns:Net[])=>ns.map(n=>({value:String(n.id),label:n.name,chain:n.name,terms:[n.id,n.key,aliases[n.id]].join(' ')}))
const groupKeys=Object.keys(groups) as Group[]
const defaults={official:false,dln:false,from:1,to:42161,token:String(zeroAddress),receive:String(zeroAddress),amount:'',group:'eth' as Group,order:'RECOMMENDED' as 'RECOMMENDED'|'FASTEST'}
function saved(wormhole:boolean,key:string):typeof defaults {
  if(wormhole) {
    let pair=whPairs(1,56)[0],amount=''
    try {
      const s=JSON.parse(sessionStorage.getItem(key)||'null')
      if(s&&typeof s.amount==='string'&&s.amount.length<=80){
        pair=whPair(s.from,s.to,s.token,s.receive)
        amount=s.amount
      }
    } catch { /* Unknown or removed pair */ }
    return {...defaults,from:pair.from.chainId,to:pair.to.chainId,token:pair.from.address,receive:pair.to.address,amount}
  }
  if(location.hash==='#official')return {...defaults,official:true,to:59144}
  try {
    const s=JSON.parse(sessionStorage.getItem(key)||'null')
    if (s && (s.official ? s.official===true&&s.group==='eth'&&officialDirection(s.from,s.to) :
      groupKeys.includes(s.group) && nets.has(s.from) && available(s.group,s.from).some(n=>n.id===s.to))
      && typeof s.amount==='string' && ['RECOMMENDED','FASTEST'].includes(s.order))
      return s
  } catch { /* No saved selection */ }
  return defaults
}
function useTokens(list:Token[],revision:number,n:Net,address:string,official:boolean,layer:number,worm?:WhPair[]) {
  const ready=!!worm||official||list[0]?.chainId===n.id
  const pairs=useMemo(()=>official?assetList(layer):[],[layer,official,revision])
  const items=useMemo(()=>{
    if(worm) {
      const mapped=new Map<string,Token>()
      for(const p of worm) {
        const t=n.id===p.from.chainId?p.from:p.to
        if(!mapped.has(t.address))mapped.set(t.address,t)
      }
      return [...mapped.values()]
    }
    return official?pairs.map(p=>tokenSide(p,n.id)):ready?list:[native(n)]
  },[n,ready,list,official,pairs,worm])
  const options=useMemo(()=>[...items.map((t,index)=>({
    value:t.address,asset:{chain:'evm:'+n.id,address:t.address},label:t.symbol,token:t.symbol,chain:n.name,terms:[t.name,t.address,t.coinKey,worm?.filter(p=>p.from.address===t.address||p.to.address===t.address).map(p=>[p.from.address,p.to.address,p.from.symbol,p.to.symbol].join(' ')).join(' '),pairs[index]?.one.address,pairs[index]?.two.address,pairs[index]?.one.symbol,pairs[index]?.two.symbol].join(' '),
    detail:t.address===zeroAddress?'네이티브':t.name+' · '+t.address.slice(0,8)+'…'+t.address.slice(-6),
  })),...(official?exclusions(layer).map(item=>({
    value:'disabled-'+item.l1+item.l2,label:item.symbol+' · 이용 불가',chain:n.name,token:item.symbol,
    terms:item.l1+' '+item.l2,detail:item.reason,blocked:true,
  })):[])],[items,n,layer,pairs,official,worm])
  return {options,selected:items.find(t=>same(t.address,address)),ready}
}
function readable(e:unknown) {
  const m=e instanceof Error?e.message:''
  if (/reject|denied|4001/i.test(m))return '지갑에서 거절했습니다.'
  return /[가-힣]/.test(m)?m.slice(0,170):'네트워크 또는 거래 시뮬레이션을 확인할 수 없습니다. 잠시 후 다시 조회하세요.'
}
function Details({q,check}:{q:Quote;check?:Check}) {
  const {from,to,account}=q.i,n=network(from.chainId)
  const cost=(v:bigint)=>formatUnits(v,n.decimals)+' '+n.symbol
  return <section className="li-details">
    <div><strong>{q.label}</strong>{(isOfficial(q)||isWtt(q))?<span>{isWtt(q)?'직접 수령':'직접 전송'}</span>:<span>약 {Math.max(1,Math.ceil(q.seconds/60))}분</span>}</div>
    {isWtt(q)&&<small>{check?.approve?'사용 승인 → ':''}출발 전송 → 도착 수령 · 단계마다 지갑에서 서명</small>}
    <small>{account?'예상 수령량':'지갑 연결 전 예상 수령량'}</small>
    <strong className="li-output">{q.expected} {to.symbol}</strong>
    <dl>
      {!isOfficial(q)&&!isWtt(q)&&<><dt>최소 수령량</dt><dd>{q.minimum} {to.symbol}</dd></>}
      <dt>출발 수량</dt><dd>{q.i.amount} {from.symbol}</dd>
      <dt>출발 토큰</dt><dd>{from.address===zeroAddress?n.name+' 네이티브':from.address}</dd>
      <dt>도착 토큰</dt><dd>{to.address===zeroAddress?network(to.chainId).name+' 네이티브':to.address}</dd>
      <dt>도착 지갑</dt><dd>{account||'연결 후 같은 EVM 주소로 다시 조회'}</dd>
      <dt>{(isOfficial(q)||isWtt(q))?'공식 계약':'라우터'}</dt><dd>{q.call.to}</dd>
      {(isOfficial(q)||isWtt(q)||q.tool==='debridge_dln')?<><dt>전송 시 지불</dt><dd>{cost(q.call.value)}{from.address!==zeroAddress?' + '+q.i.amount+' '+from.symbol:''} · 가스 별도</dd></>:<><dt>허용 슬리피지</dt><dd>0.5%</dd></>}
      <dt>경로 수수료</dt><dd>{q.fees.map((f,i)=><div key={i}>{f.name} · {f.cost} {f.included?'(포함)':'(별도)'}</div>)}{!q.fees.length&&'추가 수수료 표기 없음'}</dd>
      {q.gas.length>0&&<><dt>전송 가스 예상</dt><dd>{q.gas.join(' + ')}</dd></>}
      {check&&<>
        <dt>보유 수량</dt><dd>{formatUnits(check.balance,from.decimals)} {from.symbol}</dd>
        {check.allowance!==undefined&&<><dt>기존 승인</dt><dd>{formatUnits(check.allowance,from.decimals)} {from.symbol}</dd></>}
        {check.approve&&<><dt>승인 대상</dt><dd>{q.spender||q.call.to}</dd></>}
        <dt>이번 서명</dt><dd>{check.approve?'사용 승인 · '+q.i.amount+' '+from.symbol:'브릿지 전송'}</dd>
        <dt>서명 가스 예상</dt><dd>{cost(check.networkFee)}</dd>
      </>}
    </dl>
  </section>
}

export default function LiBridgePage({request,openRoute,guided,wormhole=false}:ShortcutProps & {wormhole?:boolean}) {
  const {evm,evmName,setSigning,working,signing,prompt,connect}=useBridgeWallet()
  const key=wormhole?'bridge:wormhole-form:v1':'bridge:lifi-form:v1'
  const [form,setForm]=useState(()=>saved(wormhole,key))
  const official=!!form.official
  const [busy,setBusy]=useState(''),[message,setMessage]=useState('')
  const [q,setQuote]=useState<Quote>(),[check,setCheck]=useState<Check>()
  const [hash,setHash]=useState('')
  const [resume,setResume]=useState(()=>{try{return sessionStorage.getItem(key+'-approval')||''}catch{return ''}})
  const {rows}=useSyncExternalStore(subscribeHistory,readSharedHistory,readSharedHistory)
  const from=network(form.from),to=network(form.to),account=evm?.address
  const layer=from.id===1?to.id:from.id
  const routes=wormhole?whPairs(from.id,to.id):undefined
  const selectedWh=routes?.find(p=>same(p.from.address,form.token)&&same(p.to.address,form.receive))
  const [lists,setLists]=useState<Record<number,Token[]>>({})
  const [revision,bumpTokens]=useState(0)
  const dln=!official&&!wormhole&&form.dln?dlnPair(from.id,to.id,form.token,form.receive):undefined
  const send=useTokens(dln?[dln.from]:lists[from.id]||[],revision,from,form.token,official,layer,routes)
  const receive=useTokens(dln?[dln.to]:lists[to.id]||[],revision,to,form.receive,official,layer,routes)
  const getQuote=wormhole?whQuote:official?officialQuote:dln?dlnQuote:quote
  const active=()=>wormhole?location.hash==='#wormhole':['#lifi','#l1l2'].includes(location.hash)
  const selectedPair=official?pairByAddress(from.id,to.id,form.token,form.receive):undefined
  const locked=!!busy||!!working||!!prompt||signing
  const target={id:from.id,name:from.name,add:async()=>({nativeCurrency:{name:from.symbol,symbol:from.symbol,decimals:from.decimals},rpcUrls:from.rpc,blockExplorerUrls:[from.explorer]})}
  useWalletTarget(target,!!busy)
  const records=rows.flatMap(row=>row.protocol==='lifi'&&same(row.record.sender,account)?[row.record]:[])
  const previous=records.find(r=>pending(r)&&!/^(native|wh)_(prove|claim)_/.test(r.tool)&&r.fromChain===from.id&&same(r.token,form.token))
  const seq=useRef(0), running=useRef(false)
  const valid=!!q&&!!dln===(q.tool==='debridge_dln')&&isWtt(q)===wormhole&&isOfficial(q)===official&&q.i.account===account&&q.i.from.chainId===from.id&&q.i.to.chainId===to.id&&same(q.i.from.address,send.selected?.address)&&same(q.i.to.address,receive.selected?.address)&&q.i.amount===form.amount&&q.i.order===form.order
  function reset() {seq.current++;setQuote(undefined);setCheck(undefined);setMessage('');setHash('')}
  function remember(id:string){setResume(id);try{sessionStorage.setItem(key+'-approval',id)}catch{/* Optional resume */}}
  function change(next:Partial<typeof form>){reset();remember('');setForm(v=>({...v,...next}))}
  function selectWh(a:number,b:number,p?:WhPair){
    const options=whPairs(a,b)
    const chosen=p??options.find(x=>x.wid===selectedWh?.wid&&x.asset===selectedWh.asset&&
      (a===from.id?x.from.address===form.token:x.from.address!==zeroAddress))??options[0]
    if(!chosen)return
    change({official:false,from:a,to:b,token:chosen.from.address,receive:chosen.to.address,amount:''})
  }
  function whSource(a:number) {
    if(a===from.id)return
    const dests=whDestinations(a)
    selectWh(a,dests.some(d=>d.id===to.id)?to.id:dests[0].id)
  }
  function direct(a:number,b:number,p?:Pair){
    if(!officialDirection(a,b))return
    const pair=p??(official&&from.id===b&&to.id===a?selectedPair:undefined)??(a===137||b===137?assetList(137)[0]:a===252||b===252?assetList(252)[0]:undefined)
    change({official:true,dln:false,group:'eth',from:a,to:b,token:(pair?tokenSide(pair,a):canonicalToken(a)).address,
      receive:(pair?tokenSide(pair,b):canonicalToken(b)).address,amount:''})
  }
  function pickAsset(side:number,addr:string){
    const pair=pairByAddress(side,side===from.id?to.id:from.id,addr)
    if(pair)direct(from.id,to.id,pair)
  }
  function pair(a:number,b:number,group=form.group){
    change({from:a,to:b,group,token:zeroAddress,receive:zeroAddress,amount:''})
  }
  useEffect(()=>{
    const directLink=()=>{
      if(wormhole||location.hash!=='#official')return
      history.replaceState(history.state,'','#lifi')
      if(!official&&!locked)direct(1,59144)
    }
    directLink()
    window.addEventListener('hashchange',directLink)
    return ()=>window.removeEventListener('hashchange',directLink)
  },[official,locked])
  useEffect(()=>{try{sessionStorage.setItem(key,JSON.stringify(form))}catch{/* Optional draft */}},[form])
  useEffect(()=>{reset();return ()=>{seq.current++}},[account,evm?.chain,evm?.provider])
  useEffect(()=>{
    if(!q)return
    const timer=setTimeout(()=>{setQuote(undefined);setCheck(undefined);setMessage('견적이 만료되었습니다. 다시 조회하세요.')},Math.max(0,q.time+reviewMs-Date.now()))
    return ()=>clearTimeout(timer)
  },[q])
  const nextPoll=useRef(new Map<string,number>())
  async function refresh() {
    if(!account||running.current)return
    running.current=true
    try {
      const jobs=liHistory().filter(r=>same(r.sender,account)&&r.tx&&(r.source==='submitted'||
        (r.source==='success'&&r.kind==='eth-send'&&r.arrival==='waiting')))
      await Promise.allSettled(jobs.map(async r=>{
        if(r.source==='success'&&r.tool.startsWith('wh_')){
          if(!wormhole||!isWtt(r)||Date.now()<(nextPoll.current.get(r.id)||0))return
          const claim=liHistory().find(a=>a.tool==='wh_claim_'+r.id&&a.source==='success'&&same(a.sender,r.sender))
          if(!claim)return
          nextPoll.current.set(r.id,Date.now()+30000)
          const step=await whProgress(r,claim)
          if(step.arrived)saveLi({...r,arrival:'success',destinationHash:step.arrived})
          return
        }
        if(r.source==='success'&&r.tool.startsWith('native_')){
          if(!isOfficial(r)||Date.now()<(nextPoll.current.get(r.id)||0))return
          nextPoll.current.set(r.id,Date.now()+90000)
          const claim=liHistory().find(a=>a.tool==='native_claim_'+r.id&&a.source==='success'&&same(a.sender,r.sender))
          if(!claim&&r.fromChain!==1)return
          const step=await officialProgress(r,claim)
          if(step.arrived)saveLi({...r,arrival:'success',destinationHash:step.arrived})
          return
        }
        const next=await trackLi(r)
        if(next!==r)saveLi(next)
      }))
      if(jobs.length)await syncHistory()
    } finally {running.current=false}
  }
  useEffect(()=>{
    if(!account)return
    const wake=()=>{if(!document.hidden)void refresh().catch(()=>{})}
    wake()
    const timer=setInterval(wake,16000)
    window.addEventListener('focus',wake)
    document.addEventListener('visibilitychange',wake)
    return ()=>{clearInterval(timer);window.removeEventListener('focus',wake);document.removeEventListener('visibilitychange',wake)}
  },[account])
  async function nativeCosts(raw: bigint) {
    if (!account || !send.selected || !receive.selected || send.selected.address !== zeroAddress)
      throw Error('먼저 출발·도착 토큰과 지갑을 선택하세요.')
    if(selectedWh) {
      const unit=10n**BigInt(send.selected.decimals-selectedWh.precision)
      raw=raw/unit*unit
    }
    const amount = formatUnits(raw, send.selected.decimals)
    const probe = await getQuote({
      from: send.selected, to: receive.selected, account, amount, order: form.order,
    })
    const result = await inspect(probe)
    if (result.approve || probe.amount !== raw || probe.call.value < raw) throw Error('경로 비용을 다시 확인하세요.')
    return { network: result.networkFee, extra: probe.call.value - raw }
  }
  async function review(){
    if(!send.selected||!receive.selected||locked||(official&&!selectedPair)||(wormhole&&(!account||!selectedWh)))return
    reset()
    const id=seq.current
    setBusy('경로와 수수료 확인 중…')
    try {
      const result=await getQuote({from:send.selected,to:receive.selected,amount:form.amount,account,order:form.order})
      if(id!==seq.current)return
      setQuote(result)
      if(account){
        const checked=await inspect(result)
        if(id===seq.current)setCheck(checked)
      }
    }catch(e){if(id===seq.current)setMessage(readable(e))}
    finally{setBusy('')}
  }
  const lastPending=useRef<string|undefined>(undefined)
  useEffect(()=>{
    const id=lastPending.current
    lastPending.current=previous?.id
    if(id && records.some(r=>r.id===id&&r.source==='dismissed')){
      reset()
      remember('')
      setMessage('대기가 해제됐습니다. 진행하려면 경로를 다시 조회하세요.')
    }
  },[previous?.id,rows])
  const approved=records.find(r=>r.id===resume&&r.kind==='approve')
  useEffect(()=>{
    if(approved && (approved.source==='dismissed'||approved.source==='failed')){remember('');return}
    if(approved?.source!=='success'||isOfficial(approved)!==official||isWtt(approved)!==wormhole||locked||!send.selected||!receive.selected||!account||
      approved.fromChain!==form.from||approved.toChain!==form.to||approved.amount!==form.amount||
      !same(approved.token,form.token)||!same(approved.receiveToken,form.receive))return
    remember('')
    void review()
  },[approved,locked,send.selected,receive.selected,account,form])
  async function sign(){
    if(!APP_CONFIG.enableMainnetBridge||locked||!valid||!q||!check||!evm||!account||previous||connectionTest())return
    const id=seq.current
    setSigning(true);setBusy('서명 전 확인 중…');setMessage('')
    try {
      await withSigningLock(async()=>{
        await walletMatches(evm.provider,account,from.id)
        if(wormhole)await recheckWh(q)
        if(official)await recheckCanonical(q)
        const fresh=await inspect(q)
        if(fresh.approve!==check.approve||fingerprint(fresh.call)!==fingerprint(check.call)||
            fresh.networkFee>check.networkFee*11n/10n)throw Error('승인 상태 또는 네트워크 수수료가 변했습니다. 다시 조회하세요.')
        if(id!==seq.current||Date.now()-q.time>=reviewMs||!active())throw Error('견적이 변경되었습니다. 다시 조회하세요.')
        const record:LiRecord={
          direction:'lifi',id:crypto.randomUUID(),time:Date.now(),sender:account,recipient:account,
          fromChain:from.id,toChain:to.id,token:q.i.from.address,receiveToken:q.i.to.address,
          symbol:q.i.from.symbol,targetSymbol:q.i.to.symbol,amount:q.i.amount,tool:q.tool,
          digest:fingerprint(fresh.call),kind:fresh.approve?'approve':'eth-send',source:'signing',arrival:'waiting',
        }
        await reserveLi(record)
        if(fresh.approve)remember(record.id)
        setBusy(evmName+' 서명 확인 중…')
        let tx=''
        try{
          if(id!==seq.current||!active()||Date.now()-q.time>=reviewMs)
            throw Object.assign(Error('견적 만료 또는 화면 변경으로 서명을 중단했습니다.'),{code:4001})
          tx=await requestSignature(evm.provider,q,fresh,official,wormhole)
          saveLi({...record,source:'submitted',tx})
          if(!fresh.approve)setForm(v=>({...v,amount:''}))
          setMessage(fresh.approve?'사용 승인 제출 · 확인 후 전송 견적을 갱신합니다.':wormhole?'출발 거래를 제출했습니다. 출발 성공 후 위에서 도착 상태를 확인하고 수령하세요.':'전송을 제출했습니다. 아래에서 출발과 도착을 확인하세요.')
          void refresh().catch(()=>{})
        }catch(e){
          if(tx)throw Error('제출된 거래 해시를 보관하세요. '+tx)
          const rejected=(e as {code?:number})?.code===4001||/user rejected|user denied/i.test(String(e))
          saveLi({...record,source:rejected?'failed':'unknown'})
          throw e
        }
      })
    }catch(e){setMessage(readable(e))}
    finally{setSigning(false);setBusy('');setQuote(undefined);setCheck(undefined)}
  }
  async function recover(r:LiRecord){
    if(locked||!canRelease(r))return
    setBusy('기존 거래 대조 중…')
    try{
      await withSigningLock(async()=>{
        const next=await matchReceipt(r,hash.trim())
        if(liHistory().some(a=>a.id!==r.id&&same(a.tx,next.tx)))throw Error('이미 저장된 거래입니다.')
        saveLi(next)
        await syncHistory()
        reset()
        setMessage('기존 거래를 확인했습니다. 아래 기록에서 결과를 확인하세요.')
      })
    }catch(e){setMessage(readable(e))}
    finally{setBusy('')}
  }
  const recentApproval=records.some(r=>r.kind==='approve'&&isOfficial(r)===official&&isWtt(r)===wormhole&&r.source==='success'&&r.fromChain===from.id&&r.toChain===to.id&&
    r.amount===form.amount&&same(r.token,form.token)&&same(r.receiveToken,form.receive)&&Date.now()-r.time<1800000)
  const switchNeeded=!!evm&&evm.chain!==from.id
  const sync=useCatalogSync({
    scope:wormhole?'evmWtt:'+from.id+':'+to.id:official?'l2:'+layer:'li:'+from.id+':'+to.id,
    paused:!!locked||!!q,
    read:async(signal,force)=>{
      if(dln||official&&layer===2741)return ()=>{}
      if(!official&&!wormhole){
        const [left,right]=await Promise.all([tokensFor(from,true),tokensFor(to,true)])
        return ()=>{setLists(old=>({...old,[from.id]:left,[to.id]:right}))}
      }
      const update=wormhole?await (await import('../lib/whEvmSync')).syncWhEvm(from.id,to.id,signal,force):
        await (await import('../lib/officialSync')).syncOfficial(layer,signal)
      return ()=>{const report=update();bumpTokens(v=>v+1);return report}
    }
  })
  const signingAllowed=APP_CONFIG.enableMainnetBridge&&valid&&!!evm&&!locked&&!previous&&!!check&&!switchNeeded&&!connectionTest()
  return <>
    <RecentRoutes current={wormhole?'wormhole':'lifi'} request={request} openRoute={openRoute} disabled={locked} apply={r=>{
      const a=Number(r.from),b=Number(r.to)
      if(wormhole){
        try{selectWh(a,b,whPair(a,b,r.token||'',r.receiveToken||''));return}
        catch{return '이 Wormhole 경로의 토큰 주소를 확인할 수 없습니다.'}
      }
      if(a===b||!r.token||!r.receiveToken||(!r.official&&(!nets.has(a)||!nets.has(b))))return '더 이상 지원되는 경로가 아닙니다.'
      if(r.official){if(!officialDirection(a,b))return '지원하지 않는 공식 경로입니다.'
        const pair=pairByAddress(a,b,r.token,r.receiveToken)
        if(!pair)return '기존 토큰 주소를 더 이상 확인할 수 없습니다.'
        direct(a,b,pair);return}
      if(r.dln&&!dlnPair(a,b,r.token,r.receiveToken))return '이 deBridge 경로는 더 이상 지원하지 않습니다.'
      change({official:false,dln:!!r.dln,from:a,to:b,group:routeGroup(a,b),token:r.token,receive:r.receiveToken,amount:''})
    }}/>
    <section className="zeta-main li-shell">
      {!wormhole&&!guided&&<div className="li-modes">
        <button disabled={locked||!nets.has(from.id)||!nets.has(to.id)} aria-pressed={!official} onClick={()=>{if(official||dln)change({official:false,dln:false,token:zeroAddress,receive:zeroAddress,amount:''})}}>LI.FI 경로</button>
        <button disabled={locked} aria-pressed={official} onClick={()=>{
          if(official)return
          if(officialIds.includes(from.id))direct(from.id,1)
          else direct(1,officialDirection(1,to.id)?to.id:59144)
        }}>체인 공식 브릿지</button>
      </div>}
      {sync}
      <>
        {wormhole?<><OfficialTasks wormhole records={records} locked={locked} busy={setBusy}/>
          <div className="official-token-count">
            <strong>Wormhole · WTT</strong><span>EVM {whChains.length}개 체인 · 이 경로 {routes?.length}개 선택지</span>
          </div></>:official?<><OfficialTasks records={records} locked={locked} busy={setBusy}/>
          <div className="li-filters official-directions">
            <button disabled={locked||from.id===2741} aria-pressed={from.id===1} onClick={()=>{if(from.id!==1)direct(1,from.id)}}>입금 · 이더리움 → L2</button>
            <button disabled={locked} aria-pressed={to.id===1} onClick={()=>{if(to.id!==1)direct(to.id,1)}}>출금 · L2 → 이더리움</button>
          </div></>:
        <div hidden={!!dln} className="li-filters" aria-label="네트워크 범위">
          {groupKeys.map(k=><button key={k} disabled={locked||!!dln} aria-pressed={k===form.group} onClick={()=>{
            if(k===form.group)return
            if(k==='all'||routeGroup(form.from,form.to)===k)change({group:k})
            else if(k==='eth')pair(1,form.to!==1&&routeGroup(1,form.to)==='eth'?form.to:42161,k)
            else pair(42161,59144,k)
          }}>{groups[k]}</button>)}
        </div>}
        {official&&<div className="official-token-count">
          <strong>{network(layer).name} · {assetList(layer).length.toLocaleString('ko-KR')}개 토큰</strong>
          <span>티커 또는 양쪽 토큰 주소로 검색</span>
        </div>}
        <div className="li-box">
          <div className="ccip-pair">
            <CcipPicker label="출발 체인" options={choices(wormhole?whChains.map(x=>network(x.id)):official?[1,...officialIds].map(network):available(form.group))} value={String(form.from)} disabled={locked||!!dln}
              onChange={s=>{const a=Number(s);if(wormhole)return whSource(a);if(official){direct(a,a===1?(from.id===2741?59144:to.id===1?from.id:to.id):1);return}const valid=available(form.group,a);pair(a,valid.some(n=>n.id===to.id)?to.id:valid[0].id)}}/>
            <CcipPicker label="출발 토큰" options={send.options} pageSize={60} disabled={locked} value={send.selected?.address||''}
              placeholder={send.ready?'토큰 재선택':'불러오는 중…'} onChange={token=>wormhole?selectWh(from.id,to.id,routes?.find(p=>p.from.address===token)):official?pickAsset(from.id,token):change({token,amount:''})}/>
          </div>
          <label>보낼 수량 {send.selected?.symbol}
            <input aria-label="보낼 수량" placeholder="0.0" autoComplete="off" maxLength={80} inputMode="decimal"
              disabled={locked} value={form.amount} onChange={e=>change({amount:e.target.value.trim().replace(',','.')})}/>
          </label>
          <BalanceAmount owner={account} assetKey={from.id + ':' + form.token.toLowerCase()} symbol={send.selected?.symbol} amount={form.amount}
            onChange={amount=>change({amount})} disabled={locked || !!previous}
            scope={[wormhole,official, from.id, to.id, send.selected?.address, receive.selected?.address,
              send.selected?.decimals, form.order, previous?.id, evm?.chain].join('|')}
            read={account && send.selected ? () => evmFunds(client(from.id), from.id, account,
              send.selected!.address, send.selected!.decimals).then(f=>({...f,precision:selectedWh?.precision})) : undefined}
            estimate={send.selected?.address===zeroAddress ? nativeCosts : undefined}
            note={official||wormhole||dln ? undefined : '최대 선택 시 LI.FI에 주소와 경로를 보내 예상 비용을 조회하고 가스비 여유분을 남깁니다.'}/>
        </div>
        <div className="li-divider">
          <button type="button" disabled={locked||!!dln||official&&from.id===2741} onClick={()=>wormhole?selectWh(to.id,from.id):change({from:to.id,to:from.id,token:form.receive,receive:form.token,amount:''})}>방향 바꾸기</button>
        </div>
        <div className="li-box">
          <div className="ccip-pair">
            <CcipPicker label="도착 체인" options={choices(wormhole?whDestinations(from.id).map(x=>network(x.id)):official?(from.id===1?officialIds.filter(id=>id!==2741):[1]).map(network):available(form.group,from.id))} value={String(form.to)} disabled={locked||!!dln}
              onChange={s=>wormhole?selectWh(from.id,Number(s)):official?direct(from.id,Number(s)):change({to:Number(s),receive:zeroAddress})}/>
            <CcipPicker label="도착 토큰" options={receive.options} pageSize={60} disabled={locked} value={receive.selected?.address||''}
              placeholder={receive.ready?'토큰 재선택':'불러오는 중…'} onChange={receive=>wormhole?selectWh(from.id,to.id,selectedWh?.to.address===receive?selectedWh:routes?.find(p=>p.to.address===receive)):official?pickAsset(to.id,receive):change({receive})}/>
          </div>
          <div className="li-address">받는 지갑 <code>{account||'연결한 EVM 지갑의 같은 주소'}</code></div>
        </div>
        {wormhole?<div className="official-note">
          <strong>{selectedWh?.origin} 원본 · {send.selected?.symbol} → {receive.selected?.symbol} {selectedWh?.threshold?'(Threshold tBTC)':selectedWh?.wid===whChain(to.id).wid?'(원본 토큰)':'(Wormhole 래핑 토큰)'}</strong>
          <div className="official-pair">
            <span>출발 · {from.name}</span><code>{form.token===zeroAddress?'네이티브':form.token}</code>
            <span>도착 · {to.name}</span><code>{form.receive}</code>
            {selectedWh?.threshold&&<small>Threshold 게이트웨이를 통해 tBTC를 받습니다. 도착 체인의 발행 한도가 줄면 수령을 기다려야 합니다.</small>}
            <small>소수 {selectedWh?.precision}자리까지 전송합니다. 같은 티커라도 원본과 주소를 확인하세요. 토큰 자체 수수료가 있으면 수령량이 줄어듭니다.</small>
          </div>
          <p>출발 성공 후 ‘도착 상태·수령 확인’을 누르세요. 같은 지갑으로 {to.name}에서 수령 서명을 해야 하며 가스비로 {to.symbol} 잔고가 필요합니다.</p>
          <small>양쪽 체인에서 같은 주소를 쓰는 일반 EVM 지갑 전용입니다. WTT로 연결된 자산만 표시합니다.</small>
        </div>:official?<div className="official-note"><strong>{network(from.id===1?to.id:from.id).name} 공식 브릿지 · {send.selected?.symbol} → {receive.selected?.symbol}</strong>
          {selectedPair&&selectedPair.mode!=='eth'&&<div className="official-pair">
            <span>출발 · {from.name}</span><code>{form.token===zeroAddress?'네이티브':form.token}</code>
            <span>도착 · {to.name}</span><code>{form.receive===zeroAddress?'네이티브':form.receive}</code>
            {assetWarning(selectedPair)&&<small>{assetWarning(selectedPair)}</small>}
            {selectedPair.one.symbol==='USDC'&&<small>이 경로의 L2 자산은 브릿지된 {selectedPair.two.symbol}입니다. 거래소 등에서 받는 경우 지원 주소를 확인하세요.</small>}
            <small>브릿지 연결 정보만 확인한 목록입니다. 이름이 같아도 발행사가 다를 수 있으니 양쪽 주소를 확인하세요.</small>
          </div>}
          <p>{layer===5000&&selectedPair?.mode!=='eth'&&from.id===1?'Mantle에서 이후 가스비는 MNT로 냅니다.':canonicalInfo(from.id,to.id)}</p>
          {from.id===1&&to.id===59144&&<p>직접 수령할 때는 Linea에 가스비로 쓸 ETH가 필요합니다.</p>}
          <small>두 체인에서 같은 주소를 사용하는 일반 지갑 전용입니다. 수령 시점의 가스비는 별도입니다.</small>
        </div>:dln?<div className="official-note">
          <strong>deBridge · USDC 경유 교환</strong>
          <p>출발 토큰을 USDC로 교환해 주문합니다. 수령 수량이 달라질 수 있으며 주문이 체결되지 않으면 취소·환급 절차가 필요할 수 있습니다.</p>
          <small>수량 감소나 가격 영향이 3%를 넘으면 주문을 중단합니다. 서명 전 양쪽 주소와 최소 수령량을 확인하세요.</small>
        </div>:<div className="li-toolbar">
          <span>LI.FI · {form.group==='all'?nets.size+'개 EVM 체인':'주요 이더리움 L2'}</span>
          <select aria-label="경로 정렬" disabled={locked} value={form.order} onChange={e=>change({order:e.target.value as typeof form.order})}>
            <option value="RECOMMENDED">추천 경로</option><option value="FASTEST">가장 빠른 경로</option>
          </select>
        </div>}
        {valid&&q&&<Details q={q} check={check}/>}
        {previous&&<div className="ccip-sign-steps">
          {previous.amount} {previous.symbol} · {previous.kind==='approve'?'사용 승인':'브릿지 전송'} 결과를 확인 중입니다.
          {canRelease(previous)&&<>
            <p>제출했다면 출발 거래 해시로 확인하세요. 미제출인 경우에만 아래 기록에서 대기를 해제하세요.</p>
            <input aria-label={wormhole?'Wormhole 출발 거래 해시':'L1·L2 출발 거래 해시'} placeholder="0x…" value={hash} onChange={e=>setHash(e.target.value)}/>
            <button disabled={locked||!hash} onClick={()=>void recover(previous)}>기존 거래 확인</button>
          </>}
        </div>}
        <div className="li-ctas">
          <button className={valid&&evm?'':'bridge-primary-cta'} disabled={locked||!send.selected||!receive.selected||!form.amount||!!previous||(wormhole&&(!account||!selectedWh))||(official&&(!account||!selectedPair))} onClick={()=>void review()}>
            {valid?'견적 갱신':wormhole?'잔고·Wormhole 수수료 확인':official?'잔고·공식 수수료 확인':'경로·수수료 조회'}
          </button>
          {switchNeeded?<button disabled={locked} className="bridge-primary-cta" onClick={()=>void connect(target)}>{from.name} 전환</button> :
            valid&&evm&&<button className="bridge-primary-cta" disabled={!signingAllowed} onClick={()=>void sign()}>
              {check?.approve?(wormhole?'1/3 · ':'1/2 · ')+form.amount+' '+send.selected?.symbol+' 사용 승인':
                (wormhole?(recentApproval?'2/3 · ':'1/2 · '):recentApproval?'2/2 · ':'')+evmName+' 전송 서명'}
            </button>}
        </div>
        <p role="status">{busy||message||(!account&&(official||wormhole)?'위에서 EVM 지갑을 연결하면 공식 계약과 수수료를 확인할 수 있습니다.':!account?'예상 견적은 연결 없이 조회할 수 있습니다. 전송하려면 위에서 EVM 지갑을 연결하세요.':
          switchNeeded?from.name+' 네트워크로 전환하세요.':check?.approve?'입력한 수량만 승인합니다. 승인 후 새 견적을 검토하고 전송에 서명하세요.':
          valid&&check?'수신 주소와 비용을 확인하세요. 견적은 60초간 유효합니다.':wormhole?'전송 전 양쪽 Wormhole 계약과 메시지 수수료를 확인하세요.':official?'출발 지갑 잔고와 공식 브릿지 실행 가능 여부를 확인하세요.':dln?'주문 조회 시 deBridge에 양쪽 체인과 코인, 수량 및 본인 지갑 주소를 보냅니다.':'견적 조회 시 LI.FI에 출발·도착 체인, 토큰, 수량과 연결된 지갑 주소를 보냅니다.')}</p>
      </>
    </section>
    <BridgeHistoryPanel onRefresh={refresh}/>
  </>
}
