import { isWtt } from '../lib/wormholeCatalog'
import { whProgress } from '../lib/wormholeProgress'
import { useEffect, useRef, useState } from 'react'
import { formatEther, toHex, zeroAddress } from 'viem'
import { APP_CONFIG } from '../config'
import { connectionTest, useBridgeWallet } from './BridgeWallet'
import { network, pending, same, type LiRecord } from '../lib/liCatalog'
import { client, networkCost, fingerprint, walletMatches, matchReceipt, type Call } from '../lib/liEngine'
import { withSigningLock, canRelease } from '../lib/ccipPending'
import { reserveLi, saveLi, liHistory, syncHistory } from '../lib/bridgeHistorySync'
import { isOfficial } from '../lib/officialBridge'
import { officialProgress } from '../lib/officialProgress'

type Review={record:LiRecord;stage:'claim'|'prove';call:Call;gas:bigint;time:number}
const label=(stage:string)=>stage==='prove'?'출금 증명':'수령'
async function simulate(r:LiRecord,call:Call){
  const c=client(r.toChain),account=r.sender as `0x${string}`
  const [id,price,balance,gas]=await Promise.all([c.getChainId(),c.getGasPrice(),c.getBalance({address:account}),
    c.estimateGas({account,...call}),c.call({account,...call})])
  if(id!==r.toChain||call.value!==0n||gas<=0n||price<=0n)throw Error('수령 체인과 예상 수수료를 확인하세요.')
  const fee=isWtt(r)?await networkCost(r.tool,id,account,call,gas,price):gas*price
  if(fee>balance)throw Error(network(id).name+' 수령 가스비가 부족합니다. '+formatEther(fee)+' '+network(id).symbol+' 이상이 필요합니다.')
  return fee
}
function failure(e:unknown){
  const s=e instanceof Error?e.message:''
  if(/reject|denied/i.test(s))return '지갑에서 거절했습니다.'
  return /[가-힣]/.test(s)?s.slice(0,175):'아직 증명·수령이 가능하지 않거나 네트워크 확인에 실패했습니다. 잠시 후 다시 확인하세요.'
}
export function OfficialTasks({records,locked,busy,wormhole=false}:{wormhole?:boolean;records:LiRecord[];locked:boolean;busy:(s:string)=>void}){
  const {evm,connect,setSigning,evmName}=useBridgeWallet()
  const [review,setReview]=useState<Review>()
  const [note,setNote]=useState<{id:string;text:string}>()
  const [hash,setHash]=useState('')
  useEffect(()=>{if(!review)return;const timer=setTimeout(()=>{setReview(undefined);setNote({id:review.record.id,text:'검토 시간이 만료됐습니다. 다시 확인하세요.'})},60000);return ()=>clearTimeout(timer)},[review])
  const live=useRef(0)
  useEffect(()=>{live.current++;setReview(undefined);setNote(undefined);setHash('');return ()=>{live.current++}},[evm?.address,evm?.chain,evm?.provider])
  const progress=wormhole?whProgress:officialProgress
  const prefix=wormhole?'wh_':'native_'
  const jobs=records.filter(r=>(wormhole?isWtt(r):isOfficial(r))&&r.kind==='eth-send'&&r.tx&&r.source==='success'&&r.arrival==='waiting')
  if(!evm||!jobs.length)return null
  function related(r:LiRecord){return records.filter(a=>a.tool===prefix+'claim_'+r.id||a.tool===prefix+'prove_'+r.id)}
  async function examine(r:LiRecord) {
    const id=live.current
    if(!evm||locked||!same(r.sender,evm.address))return
    busy('원래 출발 거래와 도착 상태를 확인하고 있습니다.')
    setReview(undefined);setNote({id:r.id,text:'공식 메시지와 확정 상태 확인 중…'})
    try{
      const done=related(r).find(a=>a.source==='success'&&a.tool===prefix+'claim_'+r.id)
      const step=await progress(r,done)
      if(id!==live.current)return
      if(step.arrived){saveLi({...r,arrival:'success',destinationHash:step.arrived});await syncHistory();return}
      setNote({id:r.id,text:step.note})
      if(step.call&&step.stage&&!done){
        const gas=await simulate(r,step.call)
        if(id===live.current)setReview({record:r,stage:step.stage,call:step.call,time:Date.now(),gas})
      }
    }catch(e){setNote({id:r.id,text:failure(e)})}
    finally{busy('')}
  }
  async function submit(q:Review) {
    const r=q.record,id=live.current
    if(!evm||locked||!APP_CONFIG.enableMainnetBridge||connectionTest()||!same(evm.address,r.sender)||evm.chain!==r.toChain)return
    const active=()=>id===live.current&&(wormhole?location.hash==='#wormhole':['#lifi','#l1l2'].includes(location.hash))&&Date.now()-q.time<60000
    busy('서명 전 증명과 수신 주소 확인 중…');setSigning(true)
    try{
      await withSigningLock(async()=>{
        if(!active())throw Error('수령 상태를 다시 조회하세요.')
        const now=liHistory().find(a=>a.id===r.id)
        if(!now||now.arrival!=='waiting'||r.tx!==now.tx||r.digest!==now.digest)throw Error('이미 처리했거나 상태가 바뀐 요청입니다.')
        const step=await progress(r)
        if(!step.call||step.stage!==q.stage||fingerprint(step.call)!==fingerprint(q.call)||
          (await simulate(r,step.call))>q.gas*11n/10n)throw Error('증명이나 수수료가 변경됐습니다. 다시 조회하세요.')
        await walletMatches(evm.provider,evm.address,r.toChain)
        if(!active())throw Error('수령 상태를 다시 조회하세요.')
        const task:LiRecord={...r,id:crypto.randomUUID(),time:Date.now(),fromChain:r.toChain,toChain:r.fromChain,
          tool:prefix+q.stage+'_'+r.id,token:zeroAddress,receiveToken:zeroAddress,kind:'eth-send',source:'signing',arrival:'waiting',
          digest:fingerprint(q.call),tx:undefined,destinationHash:undefined}
        await reserveLi(task)
        let sent=false
        try{
          await walletMatches(evm.provider,evm.address,r.toChain)
          if(!active())throw Object.assign(Error('수령 검토가 만료됐습니다.'),{code:4001})
          const tx=await evm.provider.request({method:'eth_sendTransaction',params:[{from:evm.address,to:q.call.to,
            data:q.call.data,value:'0x0',chainId:toHex(r.toChain)}]})
          if(typeof tx!=='string'||!/^0x[0-9a-f]{64}$/i.test(tx))throw Error('지갑 거래 결과를 확인하세요.')
          sent=true
          try{saveLi({...task,source:'submitted',tx})}catch{throw Error('거래 해시를 보관하세요. '+tx)}
          setNote({id:r.id,text:label(q.stage)+' 거래 제출 · 아래 기록에서 확인하세요.'})
        } catch(e){
          if(!sent)saveLi({...task,source:(e as {code?:number})?.code===4001||/user rejected|user denied/i.test(String(e))?'failed':'unknown'})
          throw e
        }
      })
    }catch(e){setNote({id:r.id,text:failure(e)})}
    finally{setSigning(false);busy('');setReview(undefined)}
  }
  async function recover(task:LiRecord,id:string){
    if(locked||!canRelease(task))return
    busy('수령 거래 대조 중…')
    try{await withSigningLock(async()=>{
      const next=await matchReceipt(task,hash.trim())
      if(liHistory().some(a=>a.id!==task.id&&same(a.tx,next.tx)))throw Error('이미 저장된 거래입니다.')
      saveLi(next);await syncHistory();setHash('')
    })}catch(e){setNote({id,text:failure(e)})}finally{busy('')}
  }
  return <div className="official-tasks"><strong>{wormhole?'Wormhole · 도착 지갑에서 수령':'공식 브릿지 · 진행 중'}</strong>
    {jobs.map(r=>{
      const dest=network(r.toChain),prev=related(r).find(pending)
      const q=review?.record.id===r.id?review:undefined
      return <div key={r.id} className="li-box">
        <strong>{network(r.fromChain).name} → {dest.name} · {r.amount} {r.symbol} → {r.targetSymbol}</strong>
        <small>출발 거래 {r.tx}</small>
        {wormhole&&<small>{dest.name}에서 수령 · {dest.symbol} 가스비 필요</small>}
        {note?.id===r.id&&<p role="status">{note.text}</p>}
        {prev?<><p>증명 또는 수령 요청 결과 확인 중입니다.</p>{canRelease(prev)&&<>
          <input aria-label="증명 또는 수령 거래 해시" value={hash} onChange={e=>setHash(e.target.value)} placeholder="0x…"/>
          <button disabled={locked||!hash} onClick={()=>void recover(prev,r.id)}>거래 대조</button></>}</>:
        <><button disabled={locked} onClick={()=>void examine(r)}>{wormhole?'도착 상태·수령 확인':'도착·증명·수령 확인'}</button>
          {q&&<><dl><dt>이번 서명</dt><dd>{dest.name} · {label(q.stage)}</dd>
            <dt>수신 주소</dt><dd>{r.recipient}</dd><dt>공식 계약</dt><dd>{q.call.to}</dd>
            <dt>수령 토큰</dt><dd>{r.receiveToken===zeroAddress?dest.symbol:r.receiveToken}</dd><dt>추가 송금</dt><dd>0 {dest.symbol}</dd><dt>예상 가스비</dt><dd>{formatEther(q.gas)} {dest.symbol}</dd></dl>
            {evm.chain!==r.toChain?<button disabled={locked} onClick={()=>void connect({id:dest.id,name:dest.name,add:async()=>({
              nativeCurrency:{name:dest.symbol,symbol:dest.symbol,decimals:dest.decimals},rpcUrls:dest.rpc,blockExplorerUrls:[dest.explorer]})})}>
              {dest.name} 전환 후 다시 확인</button>:
            <button className="bridge-primary-cta" disabled={locked||!APP_CONFIG.enableMainnetBridge||connectionTest()}
              onClick={()=>void submit(q)}>{wormhole?'마지막 단계 · ':''}{evmName}에서 {label(q.stage)} 서명</button>}
          </>}
        </>}
      </div>
    })}
  </div>
}
