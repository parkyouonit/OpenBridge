// V2 mainnet endpoint IDs also include Sepolia for migrations. Exclude it explicitly.
export function mainnetEndpoint(key, raw) {
  const d = raw?.chainDetails
  if (!/^[a-z0-9_-]+$/i.test(key) || raw?.environment !== 'mainnet' || d?.chainStatus !== 'ACTIVE' ||
      !d.chainType || key === 'sepolia' || Number(d.nativeChainId) === 11155111) return
  const deployment = raw.deployments?.find(x => Number(x?.version)===2 && x?.stage==='mainnet' &&
    Number.isInteger(Number(x?.eid)) && Number(x.eid)>=30100 && Number(x.eid)<40000)
  return deployment && Number(deployment.eid)
}

export function directoryAssets(metadata, chains) {
  const result = new Map()
  for (const chain of chains) {
    const tokens = metadata[chain.key]?.tokens || {}
    for (const [address,t] of Object.entries(tokens)) {
      if (!t?.symbol || !t.tokenMeshId || !Number.isInteger(t.decimals) || t.decimals<0 || t.decimals>255) continue
      const adapter = ['ProxyOFT','WABProxyOFT'].includes(t.type)
      // Proxy addresses cannot be used as a transfer token. Use the underlying mint/contract.
      const token = adapter ? t.erc20TokenAddress : address
      if (!token || typeof token!=='string' || token.length>320 || /[\s<>]/.test(token)) continue
      const native = t.type==='NativeToken'
      if (!native && /^0x0+$/i.test(token)) continue
      if (chain.family==='evm' && !/^0x[0-9a-f]{40}$/i.test(token)) continue
      if (chain.family==='solana' && !native && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(token)) continue
      const id = JSON.stringify([chain.key, t.tokenMeshId, chain.family==='evm'?token.toLowerCase():token])
      let item = result.get(id)
      if (!item) {
        item = { chain:chain.key, mesh:t.tokenMeshId, address:token, symbol:t.symbol, name:t.name || t.symbol,
          decimals:t.decimals, native, adapters:[] }
        result.set(id,item)
      }
      if (!adapter) {
        item.symbol=t.symbol
        item.name=t.name || item.name
        item.native=native
      }
      if (chain.family==='evm' && !item.native && (adapter || t.type==='NativeOFT') &&
          Number(t.oftVersion)===3 && Number(t.eid)===chain.eid && /^0x[\da-f]{40}$/i.test(address) &&
          !item.adapters.includes(address)) item.adapters.push(address)
    }
  }
  return [...result.values()]
}
