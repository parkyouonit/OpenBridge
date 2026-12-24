import {getWallets} from '@wallet-standard/app'
import {aptosWallets} from './ccipAptos'
import type {PlusChain} from './whCatalogPlus'
import type {WalletProvider} from './wallet'
import type {Jupiter} from './zetaWallets'

export type Linked={name:string;address:string;wallet:any;account?:any;signer?:any}
export type Shared={evm?:{provider:WalletProvider;address:string;chain:number};jupiter?:string;wallet?:Jupiter}
export type Connections=Record<string,Linked|undefined>
export const cosmosNetwork=(n:PlusChain)=>n.key==='Injective'?'injective-1':'pacific-1'
export function connected(c:PlusChain,shared:Shared,links:Connections):Linked|undefined{
  if(c.platform==='Evm')return shared.evm?{name:'EVM',address:shared.evm.address,wallet:shared.evm.provider}:undefined
  if(c.key==='Solana')return shared.jupiter&&shared.wallet?{name:shared.wallet.name,address:shared.jupiter,wallet:shared.wallet}:undefined
  return links[c.key]
}
export function choicesFor(n:PlusChain):any[]{
  const root=window as any
  if(n.key==='Near')return root.near?.isSender?[root.near]:[]
  if(n.key==='Aptos')return aptosWallets()
  if(n.key==='Sui')return getWallets().get().filter(w=>w.chains.includes('sui:mainnet')&&w.features['standard:connect']&&w.features['sui:signAndExecuteTransaction'])
  if(n.key==='Fogo')return getWallets().get().filter(w=>w.chains.includes('fogo:mainnet')&&w.features['standard:connect']&&w.features['solana:signAndSendTransaction'])
  if(n.platform==='Cosmwasm')return [root.keplr,root.leap].filter(w=>w?.enable&&w?.getOfflineSigner)
  if(n.key==='Algorand')return [root.AlgoSigner].filter(w=>w?.accounts&&w?.signTxn)
  return []
}
export function walletName(n:PlusChain,w:any){
  if(n.key==='Near')return 'Sender'
  return w.name|| (n.key==='Algorand'?'AlgoSigner':w===(window as any).keplr?'Keplr':'Leap')
}
export async function attach(n:PlusChain,w:any):Promise<Linked>{
  const name=walletName(n,w)
  if(n.key==='Near'){
    if(!w.isSignedIn())await w.requestSignIn({contractId:'',methodNames:[]})
    if(!w.getAccountId()||w.account()?.connection?.networkId!=='mainnet')throw Error('Sender에서 NEAR 메인넷을 선택하세요.')
    return {name,wallet:w,address:w.getAccountId()}
  }
  if(n.key==='Aptos'){
    const f=w.features
    if((await f['aptos:connect'].connect()).status!=='Approved'||Number((await f['aptos:network'].network()).chainId)!==1)
      throw Error('Aptos 메인넷 연결이 필요합니다.')
    return {name,wallet:w,address:(await f['aptos:account'].account()).address.toString()}
  }
  if(n.key==='Sui'||n.key==='Fogo'){
    const chain=n.key==='Sui'?'sui:mainnet':'fogo:mainnet'
    const {accounts}=await w.features['standard:connect'].connect()
    const account=accounts.find((a:any)=>a.chains.includes(chain))
    if(account)return {name,wallet:w,account,address:account.address}
  }
  if(n.platform==='Cosmwasm'){
    const chain=cosmosNetwork(n)
    await w.enable(chain)
    const signer=w.getOfflineSigner(chain),[account]=await signer.getAccounts()
    if(account)return {name,address:account.address,wallet:w,signer}
  }
  if(n.key==='Algorand'){
    await w.connect()
    const [a]=await w.accounts({ledger:'MainNet'})
    if(a)return {name,wallet:w,address:a.address}
  }
  throw Error('지원되는 메인넷 계정을 찾을 수 없습니다.')
}
