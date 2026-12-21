import { isIndividual30thPikachu } from '@/lib/30th-pikachu'
import { requireTenantId } from '@/lib/tenant'
import { createOrderQuote } from '@/lib/order-quote'
import { getCurrentUser } from '@/actions/auth'
import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/admin'
import { RevisionPage } from '@/components/public/line-revision'
import type { Item } from '@/lib/square-line/estimate'
import { ApplyForm } from './apply-form'
import { LineConfirmGate } from './line-confirm-gate'
import { verifyLineUserToken } from '@/lib/line'
import { readPayload } from '@/lib/signed-payload'
import { isValidWalkInToken } from '@/lib/walk-in'
import { lookupCustomerByLineUserId } from '@/lib/customer-prefill'
import type { Category, Product, Office, Subcategory } from '@/types/database'

export const dynamic = 'force-dynamic'

export default async function ApplyPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const tenantId = await requireTenantId()
  const params = await searchParams
  // LIFFの単一アプリで他ページも開けるよう、?view= で転送（エンドポイント=/apply想定）
  if (typeof params.ks_edit === 'string') return <RevisionPage token={params.ks_edit} />
  if (params.view === 'orders') redirect('/my-orders')
  if (params.view === 'track') {
    const target = typeof params.shipment === 'string' ? params.shipment : ''
    redirect(target ? '/track?shipment=' + encodeURIComponent(target) : '/track')
  }
  const priceDateParam = typeof params.price_date === 'string' ? params.price_date : undefined
  const priceAtParam = typeof params.price_at === 'string' ? params.price_at : undefined
  const requester = params.show_all === 'true' ? await getCurrentUser() : null
  const showAll = params.show_all === 'true' && requester?.tenant_id === tenantId && ['admin', 'manager'].includes(requester.role)
  const fromLine = params.from === 'line'
  const lineItemsParam = typeof params.line_items === 'string' ? params.line_items : undefined
  const luParam = typeof params.lu === 'string' ? params.lu : undefined
  const officeIdParam = typeof params.office_id === 'string' ? params.office_id : undefined
  // 持ち込み買取用リンク（?walkin=）。スタッフが発行した署名付きトークンが有効なときだけ、商品なしで申込できる
  const walkInParam = typeof params.walkin === 'string' ? params.walkin : undefined
  const walkInToken = walkInParam && isValidWalkInToken(walkInParam, tenantId) ? walkInParam : null
  const walkInExpired = !!walkInParam && !walkInToken

  // LINE userIdトークン検証 → 過去注文から顧客情報を自動プレフィル
  let lineUserToken: string | null = null
  let prefillCustomer = null
  if (luParam) {
    const lineUserId = verifyLineUserToken(luParam, tenantId)
    if (lineUserId) {
      lineUserToken = luParam
      prefillCustomer = await lookupCustomerByLineUserId(lineUserId)
    }
  }

  // price_date バリデーション: YYYY-MM-DD 形式かつ未来日でないこと
  let priceDate: string | null = null
  if (priceDateParam && /^\d{4}-\d{2}-\d{2}$/.test(priceDateParam)) {
    const d = new Date(priceDateParam + 'T00:00:00+09:00')
    const now = new Date()
    if (!isNaN(d.getTime()) && d <= now && priceDateParam === new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })) {
      priceDate = priceDateParam
    }
  }

  // price_at バリデーション: リンク発行時刻（ISO形式）かつ未来でないこと
  // 指定時刻時点の価格にロックする（price_date より優先）
  // 有効期限: 発行から1時間。超過した場合はロックせず最新価格を表示
  const PRICE_LOCK_TTL_MS = 60 * 60 * 1000
  let priceAt: string | null = null
  let priceLockExpired = false
  if (priceAtParam) {
    // URLエンコードされていない「+09:00」はスペースに化けるため復元
    let normalized = priceAtParam.replace(/ (\d{2}:\d{2})$/, '+$1')
    // タイムゾーン指定がない場合はJSTとして解釈（手動リンク作成用）
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(normalized)) {
      normalized += '+09:00'
    }
    const d = new Date(normalized)
    if (!isNaN(d.getTime()) && d <= new Date()) {
      if (Date.now() - d.getTime() > PRICE_LOCK_TTL_MS) {
        priceLockExpired = true
      } else {
        priceAt = d.toISOString()
        // 注文に記録される価格基準日（orders.price_date）はJSTの日付で保持
        priceDate = d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
      }
    }
  }

  // 管理者が発行した署名付きの過去価格リンク（?pl=）。
  // 「昨日の価格で申し込むのを忘れた」お客様向け。署名があるので日時の改ざんはできない。
  // 有効期限はトークン自体に埋め込まれている（readPayload が期限切れを弾く）。
  const plParam = typeof params.pl === 'string' ? params.pl : undefined
  let priceLockedAt: string | null = null
  if (plParam) {
    const payload = readPayload<{ at: string; tenant_id: string }>(plParam, 'price-lock')
    const at = payload && payload.tenant_id === tenantId ? new Date(payload.at) : null
    if (at && !isNaN(at.getTime()) && at <= new Date()) {
      priceLockedAt = at.toISOString()
      priceAt = null
      priceLockExpired = false
      priceDate = at.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
    } else {
      // 期限切れ・改ざん・他テナント宛。最新価格で表示する
      priceLockExpired = true
    }
  }

  const supabase = createAdminClient()

  const [catResult, prodResult, subResult, officeResult] = await Promise.all([
    showAll
      ? supabase.from('categories').select('*').eq('tenant_id', tenantId).order('sort_order')
      : supabase.from('categories').select('*').eq('tenant_id', tenantId).eq('is_active', true).order('sort_order'),
    showAll
      ? supabase.from('products').select('*, category:categories(*), subcategory:subcategories(*)').eq('tenant_id', tenantId).gt('price', 0).order('sort_order').order('name')
      : priceLockedAt
      // 過去価格リンクは「その日オンだった商品」を出すので、いまの表示状態では絞らずに
      // 取得し、このあと表示履歴から当時オンだったものだけに絞り込む
      ? supabase.from('products').select('*, category:categories(*), subcategory:subcategories(*)').eq('tenant_id', tenantId).eq('is_active', true).gt('price', 0).order('sort_order').order('name')
      : supabase.from('products').select('*, category:categories(*), subcategory:subcategories(*)').eq('tenant_id', tenantId).eq('is_active', true).eq('show_in_price_list', true).gt('price', 0).order('sort_order').order('name'),
    showAll
      ? supabase.from('subcategories').select('*').eq('tenant_id', tenantId).order('sort_order')
      : supabase.from('subcategories').select('*').eq('tenant_id', tenantId).eq('is_active', true).order('sort_order'),
    supabase.from('offices').select('*').eq('tenant_id', tenantId).eq('is_active', true).order('sort_order'),
  ])

  const categories = (catResult.data ?? []) as Category[]
  let products = ([...(prodResult.data ?? [])] as (Product & { category: Category; subcategory: Subcategory | null })[]).sort((a, b) => {
    const catA = a.category?.sort_order ?? 0
    const catB = b.category?.sort_order ?? 0
    if (catA !== catB) return catA - catB
    const subA = a.subcategory?.sort_order ?? 0
    const subB = b.subcategory?.sort_order ?? 0
    if (subA !== subB) return subA - subB
    return (a.sort_order ?? 0) - (b.sort_order ?? 0)
  }) as (Product & { category: Category; subcategory: Subcategory | null })[]

  // 価格ロックの基準時刻を決定
  // - price_at 指定時: その時刻（リンク発行時刻）
  // - price_date 指定時: 指定日の終わり時点（翌日0時JST）
  let priceCutoff: string | null = null
  if (priceLockedAt) {
    priceCutoff = priceLockedAt
  } else if (priceAt) {
    priceCutoff = priceAt
  } else if (priceDate) {
    // タイムゾーンに依存しない翌日計算（UTC固定で日付演算のみ行う）
    const nextDay = new Date(priceDate + 'T00:00:00Z')
    nextDay.setUTCDate(nextDay.getUTCDate() + 1)
    priceCutoff = nextDay.toISOString().split('T')[0] + 'T00:00:00+09:00'
  }

  // 基準時刻以降に変更された価格履歴から old_price を取得して上書き
  if (priceCutoff) {
    // Supabaseの1000行制限を回避するためページネーションで全件取得
    const historyData: { product_id: string | null; old_price: number; changed_at: string }[] = []
    const pageSize = 1000
    for (let page = 0; ; page++) {
      const { data: chunk } = await supabase
        .from('product_price_history')
        .select('product_id, old_price, changed_at')
        .eq('tenant_id', tenantId)
        .gte('changed_at', priceCutoff)
        .order('changed_at', { ascending: true })
        .order('id', { ascending: true })
        .range(page * pageSize, (page + 1) * pageSize - 1)
      if (!chunk || chunk.length === 0) break
      historyData.push(...chunk)
      if (chunk.length < pageSize) break
    }

    if (historyData.length > 0) {
      // 各商品について、指定日以降の最初の変更の old_price を使う
      const priceMap = new Map<string, number>()
      for (const h of historyData) {
        if (h.product_id && !priceMap.has(h.product_id)) {
          priceMap.set(h.product_id, h.old_price)
        }
      }

      products = products.map((p) => {
        const oldPrice = priceMap.get(p.id)
        if (oldPrice !== undefined) {
          return { ...p, price: oldPrice }
        }
        return p
      })
    }
  }

  // 過去価格リンクは「その日オンだった商品」を出す。
  // 価格表は毎晩まとめてオフにしているため、いまの表示状態で絞るとリンクを開いても
  // 商品が1件も出てこない。表示履歴から基準時刻の状態に戻して絞り込む。
  if (priceLockedAt) {
    const visibilityHistory: { product_id: string | null; old_visible: boolean }[] = []
    const pageSize = 1000
    for (let page = 0; ; page++) {
      const { data: chunk } = await supabase
        .from('product_visibility_history')
        .select('product_id, old_visible, changed_at')
        .eq('tenant_id', tenantId)
        .gte('changed_at', priceLockedAt)
        .order('changed_at', { ascending: true })
        .order('id', { ascending: true })
        .range(page * pageSize, (page + 1) * pageSize - 1)
      if (!chunk || chunk.length === 0) break
      visibilityHistory.push(...chunk)
      if (chunk.length < pageSize) break
    }
    // 基準時刻以降の最初の変更の old_visible が、その時点の表示状態
    const visibleAt = new Map<string, boolean>()
    for (const h of visibilityHistory) {
      if (h.product_id && !visibleAt.has(h.product_id)) {
        visibleAt.set(h.product_id, h.old_visible)
      }
    }
    products = products.filter((p) => visibleAt.get(p.id) ?? p.show_in_price_list)
  }

  products = products.filter((p) => !isIndividual30thPikachu(p))

  const subcategories = (subResult.data ?? []) as Subcategory[]
  const offices = (officeResult.data ?? []) as Office[]

  // LINE Botが発行したline_itemsパラメータをカート初期値に変換
  // 単価は価格ロック反映後の商品マスタ価格を使用する
  let initialCart: { product_id: string; product_name: string; unit_price: number; quantity: number; category_name: string }[] = []
  if (lineItemsParam) {
    try {
      const decoded = JSON.parse(Buffer.from(lineItemsParam, 'base64url').toString('utf8'))
      if (Array.isArray(decoded)) {
        for (const item of decoded) {
          const product = products.find((p) => p.id === item?.product_id)
          const quantity = Number(item?.quantity)
          if (product && Number.isInteger(quantity) && quantity >= 1 && quantity <= 9999) {
            initialCart.push({
              product_id: product.id,
              product_name: product.name,
              unit_price: product.price,
              quantity,
              category_name: product.category?.name || '',
            })
          }
        }
      }
    } catch {
      initialCart = []
    }
  }

  let intake: {start:boolean;token:string; code:string; before:Item[]; catalog:Item[]} | undefined
  if (params.ks_start !== undefined) {
    const { intakeId } = await import('@/lib/square-line/intake')
    const { available, sessions, since } = await import('@/lib/square-line/inbox')
    const { reference } = await import('@/lib/square-line/estimate')
    const token = typeof params.ks_start === 'string' ? params.ks_start : ''
    const id = intakeId(token)
    if (!id || !fromLine || showAll || priceDate || priceAt || priceLockedAt || luParam || officeIdParam || walkInParam ||
        params.ks_prefill !== undefined || lineItemsParam || !await available()) {
      return <main className="mx-auto max-w-lg p-6">リンクが無効または期限切れです。公式LINEの最新のご案内をご確認ください。</main>
    }
    const { data: row } = await sessions().select('parsed_items,state').eq('tenant_id',tenantId)
      .eq('id',id).like('line_user_id','ks:%').gt('updated_at',since(1)).maybeSingle()
    if (!row || !['ks_collect','ks_begin','ks_review','ks_ready'].includes(row.state)) return <main className="mx-auto max-w-lg p-6">申込番号 {reference(id)} は手続き済み、または期限切れです。再度申し込まず、公式LINEの案内をご確認ください。</main>
    const {catalogFor}=await import('@/lib/square-line/change')
    const catalog=await catalogFor()
    for (const item of row.parsed_items) {
      initialCart.push({product_id:item.id,product_name:item.name,unit_price:item.price,quantity:item.qty,category_name:item.sub||item.category})
    }
    intake={start:row.state!=='ks_collect',token,code:reference(id),before:row.parsed_items,catalog}
  }

  // This is only a cart shortcut. Identity, eKYC, pricing and order creation use the existing flow.
  if (params.ks_prefill !== undefined) {
    const { prefill } = await import('@/lib/square-line/handoff')
    const listed = typeof params.ks_prefill === 'string' && !showAll && !priceAt && !priceDate && !walkInParam && !luParam && !lineItemsParam &&
      offices.some(o=>o.id===officeIdParam) ? await prefill(tenantId,officeIdParam,params.ks_prefill) : null
    const unique = new Set<string>()
    for (const i of listed ?? []) {
      const product = products.find(p=>p.id===i.id)
      if (!product || product.price!==i.price || unique.has(i.id) || !Number.isInteger(i.qty) || i.qty<1 ||
        i.qty>(product.subcategory?.name==='PSA10'?1:9999) || product.auto_closed_at) break
      unique.add(i.id)
      initialCart.push({product_id:i.id,product_name:product.name,unit_price:product.price,quantity:i.qty,category_name:product.category?.name??''})
    }
    if (!listed?.length || unique.size!==listed.length) return <main className="mx-auto max-w-lg p-6">
      <h1 className="text-lg font-bold">お申し込み内容をご確認ください</h1>
      <p className="mt-3">リンクの有効期限、買取価格または受付状況が変わりました。発送せず、公式LINEでスタッフにお問い合わせください。</p>
    </main>
  }

  // 美品査定受付の設定を取得
  const { data: arQualitySetting } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', 'ar_quality_enabled')
    .eq('tenant_id', tenantId)
    .single()
  const arQualityEnabled = arQualitySetting?.value === 'true'

  const form = (
    <ApplyForm
      intake={intake}
      quoteToken={intake ? '' : createOrderQuote(tenantId, products, priceDate, priceLockedAt)}
      initialCategories={categories}
      initialProducts={products}
      initialSubcategories={subcategories}
      initialOffices={intake ? [] : offices}
      priceDate={priceDate}
      priceAt={priceAt}
      priceLockedAt={priceLockedAt}
      priceLockExpired={priceLockExpired}
      showAll={showAll}
      arQualityEnabled={arQualityEnabled}
      fromLine={fromLine}
      initialCart={initialCart}
      prefillCustomer={prefillCustomer}
      lineUserToken={lineUserToken}
      defaultOfficeId={officeIdParam}
      walkInToken={walkInToken}
      walkInExpired={walkInExpired}
    />
  )

  if (fromLine) {
    return form
  }

  return <LineConfirmGate>{form}</LineConfirmGate>
}
