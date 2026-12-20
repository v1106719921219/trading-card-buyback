import 'server-only'
import {amount,branches,chiba,notice,quadra,reference,yen,type Item,type Branch} from './estimate'
import {sessions,since} from './inbox'

// A prefilling hint only. Never carry a LINE identity, customer record, auth token or price override.
// Chiba runs in a different DB. Its current product IDs are packed to keep the LIFF URL short.
export function pack(items:Item[]){
  return Buffer.concat(items.map(item=>{
    const bytes=Buffer.alloc(22)
    Buffer.from(item.id.replaceAll('-',''),'hex').copy(bytes,0,0,16)
    bytes.writeUInt16BE(item.qty,16)
    bytes.writeUInt32BE(item.price,18)
    return bytes
  })).toString('base64url')
}
export function unpack(value:string){
  if(!/^[a-zA-Z0-9_-]{1,1900}$/.test(value))return null
  const b=Buffer.from(value,'base64url')
  if(!b.length||b.length%22||b.toString('base64url')!==value)return null
  const rows=[]
  for(let i=0;i<b.length;i+=22){
    const id=b.toString('hex',i,i+16).replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/,'$1-$2-$3-$4-$5')
    rows.push({id,qty:b.readUInt16BE(i+16),price:b.readUInt32BE(i+18)})
  }
  return rows
}
export function approvalText(id:string,place:Branch,items:Item[]){
  const other=place==='chiba'
  const liff=other?'2011335597-Wc6wbAtK':'2011335597-TeRNC7Jm'
  const query=new URLSearchParams({from:'line',office_id:branches[place].office,ks_prefill:other?pack(items):id})
  const url='https://liff.line.me/'+liff+'?'+query
  if(url.length>1950)return null
  return ['【買取スクエア】査定の受付を承認しました。','受付番号 '+reference(id),'買取予定額 '+yen(amount(items)),
    '発送先　'+branches[place].name,...(other?['買取・振込は千葉店が担当します。',notice]:[]),
    '下記のリンクから商品・数量・金額をご確認のうえ、お申し込みください。',url,
    '最終金額は検品後に確定します。申込完了画面で発送先をご確認ください。承認待ちの場合はまだ発送しないでください。'].join('\n')
}
export async function prefill(tenant:string,office:string|undefined,value:string){
  if(tenant===chiba&&office===branches.chiba.office)return unpack(value)
  const place=office===branches.tokyo.office?'tokyo':office===branches.yamaguchi.office?'yamaguchi':null
  if(tenant!==quadra||!place||!value.match(/^[0-9a-f-]{36}$/))return null
  const {data}=await sessions().select('parsed_items').eq('tenant_id',quadra).eq('id',value)
    .like('line_user_id','ks:%').in('state',['ks_sending_'+place,'ks_sent_'+place]).gt('updated_at',since(24)).maybeSingle()
  return (data?.parsed_items as Item[]|undefined)??null
}
