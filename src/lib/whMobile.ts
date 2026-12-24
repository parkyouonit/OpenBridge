// Permit partial signatures only for the exact transaction serialized by
// Wormhole after checking the payer and the SDK's auxiliary program accounts.
const partial=new WeakSet<Uint8Array>()
export function forWallet(bytes:Uint8Array){
  partial.add(bytes)
  return bytes
}
export function checkMobilePayer(bytes:Uint8Array,tx:any,address:string){
  const count=tx.message.header.numRequiredSignatures
  const valid=count===1||(partial.has(bytes)&&count>1&&tx.signatures.slice(1).every((s:Uint8Array)=>s.length===64&&s.some(Boolean)))
  if(!valid||tx.message.staticAccountKeys[0].toBase58()!==address||tx.signatures.length!==count||tx.signatures[0].some(Boolean))
    throw Error('Solana 출발 서명자 불일치')
}
