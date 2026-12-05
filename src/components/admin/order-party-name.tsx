import { Badge } from '@/components/ui/badge'
import { isCorporateOrder } from '@/lib/corporate-display'
import type { Order } from '@/types/database'

// 一覧でのお客様名。法人申込は「法人」の印＋法人名＋申込者名、個人は今までどおり名前だけ
export function OrderPartyName({ order }: { order: Pick<Order, 'customer_name' | 'applicant_type' | 'corporate_name'> }) {
  if (!isCorporateOrder(order)) return <>{order.customer_name}</>
  return (
    <span>
      <Badge className="mr-1 bg-primary px-1.5 py-0 text-[10px] text-primary-foreground">法人</Badge>
      {order.corporate_name}
      <span className="ml-1 text-xs font-normal text-muted-foreground">（{order.customer_name}）</span>
    </span>
  )
}
