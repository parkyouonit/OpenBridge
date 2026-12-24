import { useEffect, useId, useRef, useState } from 'react'
import { Mark } from './Mark'
import { describe, identify, rank, ticker, type AssetRef } from '../lib/assetIdentity'
import { Badge, Provenance, Visibility, useHoldings, useUnverified } from './AssetStatus'
export type Option = { network?:boolean; unverified?:boolean; asset?: AssetRef; value: string; label: string; terms?: string; token?: string; chain?: string; detail?:string; blocked?:boolean }
function ProvenancePlain({asset}:{asset:AssetRef}) {
  const i=identify(asset)
  return <span className="asset-info"><Badge info={i}/><span>{describe(i)}</span></span>
}
function optionLabel(o: Option) {
  const info=o.asset&&identify(o.asset)
  const label=info?.symbol&&o.token&&o.label===o.token&&ticker(info.symbol)!==ticker(o.label)?info.symbol:o.label
  return <span className="option-mark">{o.unverified||info?.kind==='unknown'&&!o.network?<i className="asset-question" aria-hidden="true">?</i>:
    (o.token || o.chain) && <Mark token={o.network?undefined:info?.symbol||o.token} chain={o.chain} />}
    <span>{label}</span></span>
}
export function CcipPicker({
  label,
  placeholder,
  pageSize,
  matchAddress,
  menuOnly,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string
  placeholder?:string
  pageSize?:number
  matchAddress?:(query:string)=>Option[]|undefined
  menuOnly?:boolean
  value: string
  options: Option[]
  disabled: boolean
  onChange: (s: string) => void
}) {
  const id = useId(),
    root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    search = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(''),
    [index, setIndex] = useState(0)
  const [extra, setExtra] = useState(0)
  const term = query.trim().toLowerCase()
  const show=useUnverified()
  const exact=open&&term?matchAddress?.(query.trim()):undefined
  const assets=!!matchAddress||options.some(o=>o.asset)
  const selected=options.find(o=>o.value===value)
  const rating=(o:Option)=>o.asset?rank[identify(o.asset).kind]:o.unverified?2:0
  const searchText=(o:Option)=>{
    const info=o.asset&&identify(o.asset)
    return [o.label,o.terms,o.asset?.address,info?.symbol,info?.issuer,info?.origin].join(' ')
  }
  const hits=exact??(!open?[]:!term?options:options.filter(o=>searchText(o).toLowerCase().includes(term)||
    !!o.asset&&ticker(o.label)===ticker(term)))
  const hidden=hits.filter(o=>rating(o)===2).length
  const relevance=(o:Option)=>!term?0:o.label.toLowerCase()===term?2:o.label.toLowerCase().includes(term)?1:0
  const matched=hits.filter(o=>show||rating(o)!==2).sort((a,b)=>
    rating(a)-rating(b)||relevance(b)-relevance(a))
  const size=pageSize||(assets?40:0)
  const found=size?matched.slice(0,size+extra):matched
  const refs=found.flatMap(o=>o.asset?[o.asset]:[])
  const balance=useHoldings([...(!menuOnly&&selected?.asset?[selected.asset]:[]),...refs])
  useEffect(()=>{setIndex(0);setExtra(0)},[show])
  useEffect(() => {
    if (!open) return
    search.current?.focus()
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  function close() {
    setOpen(false)
    trigger.current?.focus()
  }
  function choose(o: Option) {
    if(o.blocked)return
    if (o.value !== value) onChange(o.value)
    close()
  }
  return (
    <div
      className="ccip-picker"
      ref={root}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false)
      }}
    >
      <span id={id + 'label'}>{label}</span>
      <button
        ref={trigger}
        type="button"
        aria-labelledby={id + 'label ' + id + 'value'}
        aria-expanded={open}
        aria-haspopup="listbox"
        disabled={disabled}
        onClick={() => {
          setQuery('')
          setIndex(0)
          setExtra(0)
          setOpen(!open)
        }}
      >
        <span id={id + 'value'}>{selected ? optionLabel(selected) : placeholder || '선택 가능한 항목 없음'}</span>
        <span aria-hidden="true">⌄</span>
      </button>
      {!menuOnly&&selected?.asset&&!open&&<div className="asset-selected">
        <Provenance asset={selected.asset}/>
        <span className="asset-balance">{balance.label(selected.asset,true)}
          {balance.connected&&<button type="button" aria-label={label+' 잔액 새로고침'} onClick={balance.refresh}>↻</button>}
        </span>
      </div>}
      {open && !disabled && (
        <div className="ccip-picker-menu">
          <input
            ref={search}
            aria-label={label + ' 검색'}
            placeholder={label + ' 검색'}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={id + 'list'}
            aria-activedescendant={found[index] ? id + 'o' + index : undefined}
            value={query}
            onChange={(e) => {
              setExtra(0)
              setQuery(e.target.value)
              setIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') {
                e.preventDefault()
                close()
              }
              if (e.key === 'Enter' && found[index]) {
                e.preventDefault()
                choose(found[index])
              }
              if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault()
                const next = Math.max(0, Math.min(found.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))
                setIndex(next)
                document.getElementById(id + 'o' + next)?.scrollIntoView({ block: 'nearest' })
              }
            }}
          />
          {assets&&<div className="asset-filter">
            <span>공식 발행 우선</span><Visibility count={hidden||undefined}/>
          </div>}
          <div id={id + 'list'} role="listbox" aria-label={label}>
            {found.map((o, i) => (
              <button
                type="button"
                key={o.value}
                tabIndex={-1}
                role="option"
                disabled={o.blocked}
                aria-disabled={o.blocked}
                id={id + 'o' + i}
                aria-selected={value === o.value}
                data-active={index === i}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(o)}
              >
                {o.asset?<span className="asset-option">
                  <span>{optionLabel(o)}<small className="picker-detail">{o.detail}</small></span>
                  <span><ProvenancePlain asset={o.asset}/><small className="asset-balance">{balance.label(o.asset)}</small></span>
                </span>:<>{optionLabel(o)}
                {o.detail && <small className="picker-detail">{o.detail}</small>}</>}
              </button>
            ))}
          </div>
          {!!size && matched.length>found.length && <button type="button" onClick={()=>setExtra(v=>v+size)}>결과 더 보기 ({found.length} / {matched.length})</button>}
          {!found.length && <p>{hidden&&!show?'미검증 토큰 '+hidden+'개가 숨겨져 있습니다.':'검색 결과가 없습니다.'}</p>}
        </div>
      )}
    </div>
  )
}
