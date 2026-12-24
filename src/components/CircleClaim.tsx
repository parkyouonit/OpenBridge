import { useLayoutEffect, useRef, useState } from 'react'
import { formatEther, formatUnits } from 'viem'
import { useBridgeWallet, connectionTest } from './BridgeWallet'
import { chainFor, type ChzPair, type ChzRoute } from '../lib/chzTransfer'
import { circleStatus, receiveCircle, type Claim } from '../lib/circleEngine'
import { withSigningLock } from '../lib/ccipPending'

type Props={pair:ChzPair;route:ChzRoute;initial:string;locked:boolean;blocked:boolean;setBusy:(value:boolean)=>void}
export function CircleClaim({pair,route:r,initial,locked,blocked,setBusy}:Props){
  const {evm,connect,setSigning}=useBridgeWallet()
  const [input,setInput]=useState(initial)
  const [claim,setClaim]=useState<Claim>()
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [submitted,setSubmitted]=useState('')
  const version=useRef(0),active=useRef(false)
  const dest=chainFor(r.to),id=r.to.evm!,account=evm?.address
  const ready=account&&evm.chain===id
  const hash=input.trim()
  const key='bridge:cctp:claim:'+account+':'+hash.toLowerCase()
  useLayoutEffect(()=>{
    setClaim(undefined);setNotice('');setError('');version.current++
    try{setSubmitted(localStorage.getItem(key)||'')}catch{setSubmitted('')}
    return ()=>{version.current++}
  },[key,evm?.provider,evm?.chain])
  async function act(){
    if(locked||active.current)return
    if(!account||!evm||!ready)return connect({id,name:r.to.name,add:async()=>({
      nativeCurrency:{name:dest.gas,symbol:dest.gas,decimals:18},rpcUrls:dest.rpc,blockExplorerUrls:[dest.explorer],
    })})
    const rev=version.current
    active.current=true;setBusy(true);setError('');setNotice('')
    try{
      if(!claim||claim.done||submitted){
        const q=await circleStatus(pair,account,hash)
        if(rev!==version.current)return
        setClaim(q)
        if(q.done){setNotice('이미 처리된 Circle 메시지입니다. 수령 주소에서 USDC 잔액을 확인하세요.');return}
        if(submitted)setNotice('수령 요청을 이미 제출했습니다. 거래 결과를 먼저 확인하세요.')
        return
      }
      const current=()=>{
        if(rev!==version.current||blocked||connectionTest()||location.hash!=='#chiliz'||localStorage.getItem(key))
          throw Error('계정이나 수령 상태가 달라졌습니다. 다시 확인하세요.')
      }
      current()
      setSigning(true)
      await withSigningLock(async()=>{
        let started=false
        try{
          const result=await receiveCircle(pair,claim,evm.provider,()=>{
            current()
            localStorage.setItem(key,'requested');setSubmitted('requested');started=true
          })
          localStorage.setItem(key,result);setSubmitted(result)
          setNotice('수령 거래를 제출했습니다. 확인 후 수령 상태를 다시 조회하세요.')
        }catch(e){
          if(started&&(e as {code?:number})?.code===4001){localStorage.removeItem(key);setSubmitted('')}
          throw e
        }
      })
    }catch(e){
      const msg=e instanceof Error?e.message:''
      setError((e as {code?:number})?.code===4001?'지갑 요청을 취소했습니다.':
        /[가-힣]/.test(msg)?msg.slice(0,200):'수령 상태 확인에 실패했습니다. 원래 거래 해시와 네트워크를 확인하세요.')
    }finally{
      if(claim){setClaim(undefined);setSigning(false)}
      active.current=false;setBusy(false)
    }
  }
  return <div className="chz-summary">
    <label className="chz-address">출발 거래 해시
      <input aria-label="출발 거래 해시" placeholder="0x…" value={input} maxLength={66} spellCheck={false}
        disabled={locked} onChange={e=>setInput(e.target.value)}/>
    </label>
    <small>{r.from.name} 전송에 쓴 지갑으로 {r.to.name}에서 수령합니다. 사용 승인 거래는 제외됩니다.</small>
    {claim&&<>
      <p>수령 수량<strong>{formatUnits(claim.amount,6)} USDC</strong></p>
      <code>수령 주소 · {claim.recipient}</code>
      {!claim.done&&<><p>예상 가스비<b>{formatEther(claim.gas)} {dest.gas}</b></p>
        <code>수령 계약 · {claim.tx.to}</code></>}
    </>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {submitted&&/^0x[\da-f]{64}$/i.test(submitted)&&<a target="_blank" rel="noopener noreferrer"
      href={dest.explorer+'/tx/'+submitted}>도착 거래 확인</a>}
    {submitted&&!claim?.done&&<button type="button" className="chz-edit" disabled={locked} onClick={()=>{
      localStorage.removeItem(key);setSubmitted('');setClaim(undefined);setNotice('')
    }}>지갑에서 수령 실패 또는 취소를 확인했습니다</button>}
    <button type="button" className="bridge-primary-cta" disabled={locked||!!ready&&!hash||!!claim&&!claim.done&&!submitted&&blocked}
      onClick={()=>void act()}>{!account?'전송 지갑 연결':!ready?r.to.name+' 전환':!claim||claim.done||submitted?'수령 상태 확인':'USDC 수령 서명'}</button>
  </div>
}
