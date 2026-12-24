import marks from '../lib/markIndex.json'
import { useState } from 'react'
function Logo({ name, kind }: { name: string; kind: 'chains'|'tokens' }) {
  const key = kind === 'chains' ? name.toLowerCase().replace(/[^a-z0-9]/g,'').replace(/mainnet$/,'') : name.toLowerCase()
  const map = marks[kind] as Record<string,string>
  const [broken,setBroken] = useState('')
  const src = Object.prototype.hasOwnProperty.call(map,key) ? map[key] : ''
  return src && broken !== src ? <img src={'/bridge-marks-v1/'+src} alt="" loading="lazy" decoding="async"
    onError={()=>setBroken(src)} /> : <span className="mark-letters">{name.slice(0,2).toUpperCase() || '·'}</span>
}
export function Mark({token,chain}:{token?:string;chain?:string}) {
  return <span aria-hidden="true" className={'bridge-mark '+(token?'coin':'network')}>
    <Logo name={token||chain||''} kind={token?'tokens':'chains'}/>
    {token && chain && <span className="mark-badge"><Logo name={chain} kind="chains"/></span>}
  </span>
}
