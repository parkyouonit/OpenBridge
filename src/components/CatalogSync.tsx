import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import './CatalogSync.css'

type Result={note?:string;partial?:boolean}
type Apply=()=>Result|void
type Options={scope:string;paused:boolean;read:(signal:AbortSignal,force:boolean,publish:(step:()=>void)=>void)=>Promise<Apply>;failed?:(error:unknown)=>void}
const cycle=15*60_000
const retry=2*60_000
export function useCatalogSync(opts:Options){
  const ref=useRef(opts)
  const [state,set]=useState({key:'',updated:0,loading:false,error:false,partial:false,note:''})
  const trigger=useRef(()=>{})
  useLayoutEffect(()=>{ref.current=opts})
  useEffect(()=>{
    const key=opts.scope
    const controller=new AbortController()
    let due=0,pending=false,latest:Apply|undefined
    const current=()=>!controller.signal.aborted&&key===ref.current.scope
    // Independent providers may finish at different times. Partial results
    // follow the same visibility, route and wallet locks as the final update.
    const waiting: Array<()=>void>=[]
    const flush=()=>{
      if(!current()||ref.current.paused||document.hidden)return
      for(const step of waiting.splice(0))step()
    }
    const publish=(step:()=>void)=>{if(current()){waiting.push(step);flush()}}
    const apply=()=>{
      if(!current()||!latest||ref.current.paused||document.hidden)return
      const commit=latest
      latest=undefined
      const res=commit()
      set({key,updated:Date.now(),loading:false,error:false,partial:!!res?.partial,note:res?.note||''})
      due=Date.now()+(res?.partial?retry:cycle)
    }
    async function refresh(force=false){
      if(!current()||document.hidden||ref.current.paused)return
      flush()
      if(pending)return
      if(!force&&!latest&&due>Date.now())return
      pending=true
      try{
        if(!latest){
          set(old=>({...old,key,updated:old.key===key?old.updated:0,loading:true,error:false}))
          latest=await ref.current.read(controller.signal,force,publish)
        }
        apply()
      }catch(e){
        if(current()){
          due=Date.now()+retry
          set(old=>({...old,key,loading:false,error:true}))
          ref.current.failed?.(e)
        }
      }finally{pending=false}
    }
    trigger.current=()=>void refresh(true)
    const tick=()=>void refresh()
    const timer=setInterval(tick,15000)
    document.addEventListener('visibilitychange',tick)
    window.addEventListener('online',tick)
    window.addEventListener('focus',tick)
    window.addEventListener('bridge-catalog-ready',tick)
    tick()
    return ()=>{
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange',tick)
      window.removeEventListener('online',tick)
      window.removeEventListener('focus',tick)
      window.removeEventListener('bridge-catalog-ready',tick)
    }
  },[opts.scope])
  useEffect(()=>{if(!opts.paused)window.dispatchEvent(new Event('bridge-catalog-ready'))},[opts.paused])
  const changed=state.key!==opts.scope
  const stamp=state.updated?new Date(state.updated).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',hour12:false}):''
  const text=opts.paused?'거래 검토 중 · 자동 갱신 대기':changed||state.loading?'토큰 목록 확인 중…':
    state.error?'갱신 실패 · '+(stamp?stamp+' 목록 유지':'최신 목록 확인 불가')+' · 다시 시도 예정':
    (state.partial?'일부만 확인':'자동 갱신')+' · '+stamp+(state.note?' · '+state.note:'')
  return <div className="catalog-sync" data-warn={!changed&&(state.error||state.partial)}>
    <span role="status" title="화면을 열 때와 사용 중 15분마다 조회합니다. 서명과 검토 중에는 갱신을 보류합니다.">{text}</span>
    <button type="button" disabled={opts.paused||changed||state.loading} onClick={()=>trigger.current()}>목록 갱신</button>
  </div>
}
