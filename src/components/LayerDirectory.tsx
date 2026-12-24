import { chainKey } from '../lib/assetIdentity'
import { Provenance } from './AssetStatus'
import { useState } from 'react'
import { assetId, layerTerms, stargateLink, type DirectoryChoice, type LayerAsset } from '../lib/layerDirectory'
import type { BridgeBackendChain } from '../lib/stargateBackend'
import type { Shortcut } from '../lib/recentRoutes'
import { Mark } from './Mark'
import { CcipPicker } from './CcipPicker'

function Contract({chain, value}:{chain:string;value:string}) {
  const [status,setStatus]=useState('')
  return <div className="sol-contract">
    <span>{chain}</span><code>{value}</code>
    {value!=='네이티브 토큰' && <button type="button" onClick={async()=>{
      try {await navigator.clipboard.writeText(value);setStatus('복사됨')}
      catch {setStatus('주소를 길게 눌러 복사하세요')}
      setTimeout(()=>setStatus(''),2500)
    }}>{status || '복사'}</button>}
  </div>
}
const order = ['ETH','SOL','USDC','USDT','USDe','WBTC','TREAD','ZRO','LINK','HYPE','BNB']
const rank=(s:string)=>order.includes(s)?order.indexOf(s):order.length
function tokenOptions(items:LayerAsset[],n?:BridgeBackendChain) {
  return [...items].sort((a,b)=>rank(a.symbol)-rank(b.symbol)||a.symbol.localeCompare(b.symbol)).map(a=>({
    value:assetId(a), asset:{chain:chainKey(n),address:a.native?'native':a.address}, label:a.symbol, token:a.symbol,chain:a.chain,
    detail:a.native?'네이티브 토큰':(a.name!==a.symbol ? a.name+' · ':'')+a.address.slice(0,6)+'…'+a.address.slice(-5),
    terms:a.address+' '+a.name
  }))
}
export function LayerDirectory({selection,setSelection,assets,chains,loading,disabled,close,direct}:{
  selection:DirectoryChoice; setSelection:(s:DirectoryChoice)=>void; assets:LayerAsset[]; chains:BridgeBackendChain[]
  loading:boolean; disabled:boolean; close:()=>void; direct:(r:Shortcut)=>void
}) {
  const {from,to,token,receive} = selection
  const source = chains.find(c=>c.key===from), dest=chains.find(c=>c.key===to)
  const send = assets.filter(a=>a.chain===from)
  const selected = send.find(a=>assetId(a)===token)
  const matches = selected ? assets.filter(a=>a.mesh===selected.mesh && a.chain!==from) : []
  const destinations = new Set(matches.map(a=>a.chain))
  const ends = matches.filter(a=>a.chain===to)
  const target = ends.length===1?ends[0]:ends.find(a=>assetId(a)===receive)
  const link = selected && target && stargateLink(selected,target)
  function chainOptions(exclude:string, limit=false) {
    return chains.filter(c=>c.key!==exclude && (!limit || destinations.has(c.key))).map(c=>({
      value:c.key,label:c.name,chain:c.key,terms:layerTerms(c),detail:(c.nativeSymbol || c.family)+' · EID '+c.eid
    }))
  }
  const ready = !loading && !disabled
  const useDirect=source?.family==='evm' && dest?.family==='evm' && selected?.adapters.length===1 &&
    target?.adapters.length===1 && ends.length===1 && !target.native && !selected.native
  return <div className="zeta-main sol-layer">
    <section className="bridge-transfer-card zeta-form" aria-label="LayerZero 전체 경로">
      <div className="sol-title"><strong>전체 경로 · {chains.length}개 체인</strong>
        <button type="button" disabled={disabled} onClick={close}>기본 화면</button></div>
      <div className="ccip-pair">
        <CcipPicker label="출발 체인" disabled={!ready} value={from} options={chainOptions(to)}
          onChange={key=>setSelection({from:key,to})}/>
        <CcipPicker label="도착 체인" disabled={!ready || !!selected && !destinations.size} value={to}
          options={chainOptions(from,!!selected)} placeholder="도착 체인 선택"
          onChange={key=>setSelection({from,to:key,token})}/>
      </div>
      <button type="button" disabled={!ready || !dest} onClick={()=>setSelection({from:to,to:from,
        token:target?assetId(target):undefined,receive:selected?assetId(selected):undefined})}>⇅ 방향 바꾸기</button>
      <CcipPicker label="브릿지 토큰" value={token || ''} disabled={!ready || !send.length} placeholder="토큰 선택"
        options={tokenOptions(send,source)} onChange={id=>{
          const chosen=send.find(a=>assetId(a)===id)
          const peers=assets.filter(a=>a.mesh===chosen?.mesh && a.chain!==from)
          const next=peers.some(p=>p.chain===to)?to:''
          setSelection({from,to:next,token:id})
        }}/>
      {loading && <p role="status">LayerZero 토큰 목록을 불러오는 중…</p>}
      {!loading && !send.length && <p role="alert">현재 공식 토큰 목록을 확인할 수 없습니다. 새로고침해 주세요.</p>}
      {selected && !destinations.size && <p role="alert">{selected.symbol}의 다른 체인 배포를 확인할 수 없습니다. 다른 토큰을 선택하세요.</p>}
      {selected && !target && destinations.size>0 && !ends.length && <p role="status">선택한 토큰이 등록된 도착 체인 {destinations.size}개 중 하나를 선택하세요.</p>}
      {ends.length>1 && <CcipPicker label="도착 토큰" value={receive || ''} options={tokenOptions(ends,dest)} disabled={!ready}
        placeholder="주소로 구분해 주세요" onChange={receive=>setSelection({...selection,receive})}/>}
      {selected && source && <Contract chain={source.name+' · '+selected.symbol} value={selected.native?'네이티브 토큰':selected.address}/>}
      {target&&dest&&<Provenance prefix="도착" asset={{chain:chainKey(dest),address:target.native?'native':target.address}}/>}
      {target && dest && <Contract chain={dest.name+' · '+target.symbol} value={target.native?'네이티브 토큰':target.address}/>}
      {selected && target && source && dest && link && <>
        <div className="sol-summary"><Mark token={selected.symbol} chain={from}/><strong>{selected.symbol}</strong>
          <span>{source.name} → {dest.name}</span></div>
        {useDirect ? <>
          <p>기본 화면에서 양쪽 OFT 계약을 다시 확인합니다. 수량을 입력하고 수수료를 조회하세요.</p>
          <button className="bridge-primary-cta" type="button" disabled={!ready} onClick={()=>direct({
            protocol:'layerzero',from,to,fromName:source.name,toName:dest.name,token:selected.address,
            symbol:selected.symbol,mode:'direct',adapter:selected.adapters[0],receiveToken:target.address,
            receiveAdapter:target.adapters[0],layerIds:[source.chainId,dest.chainId],endpointIds:[source.eid,dest.eid],
          })}>이 경로로 전송 준비</button>
        </> : <>
          <p>이 경로는 외부 확인이 필요합니다. Stargate에서 지원 여부, 체인과 토큰 주소를 다시 확인하세요. 지갑은 직접 연결해야 합니다.</p>
          {ready && <a className="bridge-primary-cta" rel="noreferrer noopener" target="_blank" href={link}>Stargate에서 경로 열기 ↗</a>}
        </>}
      </>}
    </section>
  </div>
}
