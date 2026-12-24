import { useMemo, useState } from 'react'
import { BRIDGE_CHAINS } from '../bridge'
import { chainIndex, evmWtt, layerNumber, supportsPlus, type Directory, type Selection } from '../lib/bridgeFinder'
import { loadBridgeMetadata } from '../lib/bridgeMetadata'
import { loadCatalog } from '../lib/ccipNetworks'
import { nets } from '../lib/liCatalog'
import { tokensFor } from '../lib/liEngine'
import { fetchBridgeChains } from '../lib/stargateBackend'
import { useCatalogSync } from './CatalogSync'

// Public catalog data only. Keep the last usable response when switching
// between the finder and the quote form. No wallet or transfer data is cached.
let latest: Directory = { layer: BRIDGE_CHAINS.map(c=>({...c, family:'evm', rpcUrls:[...c.rpcUrls]})) }
const updated = new Map<string,number>()
const pending = new Map<string,Promise<unknown>>()
function shared<T>(key: string, load: ()=>Promise<T>): Promise<T> {
  if (!pending.has(key)) pending.set(key,load().finally(()=>pending.delete(key)))
  return pending.get(key) as Promise<T>
}
type Commit = () => { partial?:boolean } | void

export function useFinderCatalog(selection: Selection,paused: boolean) {
  const [data,setData] = useState(latest)
  const chains = useMemo(()=>chainIndex(data),[data])
  const from = chains.get(selection.from), to = chains.get(selection.to)
  const sync = useCatalogSync({
    scope: ['finder',selection.from,selection.to,!!from,!!to].join('/'), paused,
    read: async (signal,force,publish) => {
      const issues = new Set<string>()
      const jobs: Promise<void>[] = []
      function job(key: string,label: string,load: ()=>Promise<Commit>) {
        if (!force && Date.now() - (updated.get(key) || 0) < 15*60_000) return
        jobs.push(load().then(commit=>publish(()=>{
          try {
            const result = commit()
            if (result?.partial) issues.add(label)
            else updated.set(key,Date.now())
            latest = {...latest}
            setData(latest)
          } catch { issues.add(label) }
        })).catch(()=>{ issues.add(label) }))
      }
      job('chains','LayerZero',async()=>{
        const list = await shared('chains',fetchBridgeChains)
        if (!list.chains?.length || !list.assets?.length) throw Error()
        return ()=>{
          if (!list.saved || !latest.assets?.length) latest = {...latest,layer:list.chains,assets:list.assets}
          return {partial:list.saved}
        }
      })
      job('metadata','OFT',async()=>{
        const {rows} = await shared('metadata',loadBridgeMetadata)
        if (!rows.length) throw Error()
        return ()=>{latest = {...latest,metadata:rows}}
      })
      job('ccip','CCIP',async()=>{
        const ccip = await shared('ccip',loadCatalog)
        if (!ccip.networks.size || !ccip.routes.size || !Object.keys(ccip.tokens).length) throw Error()
        return ()=>{latest = {...latest,ccip}}
      })
      if (from && from.id !== to?.id) {
        const a = from.evm && nets.get(from.evm), b = to?.evm && nets.get(to.evm)
        if (a) for (const n of (b ? [a,b] : [a])) job('li:'+n.id,'LI.FI',async()=>{
          const tokens = await shared('li:'+n.id,()=>tokensFor(n,true))
          return ()=>{latest = {...latest,li:new Map(latest.li).set(n.id,tokens)}}
        })
      }
      // Avoid scanning intermediate pairs while both chain pickers are being edited.
      await new Promise(resolve=>setTimeout(resolve,550))
      if (signal.aborted) return ()=>{}
      if (from && to) {
        if (from.id === to.id) job('wrap','랩·언랩',async()=>
          (await import('../lib/wrapSync')).syncWrap(signal))
        else {
          const layer = layerNumber(from,to)
          if (layer && layer!==2741) job('l2:'+layer,'체인 공식',async()=>
            (await import('../lib/officialSync')).syncOfficial(layer,signal))
          const pair = from.id+'>'+to.id
          if (evmWtt(from,to)) job('evm:'+pair,'WTT',async()=>
            (await import('../lib/whEvmSync')).syncWhEvm(from.evm!,to.evm!,signal,force))
          for (const kind of ['NTT','WTT'] as const)
            if (supportsPlus(kind,from,to)) job(kind+':'+pair,kind,async()=>
              (await import('../lib/whPlusSync')).syncPlus(kind,from.wh!.key,to.wh!.key,signal))
        }
      }
      await Promise.all(jobs)
      return ()=>({partial:issues.size>0,note:issues.size ? [...issues].join(' · ')+' 갱신 지연' : ''})
    },
  })
  return {data,chains,from,to,sync}
}
