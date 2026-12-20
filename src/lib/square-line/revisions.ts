import {amount, yen, type Item} from './estimate'

// Keep the oldest price lots first. The server reconstructs all prices from its own snapshots.
export function quantities(items:Item[]) {
  const result=new Map<string,number>()
  for(const i of items) result.set(i.id,(result.get(i.id)??0)+i.qty)
  return result
}
export function revise(before:Item[], catalog:Item[], cart:unknown, approved:boolean) {
  if(!Array.isArray(cart)||!cart.length||cart.length>500)return null
  const live=new Map(catalog.map(i=>[i.id,i]))
  const seen=new Set<string>()
  const result:Item[]=[]
  for(const row of cart) {
    if(!Array.isArray(row)||row.length!==2)return null
    const [id,qty]=row
    const p=live.get(id)
    const old=before.filter(i=>i.id===id)
    const first=old[0]??p
    if(!first||seen.has(id)||!Number.isSafeInteger(qty)||qty<1||qty>9999||
      ((first.sub==='PSA10'||p?.sub==='PSA10')&&qty>1))return null
    seen.add(id)
    let remaining=qty
    if(approved)for(const i of old) {
      if(!remaining)break
      const keep=Math.min(i.qty,remaining)
      result.push({...i,qty:keep})
      remaining-=keep
    }
    if(remaining){
      if(!p||p.price<=0||p.name!==first.name||p.sub!==first.sub||p.model!==first.model||p.set!==first.set)return null
      const lot=result.find(i=>i.id===id&&i.price===p.price)
      if(lot)lot.qty+=remaining
      else result.push({...p,qty:remaining})
    }
  }
  return result.length<=500 && Number.isSafeInteger(amount(result)) && amount(result)>0 ? result:null
}
export const signature=(items:Item[])=>JSON.stringify(items.map(i=>[i.id,i.price,i.qty]).sort())
export function differences(before:Item[],after:Item[]) {
  const a=quantities(before), b=quantities(after)
  const names=new Map([...before,...after].map(i=>[i.id,[i.sub,i.name,i.set,i.model].filter(Boolean).join(' ')]))
  const changes:string[]=[]
  for (const [id,title] of names) {
    const prev=before.filter(i=>i.id===id),next=after.filter(i=>i.id===id)
    if(signature(prev)===signature(next)) continue
    const from=a.get(id)||0,to=b.get(id)||0
    changes.push((!from?'追加':!to?'削除':from===to?'単価変更':'数量変更')+'　'+title+'　'+from+'点 → '+to+'点（'+yen(amount(prev))+' → '+yen(amount(next))+'）')
  }
  return changes
}
