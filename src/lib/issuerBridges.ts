// Reviewed endpoints only. A ticker, a remote token list or a URL parameter
// must never select a project, its contract or its website.
import type { Address } from 'viem'

type Endpoint = { chain: number; key: string; symbol: string; address: Address }
type Oft = Endpoint & { adapter: Address; eid: number }
type Project = { name: string; documentation: string } & (
  | { protocol: 'layerzero'; a: Oft; b: Oft; website: (from: Oft, to: Oft) => string }
  | { protocol: 'ccip'; a: Endpoint; b: Endpoint; website: string }
)

// The official CHZ catalog uses a separate Ethereum bridge and four OFT
// deployments. In particular the Wormhole CHZ mint on Solana is a different asset.
export type ChzNetwork = {
  key: string; name: string; evm?: number; address: string
  station?: import('./verifiedOft').Station
  circle?: import('./circleCatalog').Circle
  destinations: readonly string[]
}
export const chilizNetworks: readonly ChzNetwork[] = [
  { key:'ethereum', name:'Ethereum', evm:1, address:'0x3506424F91fD33084466F402d5D97f05F8e3b4AF',
    destinations:['chiliz'] },
  { key:'chiliz', name:'Chiliz', evm:88888, address:'native',
    destinations:['ethereum','base','solana','robinhood'] },
  { key:'base', name:'Base', evm:8453, address:'0x70c8392DE9b39a1E48d12A70Af6FF4Be25D6D0A2',
    destinations:['chiliz','solana','robinhood'] },
  { key:'solana', name:'Solana', address:'6eftxVbSAunVEoxUWdGhPdxg5UdsJ8Wkwy5w5YFuxouw',
    destinations:['chiliz','base','robinhood'] },
  { key:'robinhood', name:'Robinhood', evm:4663, address:'0xdAdcc903a92d2C1a97b2A5465faa12C1EBb9c7ef',
    destinations:['chiliz','base','solana'] },
]

function chilizNetwork(id: string) {
  return chilizNetworks.find(n=>(n.evm ? 'evm:'+n.evm : n.key) === id)
}
export function chilizBridge(source: string,destination: string) {
  const from = chilizNetwork(source), to = chilizNetwork(destination)
  if (!from || !to || !from.destinations.includes(to.key)) return
  const ethereum = from.evm === 1 || to.evm === 1
  const asset = (n: ChzNetwork) => ({symbol:'CHZ',name:'Chiliz 칠리즈',address:n.address})
  return {
    send:asset(from), receive:asset(to), from, to, ethereum,
    documentation:ethereum ? 'https://docs.chiliz.com/learn/about-bridging/using-chiliz-bridge'
      : 'https://docs.chiliz.com/quick-start/token-contract-addresses',
    note:ethereum ? (from.evm === 1 ? 'ERC-20 CHZ → 네이티브 CHZ' : '네이티브 CHZ → ERC-20 CHZ')
      : from.name+' → '+to.name+' · LayerZero',
  }
}

export const projects: Project[] = [
  {
    name: 'USDT0', protocol: 'layerzero',
    documentation: 'https://docs.tenet.network/technical-documentation/deployments',
    website: (from, to) => 'https://usdt0.to/transfer?' + new URLSearchParams({
      destination: to.key, source: from.key, token: 'usdt0',
    }),
    a: {
      chain: 1, key: 'ethereum', eid: 30101, symbol: 'USDT',
      address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
      adapter: '0x6C96dE32CEa08842dcc4058c14d3aaAD7Fa41dee',
    },
    b: {
      chain: 42161, key: 'arbitrum', eid: 30110, symbol: 'USDT0',
      address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9',
      adapter: '0x14E4A1B13bf7F943c8ff7C51fb60FA964A298D92',
    },
  },
  {
    name: 'Aave GHO', protocol: 'ccip',
    documentation: 'https://aave.com/help/gho-stablecoin/bridging-gho',
    website: 'https://app.aave.com/',
    a: { chain: 1, key: 'ethereum', symbol: 'GHO', address: '0x40D16FC0246aD3160Ccc09B8D0D3A2cD28aE6C2f' },
    b: { chain: 42161, key: 'arbitrum', symbol: 'GHO', address: '0x7dfF72693f6A4149b17e7C6314655f6A9F7c8B33' },
  },
]

export function projectPairs(source: number, destination: number) {
  return projects.filter(({ a, b }) =>
    (a.chain === source && b.chain === destination) || (a.chain === destination && b.chain === source)
  ).map(project => {
    const forward = project.a.chain === source
    if (project.protocol === 'layerzero') {
      const [from, to] = forward ? [project.a, project.b] : [project.b, project.a]
      return { ...project, from, to, link: project.website(from, to) }
    }
    const [from, to] = forward ? [project.a, project.b] : [project.b, project.a]
    return { ...project, from, to, link: project.website }
  })
}
