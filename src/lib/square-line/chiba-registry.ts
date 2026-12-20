import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CorporateInfoInput } from '@/lib/validators/order'
import { MAX_REGISTRY_FILES_TOTAL, MAX_REGISTRY_FILE_BYTES, sameCorporate } from '@/lib/corporate'
import { quadra, chiba } from './estimate'

const bucket = 'kyc-documents'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Source = { registration: string; files: string[] }

// Pin this submission to its own registry pages. Never accept file names from a client.
export async function registrySnapshot(main: SupabaseClient, registration: string, line: string, corp: CorporateInfoInput): Promise<Source | null> {
  if (!uuid.test(registration) || (corp.registration_id && registration !== corp.registration_id)) return null
  const [owner, pages] = await Promise.all([
    main.from('corporate_registrations').select('corporate_name,corporate_number,prefecture,address')
      .eq('tenant_id',quadra).eq('id',registration).eq('line_user_id',line)
      .eq('status',corp.registration_id ? 'draft' : 'approved').maybeSingle(),
    main.from('corporate_registration_files').select('id,storage_path')
      .eq('tenant_id',quadra).eq('registration_id',registration).order('uploaded_at').order('id').limit(MAX_REGISTRY_FILES_TOTAL+1),
  ])
  const r=owner.data
  if (owner.error || !r || !sameCorporate(r,{corporate_name:corp.corporate_name,prefecture:corp.corporate_prefecture,address:corp.corporate_address}) ||
      (r.corporate_number && corp.corporate_number && r.corporate_number!==corp.corporate_number)) return null
  if (pages.error || !pages.data?.length || pages.data.length>MAX_REGISTRY_FILES_TOTAL) return null
  const prefix=quadra+'/corporate/'+registration+'/registry-'
  for (const page of pages.data) {
    if (!page.storage_path.startsWith(prefix) || !page.storage_path.endsWith('.jpg') ||
        !uuid.test(page.storage_path.slice(prefix.length,-4))) return null
  }
  return {registration,files:pages.data.map(f=>f.storage_path)}
}

// Called only after the staff claim. The ticket ID is the new destination registration ID.
// A retry can resume its own partial copy without overwriting a reviewed registration.
export async function copyRegistry(main:SupabaseClient, db:SupabaseClient, id:string, line:string, corp:CorporateInfoInput, source:Source) {
  const fresh=await registrySnapshot(main,source.registration,line,corp)
  if (!fresh || !uuid.test(id) || JSON.stringify(fresh.files)!==JSON.stringify(source.files)) return false
  const identity={corporate_name:corp.corporate_name,corporate_number:corp.corporate_number||null,
    prefecture:corp.corporate_prefecture,address:corp.corporate_address}
  const target=await db.from('corporate_registrations').select('line_user_id,status,corporate_name,corporate_number,prefecture,address')
    .eq('id',id).eq('tenant_id',chiba).maybeSingle()
  if (target.error) return false
  if (target.data) {
    if (target.data.status!=='draft' || target.data.line_user_id!==line || !sameCorporate(target.data,identity) ||
        target.data.corporate_number!==identity.corporate_number) return false
  } else {
    const insert=await db.from('corporate_registrations').insert({id,tenant_id:chiba,line_user_id:line,status:'draft',...identity})
    if (insert.error) return false
  }
  const pages=db.from('corporate_registration_files')
  const existing=await pages.select('storage_path').eq('tenant_id',chiba).eq('registration_id',id)
  if (existing.error || !existing.data) return false
  const paths=fresh.files.map(path=>chiba+'/corporate/'+id+'/'+path.split('/').at(-1))
  const seen=new Set(existing.data.map(p=>p.storage_path))
  if (existing.data.some(p=>!paths.includes(p.storage_path))) return false
  const storage=db.storage.from(bucket)
  for (const [index,path] of paths.entries()) {
    if (seen.has(path)) continue
    const image=await main.storage.from(bucket).download(fresh.files[index])
    if (image.error || !image.data?.size || image.data.size>MAX_REGISTRY_FILE_BYTES) return false
    const bytes=Buffer.from(await image.data.arrayBuffer())
    if (bytes[0]!==0xff || bytes[1]!==0xd8) return false
    const uploaded=await storage.upload(path,bytes,{contentType:'image/jpeg',upsert:false})
    if (uploaded.error) {
      const prior=await storage.download(path)
      if (prior.error || prior.data?.size!==bytes.length || !bytes.equals(Buffer.from(await prior.data.arrayBuffer()))) return false
    }
    const linked=await db.from('corporate_registration_files').insert({tenant_id:chiba,registration_id:id,storage_path:path})
    if (linked.error) return false
  }
  return true
}
