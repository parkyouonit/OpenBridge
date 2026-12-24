import report from './routeReviews.json'

export const statusLabels = { direct:'직접 전송', via:'경유 전송', quote:'견적 필요', access:'권한 필요', none:'경로 없음', pending:'조사 중' }
export type Review = {
  src:string; dst:string; token:string; symbol:string
  state:keyof typeof statusLabels; reason:string; targets:string[]
}
export const reviewedOn = report.asOf
export const reviews:Review[]=[]
const pairs = new Map<string,Map<string,Review>>()
export const reviewPair = (a:string,b:string)=>pairs.get(a+'>'+b)
for(const item of report.items){
  const {src,token,symbol}=item
  for(const [dst,values] of Object.entries(item.targets)){
    const [code,index,...addresses] = values as (number|string)[]
    const row={src,dst,token,symbol,state:code as Review['state'],reason:report.texts[Number(index)],targets:addresses as string[]}
    reviews.push(row)
    const pair=reviewPair(src,dst)??new Map<string,Review>()
    pair.set(token,row)
    pairs.set(src+'>'+dst,pair)
  }
}
