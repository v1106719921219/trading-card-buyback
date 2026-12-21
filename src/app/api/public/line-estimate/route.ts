import {intakeLink} from '@/lib/square-line/intake'
import {requestText} from '@/lib/square-line/receipt'
import {randomUUID} from 'node:crypto'
import {createAdminClient} from '@/lib/supabase/admin'
import {limitPublicRequest} from '@/lib/shared-rate-limit'
import {publicPriceCatalog} from '@/lib/public-price-catalog'
import {quadra,selection,reference} from '@/lib/square-line/estimate'
import {available,sessions,since} from '@/lib/square-line/inbox'

export async function GET(){
  if(!await available())return new Response(null,{status:404})
  const catalog=await publicPriceCatalog(createAdminClient(),quadra)
  return catalog?Response.json(catalog,{headers:{'Cache-Control':'no-store'}}):new Response(null,{status:503})
}
export async function POST(req:Request){
  if(req.headers.get('origin')!=='https://'+req.headers.get('host')||!req.headers.get('content-type')?.startsWith('application/json')||
    Number(req.headers.get('content-length'))>50000||!await available())return new Response(null,{status:403})
  if(!await limitPublicRequest('line-estimate',20,60))return new Response(null,{status:429})
  const cart=await req.json().catch(()=>null)
  const catalog=await publicPriceCatalog(createAdminClient(),quadra)
  const items=catalog&&selection(cart,catalog.products)
  if(!items)return new Response(null,{status:409})
  // Store only the requested products. No customer identifiers before the customer sends the message.
  // Use the same short reference as staff and LINE. The tenant/key uniqueness constraint
  // arbitrates collisions, including concurrent requests. Never overwrite a previous draft.
  // Old clients and customers opting to review their details keep the form flow.
  const mode = req.headers.get('x-square-intake')
  const repeat = mode === 'repeat' ? 'ks_repeat' : mode === 'repeat-chiba' ? 'ks_repeat_chiba' : undefined
  const start=mode==='begin'||mode==='begin-review'
  let key=''
  for(let attempt=0;attempt<4;attempt++){
    const id=randomUUID()
    const code=reference(id)
    const {error}=await sessions().insert({id,tenant_id:quadra,line_user_id:'ks:'+code,state:start?(mode==='begin-review'?'ks_review':'ks_begin'):repeat ?? 'ks_new',parsed_items:items})
    if(!error){key=start?intakeLink(id):code;break}
    if(error.code!=='23505')break
  }
  if(!key)return new Response(null,{status:503})
  await Promise.all([
    sessions().delete().eq('tenant_id',quadra).in('state',['ks_begin','ks_review','ks_ready','ks_draft','ks_new','ks_repeat','ks_repeat_chiba']).like('line_user_id','ks:%').lt('created_at',since(1)),
    sessions().delete().eq('tenant_id',quadra).like('line_user_id','ks:%')
      .in('state',['ks_receipt','ks_pending','ks_collect','ks_rejected','ks_rejected_notified','ks_closed','ks_sent_tokyo','ks_sent_yamaguchi','ks_sent_chiba'])
      .lt('updated_at',since(48)),
  ])
  return Response.json(start?{url:key}:{text:requestText(key,items,false,repeat)},{headers:{'Cache-Control':'no-store'}})
}
