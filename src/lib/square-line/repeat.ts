import 'server-only'
import { createAdminClient, createChibaAdminClient } from '@/lib/supabase/admin'
import { customerInfoSchema } from '@/lib/validators/order'
import { findApprovedKyc } from '@/lib/kyc/shared-approval'
import { publicPriceCatalog } from '@/lib/public-price-catalog'
import { quadra, chiba, branches, remap, type Item } from './estimate'
import { editLink, type Application } from './intake'

// LINE's Messaging API and LIFF can issue different IDs. Only a prior verified
// postal order can connect them. Never derive an identity from the draft or a display name.
const fields = `line_push_user_id,applicant_type,status,kyc_deferred,identity_verified_at,kyc_request_id,
  customer_name,customer_line_name,customer_email,customer_phone,customer_birth_date,
  customer_occupation,customer_prefecture,customer_address,customer_not_invoice_issuer,
  invoice_issuer_number,bank_name,bank_branch,bank_account_type,bank_account_number,bank_account_holder`

async function verifiedCustomer(push: string) {
  const db = createAdminClient()
  const peer = createChibaAdminClient()
  if (!peer) return null
  const sites = [{client: db, tenant: quadra}, {client: peer, tenant: chiba}]
  // Check both directions across both sites before reading the latest personal details.
  const links = await Promise.all(sites.map(({client, tenant}) =>
    client.from('orders').select('line_user_id').eq('tenant_id', tenant)
      .eq('line_push_user_id', push).not('line_user_id', 'is', null).limit(1).maybeSingle()))
  if (links.some(r => r.error)) return null
  const line = links.find(r => r.data)?.data?.line_user_id
  if (typeof line !== 'string' || !/^U[a-f0-9]{32}$/i.test(line)) return null
  const history = await Promise.all(sites.map(async ({client, tenant}) => {
    const base = () => client.from('orders').select('id').eq('tenant_id', tenant)
    const lookup = client.from('orders').select('id,created_at,line_push_user_id,office_id')
      .eq('tenant_id', tenant).eq('line_user_id', line)
    // Chiba has no channel column. Only opt-in LINE orders can supply reusable data.
    const postal = tenant === quadra ? lookup.eq('channel','online') : lookup.eq('office_id',branches.chiba.office)
    const [otherLine,otherPush,latest] = await Promise.all([
      base().eq('line_push_user_id',push).neq('line_user_id',line).limit(1),
      base().eq('line_user_id',line).neq('line_push_user_id',push).limit(1),
      postal.order('created_at',{ascending:false}).limit(1).maybeSingle(),
    ])
    if (otherLine.error || otherPush.error || otherLine.data?.length || otherPush.data?.length || latest.error)
      throw Error('Ambiguous LINE binding')
    return {client,tenant,row:latest.data}
  }))
  const [source,other] = history.filter(x => x.row).sort((a,b) => Date.parse(b.row!.created_at) - Date.parse(a.row!.created_at))
  if (!source?.row || source.row.line_push_user_id !== push ||
      (other?.row && Date.parse(other.row.created_at) === Date.parse(source.row.created_at))) return null
  const query = source.client.from('orders').select(fields)
    .eq('tenant_id',source.tenant).eq('id',source.row.id).eq('line_user_id',line).eq('line_push_user_id',push)
  const {data:order,error} = await (source.tenant === chiba
    ? query.like('notes','LINE申込・千葉への情報提供に同意%') : query.eq('channel','online')).maybeSingle()
  if (error) return null
  if (!order || order.line_push_user_id !== push || order.applicant_type !== 'individual' ||
      !['申込','発送済','検品完了','振込済','振込確認済','精算済'].includes(order.status) ||
      !order.kyc_request_id || !order.identity_verified_at || order.kyc_deferred ||
      order.customer_name?.trim().startsWith('【テスト】')) return null

  // The schema strips all order metadata. Do not copy proof IDs, payment or approval status.
  const parsed = customerInfoSchema.safeParse({
    ...order, customer_email: order.customer_email ?? '', customer_phone: order.customer_phone ?? '',
    invoice_issuer_number: order.invoice_issuer_number ?? '', customer_identity_method: undefined,
  })
  if (!parsed.success) return null
  const c = parsed.data
  if ([c.customer_name,c.customer_line_name,c.customer_occupation,c.customer_address,
    c.bank_name,c.bank_branch,c.bank_account_holder].some(value => !value.trim())) return null
  // Match normal intake: the 90-day request timer does not revoke an approval.
  // The shared lookup checks approval status, LINE identity, name and any reverification cutoff.
  const proof = await findApprovedKyc(db, quadra, line, c.customer_name)
  if (!proof) return null
  return { line, customer: c }
}

export async function repeatApplication(id: string, push: string, items: Item[], allowChiba: boolean): Promise<Application | null> {
  try {
    const match = await verifiedCustomer(push)
    if (!match) return null
    const catalog = await publicPriceCatalog(createAdminClient(), quadra)
    if (!catalog || !remap(items, catalog.products, false)) return null
    return {
      v: 1, ...match, push, chibaAllowed: allowChiba, submitted: new Date().toISOString(), editUrl: editLink(id),
    }
  } catch {
    // An unavailable lookup must never be interpreted as a successful application.
    return null
  }
}

// Resolve the Messaging API identity from LIFF, never from the public quote.
export async function priorPush(line:string) {
  const peer=createChibaAdminClient()
  if(!peer)throw Error('Cannot verify prior LINE binding')
  const sites=[{db:createAdminClient(),tenant:quadra},{db:peer,tenant:chiba}]
  const answers=await Promise.all(sites.map(({db,tenant})=>db.from('orders')
    .select('line_push_user_id').eq('tenant_id',tenant).eq('line_user_id',line)
    .not('line_push_user_id','is',null).order('created_at',{ascending:false}).limit(1).maybeSingle()))
  if(answers.some(r=>r.error))throw Error('Cannot resolve LINE binding')
  return answers.find(r=>r.data)?.data?.line_push_user_id || ''
}

export async function compatiblePair(line:string,push:string) {
  const peer=createChibaAdminClient()
  if(!peer)return false
  const sites=[{db:createAdminClient(),tenant:quadra},{db:peer,tenant:chiba}]
  const checks=await Promise.all(sites.flatMap(({db,tenant})=>{
    const base=()=>db.from('orders').select('id').eq('tenant_id',tenant)
    return [base().eq('line_user_id',line).neq('line_push_user_id',push).limit(1),
      base().eq('line_push_user_id',push).neq('line_user_id',line).limit(1)]
  }))
  return checks.every(r=>!r.error&&r.data?.length===0)
}
