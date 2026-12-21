export const quadra = 'aaaaaaaa-0000-0000-0000-000000000001'
export const chiba = '8649ca8a-4393-4510-839f-3c08ead6ae21'
export const branches = {
  tokyo: { name:'東京', region:'東京都', office:'a6247c88-df33-45f5-9c61-e9ccec79b720' },
  yamaguchi: { name:'山口', region:'山口県', office:'2b191f95-c34c-4249-a84f-98548ccf8a1f' },
  chiba: { name:'千葉', region:'千葉県', office:'dbcba9eb-69d6-4376-8f20-585034ac5a6a' },
} as const
export type Branch = keyof typeof branches
// Sent by the confirmation button only when the corresponding notice is displayed.
export const intakeConsent = { individual:'intake-v1', corporate:'intake-corporate-v1' } as const
export type IntakeConsent = typeof intakeConsent[keyof typeof intakeConsent]
export const notice = '⚠️ 注意　必ずヤマト運輸で発送してください。日本郵便・佐川急便では届きません。'
export type Item = { id:string; name:string; price:number; qty:number; category:string; sub:string; set:string; model:string }
type Product = {id:string; name:string; price:number; max_quantity:number; category:{name:string}; subcategory:{name:string}|null; set_number:string|null; model_number:string|null}
export const amount = (items:Item[])=>items.reduce((sum,item)=>sum+item.price*item.qty,0)
export const yen = (n:number)=>n.toLocaleString('ja-JP')+'円'
export function selection(cart:unknown, products:Product[]) {
  if(!Array.isArray(cart)||!cart.length||cart.length>500)return null
  const available = new Map(products.map(p=>[p.id,p]))
  const items:Item[]=[]
  for(const row of cart){
    if(!Array.isArray(row)||row.length!==3)return null
    const [id,qty,price]=row
    const p=available.get(id)
    if(!p||p.price!==price||!Number.isSafeInteger(qty)||qty<1||qty>p.max_quantity)return null
    items.push({id,qty,price,name:p.name,category:p.category.name,sub:p.subcategory?.name||'',set:p.set_number||'',model:p.model_number||''})
    available.delete(id)
  }
  return Number.isSafeInteger(amount(items))&&amount(items)>0?items:null
}
export function remap(items:Item[], products:Product[], cross:boolean) {
  const mapped=[]
  for(const i of items){
    const matches=products.filter(p=>p.name===i.name && p.category.name===i.category && (p.subcategory?.name||'')===i.sub &&
      (cross || p.id===i.id))
    if(matches.length!==1)return null
    const p=matches[0]
    const missingSet=cross && !p.set_number && (i.sub==='シュリンク付きBOX' ||
      (i.sub==='スペシャルボックス' && ['ポケモンセンターヒロシマ','ポケモンセンターフクオカ','ポケモンセンタートウホク'].includes(i.name)))
    if((p.model_number||'')!==i.model||(!missingSet&&(p.set_number||'')!==i.set))return null
    mapped.push([p.id,i.qty,i.price])
  }
  return selection(mapped,products)
}
export const summary=(items:Item[])=>items.length+'種類　買取予定額 '+yen(amount(items))
export const codePattern=/^査定申込\n(?:申込|見積)番号 ([A-F0-9]{8}|[a-f0-9]{32})\n/
export const reference=(id:string)=>id.slice(0,8).toUpperCase()

export type EstimateDecision = Branch | 'close' | 'reject' | 'reject_silent'
export const rejectionText = (id:string) => [
  '【買取スクエア】査定のご依頼について',
  '申込番号 ' + reference(id),
  '',
  'ご依頼いただきありがとうございます。申し訳ございませんが、今回は買取をお受けできません。',
  'この受付分の商品は発送しないでください。',
  'ご不明な点は、このトークでお問い合わせください。',
].join('\n')
