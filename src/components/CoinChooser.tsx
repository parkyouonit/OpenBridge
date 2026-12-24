import { useEffect, useMemo, useState } from 'react'
import { identify } from '../lib/assetIdentity'
import { chainOptions, findCoins, initialSelection, shortAsset, type Chain, type Coin, type Directory, type Selection } from '../lib/bridgeFinder'
import { addressMatches, destinations, groupCoins, makeCoinDirectory, symbolKey, type Destination, type Source } from '../lib/coinDirectory'
import { statusLabels, reviewPair } from '../lib/routeReviews'
import { CcipPicker, type Option } from './CcipPicker'
import { Mark } from './Mark'

type Props={
  value:Selection; change:(next:Selection)=>void; locked:boolean
  data:Directory; chains:Map<string,Chain>; coins:Coin[]; source?:Source
  directory:ReturnType<typeof makeCoinDirectory>; showUnknown:boolean
}

function useDestinations(source:Source|undefined,chains:Map<string,Chain>,data:Directory,showUnknown:boolean){
  const scan=useMemo(()=>source?{source,chains,data,showUnknown}:undefined,[source,chains,data,showUnknown])
  const [done,setDone]=useState<{scan:typeof scan;rows:Destination[]}>()
  useEffect(()=>{
    if(!scan)return
    const iterator=destinations(scan.source,chains,data,showUnknown)
    const rows:Destination[]=[]
    // Yield between batches so search, wallet and back navigation stay responsive on phones.
    function batch(){
      const end=performance.now()+10
      do{
        const next=iterator.next()
        if(next.done){
          setDone({scan,rows:rows.sort((a,b)=>a.order-b.order)})
          return
        }
        if(next.value)rows.push(next.value)
      }while(performance.now()<end)
      timer=setTimeout(batch,0)
    }
    let timer=setTimeout(batch,0)
    return ()=>clearTimeout(timer)
  },[scan,chains,data,showUnknown])
  return done&&done.scan===scan?done.rows:undefined
}

const sourceKey=(s:Source)=>JSON.stringify([s.chain,s.id])
function routeNote(c?:Coin){
  if(!c)return ''
  if(c.review)return ' · '+statusLabels[c.review.state]
  if(c.routes.length&&c.routes.every(r=>r.conditional)&&!c.journey)return ' · 한도 재조회'
  if(c.routes.some(r=>r.project))return ' · 공식 브릿지'
  if(c.routes.length)return ''
  return c.journey?' · '+c.journey.length+'단계':c.li?' · LI.FI':' · 경로 없음'
}

export function CoinChooser({value,change,locked,chains,data,coins,source,directory,showUnknown}:Props){
  const from=chains.get(value.from), to=chains.get(value.to)
  const same=!!from&&from===to
  const list=useMemo(()=>chainOptions(chains),[chains])
  const groups=useMemo(()=>groupCoins(directory,showUnknown),[directory,showUnknown])
  const symbol=source?symbolKey(source.symbol):value.symbol
  const group=groups.find(g=>g.key===symbol)
  const [allFor,setAllFor]=useState('')
  const key=source?sourceKey(source):''
  const all=!!key&&allFor===key
  const rows=useDestinations(source,chains,data,showUnknown)
  const wrap=useMemo(()=>{
    if(!from||!source)return
    const path=findCoins(from,from,data,source.id)[0]?.routes[0]
    return path?.receive&&(showUnknown||identify({chain:from.id,address:path.receive.address}).kind!=='unknown')?path:undefined
  },[from,source,data,showUnknown])
  const tokenOptions=useMemo<Option[]>(()=>{
    if(!from)return groups.map(g=>({
      value:'symbol:'+g.key,label:g.symbol,terms:g.terms+' '+g.key,token:g.symbol,
      unverified:g.sources[0].kind==='unknown',
      detail:(g.sources[0].kind==='unknown'?'미검증 · ':'')+new Set(g.sources.map(s=>s.chain)).size+'개 체인',
    }))
    const result=new Map<string,Option>()
    for(const t of coins)result.set(t.id,{value:t.id,asset:{chain:from.id,address:t.address},label:t.symbol,
      terms:[t.address,...t.aliases].join(' '),token:t.symbol,chain:from.name,detail:shortAsset(t.address)+routeNote(t)})
    if(!same)for(const t of directory.get(from.id)?.values()??[])if(!result.has(t.id))
      result.set(t.id,{value:t.id,asset:t,label:t.symbol,token:t.symbol,chain:from.name,
        terms:[t.name,...t.aliases??[]].join(' '),detail:shortAsset(t.address)+(to?' · 경로 없음':'')})
    return [...result.values()]
  },[groups,from,to,coins,directory,same])

  function sourceOption(s:Source,byAddress=false):Option{
    const n=chains.get(s.chain)!
    return {value:sourceKey(s),asset:s,network:true,chain:n.name,label:byAddress?s.symbol+' · '+n.name:n.name,
      terms:n.terms+' '+s.symbol,detail:shortAsset(s.address)}
  }
  function matchAddress(term:string){
    const exact=addressMatches(directory,term)
    if(!exact)return
    if(!from)return exact.map(t=>sourceOption(t,true))
    return tokenOptions.filter(o=>exact.some(t=>t.chain===from.id&&t.id===o.value))
  }
  const sourceOptions=group?group.sources.map(s=>sourceOption(s)):list
  const suggested=new Map(rows?.map(row=>[row.id,row.note]))
  const options=list.filter(o=>!source||o.value!==value.from||same).map(o=>{
    const review=source&&reviewPair(source.chain,o.value)?.get(source.id)
    return {...o,detail:suggested.get(o.value)||(review?statusLabels[review.state]:o.detail)}
  })
  const targets=!source||all?options:rows?.map(r=>options.find(o=>o.value===r.id)!)??[]
  if(to&&!targets.some(t=>t.value===to.id))targets.push(options.find(o=>o.value===to.id)!)
  function chooseSource(s:Source){
    setAllFor('')
    change({from:s.chain,token:s.id,symbol:symbolKey(s.symbol),to:same||value.to===s.chain?'':value.to})
  }
  function chooseCoin(id:string){
    setAllFor('')
    if(!from){
      if(id.startsWith('symbol:'))change({from:'',to:value.to,token:'',symbol:id.slice(7)})
      else{
        const [chain,token]=JSON.parse(id)
        const selected=directory.get(chain)?.get(token)
        if(selected)chooseSource(selected)
      }
    }else change({from:from.id,to:value.to,token:id})
  }
  const empty=!from&&!to&&!group
  const ready=rows?.filter(r=>r.order<2).length??0
  return <>
    <div className="finder-line">
      <h2 id="finder-title">{same?'랩·언랩':'브릿지 찾기'}</h2>
      {!empty&&<button type="button" className="finder-mode" disabled={locked}
        onClick={()=>{setAllFor('');change(initialSelection)}}>처음부터</button>}
    </div>
    <CcipPicker label="보낼 코인" pageSize={36} disabled={locked}
      matchAddress={matchAddress} options={tokenOptions}
      value={from?value.token:group?'symbol:'+group.key:''} placeholder="코인 이름 또는 주소로 검색" onChange={chooseCoin}/>
    {empty&&<div className="coin-shortcuts">{['ETH','USDT','USDC','CHZ','SOL'].map(symbol=>
      <button type="button" key={symbol} disabled={locked} onClick={()=>chooseCoin('symbol:'+symbol)}>
        <Mark token={symbol}/>{symbol}</button>)}</div>}
    {source&&shortAsset(source.address)!=='네이티브'&&<div className="finder-address">{source.address}</div>}
    <div className="finder-networks">
      <CcipPicker label="출발 체인" options={sourceOptions} pageSize={group?10:45} menuOnly
        value={group?key:value.from} disabled={locked} placeholder="출발 체인 선택"
        onChange={id=>{
          const s=group?.sources.find(t=>sourceKey(t)===id)
          if(s)chooseSource(s)
          else if(!group)change({from:id,to:value.to===id?'':value.to,token:''})
        }}/>
      <button type="button" className="finder-reverse" disabled={locked||same||!from||!to}
        aria-label="출발과 도착 체인 바꾸기" onClick={()=>change({from:value.to,to:value.from,token:''})}>⇄</button>
      <CcipPicker label="도착 체인" options={targets} pageSize={45} value={value.to}
        disabled={locked||!targets.length} placeholder={source&&!all&&!rows?'경로 확인 중':!targets.length?'후보 없음':'도착 체인 선택'}
        onChange={id=>change({...value,to:id,receive:undefined})}/>
    </div>
    {source&&!same&&<div className="coin-destinations">
      <span role="status">{!rows?'도착 체인 확인 중…':rows.length?
        (ready?'도착 후보 '+ready+'곳':'')+(rows.length>ready?(ready?' · ':'')+'추가 확인 '+(rows.length-ready)+'곳':''):'확인된 도착 체인 없음'}</span>
      <button type="button" className="finder-mode" disabled={locked} aria-pressed={all}
        onClick={()=>setAllFor(all?'':key)}>{all?'후보만 보기':'전체 체인 보기'}</button>
    </div>}
    {source&&wrap&&<button type="button" className="coin-convert" disabled={locked}
      onClick={()=>change({...value,to:same?'':source.chain,receive:undefined})}>
      {same?'다른 체인으로 보내기':<><span>{from?.name}에서 {wrap.name}</span>
      <span>{source.symbol} → {wrap.receive?.symbol}</span></>}</button>}
  </>
}
