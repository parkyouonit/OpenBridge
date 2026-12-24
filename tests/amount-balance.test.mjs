import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {zeroAddress,parseUnits} from 'viem'
const {outputFiles}=await build({entryPoints:['src/lib/amountBalance.ts'],platform:'node',format:'esm',bundle:true,write:false})
const {portion,basisPoints,evmFunds,nativeMaximum}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))

test('Percentage selection floors base units for OFT/CCIP, custom input and limited reserves',()=>{
  const raw=59910098715212345678901n
  const funds={raw,decimals:18,precision:9}
  assert.equal(portion(funds,basisPoints('25')),'14977.524678803')
  assert.equal(portion(funds,basisPoints('12,5')),'7488.762339401')
  assert.equal(portion(funds,basisPoints('100')),'59910.098715212')
  assert.equal(portion({raw,decimals:18},5000n),'29955.04935760617283945')
  assert.equal(portion({raw:1001n,decimals:2,cap:401n},7500n),'4.01')
  assert.equal(portion({raw:101n,decimals:0},5000n),'50')
  for(const input of ['0','-1','2e1','100.01','0.001','12.345','','NaN'])assert.throws(()=>basisPoints(input))
  for(const n of [0n,1n,999999999n])assert.throws(()=>portion({...funds,raw:n},10000n))
  for(const decimals of [0,6,9,18,36])for(const pts of [1n,2500n,5000n,7500n,9999n,10000n]){
    const n=(1n<<222n)-1n
    assert.equal(parseUnits(portion({raw:n,decimals},pts),decimals),n*pts/10000n)
  }
})
test('Maximum includes network buffer and other route costs, then checks the adjusted amount again',async()=>{
  const probes=[]
  const result=await nativeMaximum(10000n,async x=>{probes.push(x);return {network:101n,extra:55n}})
  assert.deepEqual(probes,[5000n,9818n])
  assert.equal(result,9818n)
  assert.equal(portion({raw:10000n,decimals:4},10000n,result),'0.9818')
  let i=0
  assert.equal(await nativeMaximum(10000n,async()=>({network:i++ ? 800n:400n})),9000n)
  await assert.rejects(nativeMaximum(500n,async()=>({network:0n})))
  await assert.rejects(nativeMaximum(500n,async()=>({network:400n})))
  await assert.rejects(nativeMaximum(500n,async()=>{throw Error('offline')}))
  await assert.rejects(nativeMaximum(500n,async()=>({network:BigInt(i++)*10n})))
})
test('The connected source address is read on the selected chain with exact token units, without signing',async()=>{
  const account='0x'+'11'.repeat(20),other='0x'+'22'.repeat(20),token='0x'+'33'.repeat(20)
  const calls=[]
  const client={getChainId:async()=>10,getBalance:async({address})=>address===account?25n:0n,
    readContract:async({address,functionName,args})=>{
      assert.equal(address,token)
      calls.push(functionName)
      return functionName==='decimals'?6:args[0]===account?21000001n:0n
    }}
  assert.deepEqual(await evmFunds(client,10,account,zeroAddress,18),{raw:25n,decimals:18})
  const f=await evmFunds(client,10,account,token,6)
  assert.equal(portion(f,5000n),'10.5')
  assert.equal((await evmFunds(client,10,other,token,6)).raw,0n)
  await assert.rejects(evmFunds(client,10,account,token,18))
  await assert.rejects(evmFunds(client,1,account,token,6))
  await assert.rejects(evmFunds(client,10,zeroAddress,token,6))
  assert.deepEqual(calls,['balanceOf','decimals','balanceOf','decimals','balanceOf','decimals'])
})
