import { listOpenIntakes } from '@/actions/pos-buyback'
import { IntakeScreen } from '@/components/pos/intake-screen'
import { getTenant } from '@/lib/tenant'
import { resolveReceiptHeader } from '@/lib/pos-buyback'

export const dynamic = 'force-dynamic'

/** 買取受付（docs/pos/design.md 4 章 #3） */
export default async function PosBuyIntakePage() {
  const [res, tenant] = await Promise.all([listOpenIntakes(), getTenant()])
  const storeName = tenant ? resolveReceiptHeader(tenant).store_name : '店舗'
  return <IntakeScreen numericFirst={tenant?.slug === 'yamaguchi-cardshop'} queue={res.queue} intakes={res.intakes ?? []} printerAddress={tenant?.printer_address ?? null} storeName={storeName} />
}
