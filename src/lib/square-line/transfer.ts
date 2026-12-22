import 'server-only'
import { createHmac } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { peerFor, getKycReverificationCutoff } from '@/lib/kyc/shared-approval'
import { approvalAfterCutoff } from '@/lib/kyc/reverification'
import { encryptSecret, decryptSecret, readPayload, signPayload } from '@/lib/signed-payload'
import { customerInfoSchema } from '@/lib/validators/order'
import { branches, quadra } from './estimate'
import { transferConsent as version } from './transfer-config'

const transferTimeoutMs = 10000
const allowed = ['申込','発送済','検品完了','振込済','振込確認済','精算済']
const norm = (s:string|null) => (s ?? '').replace(/[\s　]/g, '')
const test = (s:string|null) => /^(?:【テスト】|テスト|test\b)/i.test(norm(s))
const fields = 'customer_name,customer_line_name,customer_email,customer_phone,customer_birth_date,customer_occupation,customer_prefecture,customer_address,customer_not_invoice_issuer,invoice_issuer_number,bank_name,bank_branch,bank_account_type,bank_account_number,bank_account_holder'

const digest = (kind:string, value:unknown) => {
  const key = process.env.ORDER_ACCESS_SECRET
  if (!key || key.length < 32) throw Error('Transfer unavailable')
  return createHmac('sha256', key).update(JSON.stringify([version,kind,value])).digest('hex')
}
function receiptKey(line:string) {
  if (!/^U[0-9a-f]{32}$/i.test(line)) throw Error('Invalid identity')
  return version + ':' + digest('subject',line)
}
type Order = {
  id:string; tenant_id:string; created_at:string; customer_name:string; status:string
  applicant_type:string; kyc_deferred:boolean; kyc_request_id:string|null; identity_verified_at:string|null
}
type Proof = { id:string; tenant_id:string; customer_name:string; created_at:string }
type Fallback = { state:'manual'|'register'|'verify' }
type Source = { state:'source'; order:Order; proof:Proof }

// The deferred flag is immutable history, not a decision. Only a subsequently
// verified order with its own approved original can qualify in that case.
export function chooseSource(orders: Order[], proofs: Proof[], cutoff:string|null): Source|Fallback {
  const history = orders.filter(o=>allowed.includes(o.status) && !test(o.customer_name))
    .sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))
  if (!history.length) return {state:'register'}
  const first=history[0]
  if (first.applicant_type!=='individual' || !norm(first.customer_name) ||
    (history[1] && Date.parse(first.created_at)===Date.parse(history[1].created_at))) return {state:'manual'}
  const live=proofs.filter(k=>approvalAfterCutoff(k.created_at,cutoff) && !test(k.customer_name))
  if (history.some(o=>norm(o.customer_name)!==norm(first.customer_name)) ||
    live.some(k=>norm(k.customer_name)!==norm(first.customer_name))) return {state:'manual'}
  if (!live.length) return {state:'verify'}
  if (!first.identity_verified_at || !first.kyc_request_id) return {state:'manual'}
  const direct=live.find(k=>k.id===first.kyc_request_id && k.tenant_id===first.tenant_id)
  if (first.kyc_deferred && !direct) return {state:'manual'}
  return {state:'source',order:first,proof:direct??live[0]}
}

async function candidate(line:string) {
  const db=createAdminClient()
  const peer=peerFor(quadra,transferTimeoutMs)
  if (!peer || peer.source!=='chiba') throw Error('Peer unavailable')
  const sites=[{client:db,tenant:quadra},peer]
  const [main,other]=await Promise.all(sites.map(async ({client,tenant})=>{
    const base=client.from('orders')
      .select('id,tenant_id,created_at,customer_name,status,applicant_type,kyc_deferred,kyc_request_id,identity_verified_at',{count:'exact'})
      .eq('tenant_id',tenant).eq('line_user_id',line).in('status',[...allowed,'キャンセル'])
    const [o,k]=await Promise.all([
      (tenant===quadra?base.eq('channel','online'):base.eq('office_id',branches.chiba.office))
        .order('created_at',{ascending:false}).limit(500),
      client.from('kyc_requests').select('id,tenant_id,customer_name,created_at',{count:'exact'})
        .eq('tenant_id',tenant).eq('line_user_id',line).eq('status','approved')
        .is('ocr_result->shared_approval',null).order('reviewed_at',{ascending:false}).limit(100)
    ])
    if (o.error || k.error || o.data?.length!==o.count || k.data?.length!==k.count) throw Error('Incomplete history')
    return {orders:o.data as Order[],proofs:k.data as Proof[]}
  }))
  const orders=[...main.orders,...other.orders]
  const proofs=[...main.proofs,...other.proofs]
  const originals=proofs.filter(p=>norm(p.customer_name) && !test(p.customer_name))
  const name=orders.find(r=>allowed.includes(r.status) && !test(r.customer_name))?.customer_name ?? originals[0]?.customer_name
  const cutoff=name ? await getKycReverificationCutoff(db,quadra,line,name,transferTimeoutMs) : null
  let selection=chooseSource(orders,proofs,cutoff)
  // A cancellation can only supply an editable draft, never a repeat application.
  // Do not fall back when regular history requires manual review or reverification.
  let identityOnly: {customer:{customer_name:string};fingerprint:string} | undefined
  if (selection.state==='register' && originals.length) {
    if (originals.some(p=>norm(p.customer_name)!==norm(name))) return {state:'manual'} as const
    const original=originals.find(p=>approvalAfterCutoff(p.created_at,cutoff))
    if (!original) return {state:'verify'} as const
    identityOnly={customer:{customer_name:original.customer_name},
      fingerprint:digest('kyc-only',[line,original.tenant_id,original.id,original.customer_name,cutoff])}
    const cancelled=orders.filter(o=>o.status==='キャンセル' && !test(o.customer_name))
      .sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))
    const last=cancelled[0]
    const direct=last && originals.find(p=>p.id===last.kyc_request_id && p.tenant_id===last.tenant_id &&
      approvalAfterCutoff(p.created_at,cutoff))
    if (!direct || last.applicant_type!=='individual' || !last.identity_verified_at ||
        cancelled.some(o=>norm(o.customer_name)!==norm(original.customer_name)) ||
        (cancelled[1] && Date.parse(last.created_at)===Date.parse(cancelled[1].created_at))) {
      return {state:'eligible' as const, partial:true, kycOnly:true, reviewRequired:false, ...identityOnly}
    }
    selection={state:'source',order:last,proof:direct}
  }
  if (selection.state!=='source') return selection
  const {order,proof}=selection
  const site=order.tenant_id===quadra?db:peer.client
  const base=site.from('orders').select(fields).eq('id',order.id).eq('tenant_id',order.tenant_id)
    .eq('line_user_id',line).eq('applicant_type','individual').eq('status',order.status)
    .eq('kyc_request_id',order.kyc_request_id!).eq('identity_verified_at',order.identity_verified_at!)
    .eq('kyc_deferred',order.kyc_deferred)
  const {data,error}=await (order.tenant_id===quadra?base.eq('channel','online'):base.eq('office_id',branches.chiba.office)).maybeSingle()
  if (error || !data || data.customer_name!==order.customer_name) throw Error('Order changed')
  const input={...data, customer_email:data.customer_email??'',customer_phone:data.customer_phone??'',invoice_issuer_number:data.invoice_issuer_number??''}
  const parsed=customerInfoSchema.safeParse(input)
  // Keep usable data for a form with missing fields. Never autopopulate an invalid bank account.
  const customer={...input}
  const missing=new Set<string>()
  if (!parsed.success) for (const issue of parsed.error.issues) missing.add(String(issue.path[0]))
  for (const key of ['customer_line_name','customer_address','customer_occupation','bank_name','bank_branch','bank_account_holder'] as const)
    if (!customer[key]?.trim()) missing.add(key)
  if (missing.has('customer_name') || missing.has('undefined')) return {state:'manual'} as const
  for (const key of Object.keys(customer)) {
    if (missing.has(key) || (key.startsWith('bank_') && [...missing].some(k=>k.startsWith('bank_'))))
      Object.assign(customer,{[key]:null})
  }
  const reviewRequired=order.status==='キャンセル'
  return {state:'eligible' as const, partial:missing.size>0, kycOnly:false, reviewRequired, identityOnly, customer,
    fingerprint:digest(reviewRequired?'cancelled-draft':'source',[line,order.tenant_id,order.id,proof.tenant_id,proof.id,cutoff,fields.split(',').map(k=>Reflect.get(input,k))])}
}

async function receipt(line:string) {
  const key=receiptKey(line)
  const {data,error}=await createAdminClient().from('app_settings').select('value')
    .eq('tenant_id',quadra).eq('key',key).maybeSingle()
  if (error) throw Error('Receipt unavailable')
  const saved=data ? JSON.parse(decryptSecret(data.value,key)) : null
  if (data && (saved?.consent!==version || !saved?.fingerprint)) throw Error('Invalid receipt')
  return {key,raw:data?.value as string|undefined,saved}
}

// Called after authenticating the new channel and confirming cross-office consent.
// Only the outcome and a short-lived opaque confirmation leave the server.
export async function transfer(line:string, confirmation?:string) {
  const {key,raw,saved}=await receipt(line)
  const source=await candidate(line)
  if (source.state!=='eligible') return {state:source.state}
  const {fingerprint,partial,kycOnly,reviewRequired}=source
  if (saved?.fingerprint===fingerprint) return {state:'done' as const,partial,kycOnly,reviewRequired}
  const challenge=digest('confirm',[key,fingerprint,raw??null])
  if (!confirmation) return {state:'confirm' as const,partial,kycOnly,reviewRequired,confirmation:signPayload(version,{challenge},300)}
  if (readPayload<{challenge:string}>(confirmation,version)?.challenge!==challenge) return {state:'stale' as const}
  const record={consent:version,at:new Date().toISOString(),fingerprint}
  const value=encryptSecret(JSON.stringify(record),key)
  const table=createAdminClient().from('app_settings')
  const result=await (raw ? table.update({value}).eq('tenant_id',quadra).eq('key',key).eq('value',raw)
    : table.insert({tenant_id:quadra,key,value,description:'新LINE引き継ぎの同意・照合記録'})).select('key').maybeSingle()
  if (result.error || !result.data) {
    if ((await receipt(line)).saved?.fingerprint!==fingerprint) throw Error('Transfer not saved')
  }
  return {state:'done' as const,partial,kycOnly,reviewRequired}
}

// Only for the regular application channel, after its own LINE authentication.
// A changed source, new reverification request or outage must not revive a stale profile.
export async function transferredCustomer(line:string) {
  const {saved}=await receipt(line)
  if (!saved) return undefined
  const result=await candidate(line)
  if (result.state!=='eligible') return null
  // Existing identity-only consent must never silently expand to address or bank data.
  if ('identityOnly' in result && result.identityOnly && result.identityOnly.fingerprint===saved.fingerprint)
    return result.identityOnly.customer
  if (result.fingerprint!==saved.fingerprint) return null
  return result.reviewRequired ? {...result.customer, reviewRequired:true} : result.customer
}
