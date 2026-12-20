import {randomUUID} from 'node:crypto'
import {createAdminClient} from '@/lib/supabase/admin'
import {limitPublicRequest} from '@/lib/shared-rate-limit'
import {publicPriceCatalog} from '@/lib/public-price-catalog'
import {quadra,selection,summary} from '@/lib/square-line/estimate'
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
  const key=randomUUID().replaceAll('-','')
  const {error}=await sessions().insert({tenant_id:quadra,line_user_id:'ks:'+key,state:'ks_draft',parsed_items:items})
  if(error)return new Response(null,{status:503})
  await Promise.all([
    sessions().delete().eq('tenant_id',quadra).eq('state','ks_draft').like('line_user_id','ks:%').lt('created_at',since(1)),
    sessions().delete().eq('tenant_id',quadra).like('line_user_id','ks:%').lt('updated_at',since(48)),
  ])
  return Response.json({text:'査定申込\n見積番号 '+key+'\n'+summary(items)},{headers:{'Cache-Control':'no-store'}})
}
