import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requirePosUser } from '@/lib/pos-auth'
import { arDisplay, arManifest } from '@/lib/pos-ar-server'
import { ArIntake, ArImport } from '@/components/pos/ar-intake'

export const dynamic = 'force-dynamic'

export default async function ArPage() {
  const { tenant, user } = await requirePosUser()
  if (!user || tenant?.slug !== 'yamaguchi-cardshop' || user.tenant_id !== tenant.id) notFound()
  let items
  try {
    const cards = await arManifest(tenant.id)
    items = cards ? await arDisplay(tenant.id, cards) : null
  } catch {
    return <p role="alert">仕入れ明細または在庫を読み込めません。再読み込みしてください。</p>
  }
  return (
    <main className="mx-auto w-full max-w-5xl space-y-4 p-3 sm:p-5">
      <div className="flex items-center gap-4">
        <Link href="/pos/stock" className="rounded-lg border px-4 py-2">← 在庫</Link>
        <h1 className="text-xl font-bold">AR状態入力</h1>
        <span className="text-sm text-muted-foreground">山口店・メルカリ仕入れ</span>
      </div>
      {items ? <ArIntake cards={items} /> : <ArImport />}
    </main>
  )
}
