'use client'

import { useState, useTransition } from 'react'
import { WaitingTicketPanel } from './waiting-tickets'
import { DisplaySetup } from './display-bridge'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp, Plus, Save, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { createAdminLinkCode, issueKioskLink, revokeKiosk, saveConditionRanks, saveLineChannel, savePriceBands, saveStoreInfo, unlinkAdminLine } from '@/actions/pos-settings'
import { saveStorePricing } from '@/actions/pos-prices'
import { saleRoundingLabel, enteredSale, ROUND_UNITS, pricingToInput, storeBuyPrice, storeSalePrice, validateStorePricing, type StorePricing } from '@/lib/pos-prices'
import { formatYen, type ReceiptHeader } from '@/lib/pos-buyback'
import {
  CUSTOMER_PRICE_DISPLAYS,
  SLEEVE_COLOR_PRESETS,
  rateToPercent,
  safeValidateConditionRanks,
  safeValidatePriceBands,
  validateLineChannel,
  validateStoreInfo,
  type ConditionRankInput,
  type PriceBandInput,
} from '@/lib/pos-settings'
import type { ConditionRank, PriceBand } from '@/types/database'

/**
 * 設定（docs/pos/design.md 4 章 #14）。
 * 4 つの節をそれぞれ別に保存する。admin 以外は読み取り専用（入力欄は無効）。
 */
export function SettingsScreen({
  canEdit,
  header,
  fallback,
  tenantFields,
  ranks,
  bands,
  pricing,
  priceSourceName,
  lineChannel,
  checkinUrl,
  adminLineLinked,
  kioskConfigured,
}: {
  canEdit: boolean
  header: ReceiptHeader
  fallback: { store_name: string; license_number: string }
  tenantFields: {
    invoice_registration_number: string
    high_value_approval_threshold: number | null
    customer_price_display: 'ipad' | 'qr' | 'none'
    printer_address: string
  }
  ranks: ConditionRank[]
  bands: PriceBand[]
  pricing: StorePricing
  priceSourceName: string | null
  lineChannel: { line_channel_id: string; line_channel_secret: string; line_liff_id: string; line_login_channel_id: string }
  checkinUrl: string
  adminLineLinked: boolean
  kioskConfigured: boolean
}) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-bold">設定</h1>
        {!canEdit ? <span className="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">店舗共通の設定は管理者のみ変更できます</span> : null}
      </div>
      <WaitingTicketPanel
        key={tenantFields.printer_address}
        address={tenantFields.printer_address}
        storeName={header.store_name || fallback.store_name}
      />
      <DisplaySetup />
      <StoreInfoSection canEdit={canEdit} header={header} fallback={fallback} tenantFields={tenantFields} />
      <LineChannelSection canEdit={canEdit} initial={lineChannel} checkinUrl={checkinUrl} />
      <AdminLineApprovalSection canEdit={canEdit} linked={adminLineLinked} channelConfigured={!!lineChannel.line_channel_id} />
      <KioskSection canEdit={canEdit} configured={kioskConfigured} />
      <PricingSection canEdit={canEdit} initial={pricing} sourceName={priceSourceName} />
      <RanksSection canEdit={canEdit} initial={ranks} />
      <BandsSection pricing={pricing} canEdit={canEdit} initial={bands} />
      <p className="text-xs text-muted-foreground">
        申込書の文面の編集は、機材が決まってから足します。
      </p>
    </div>
  )
}

// ---------------------------------------------------------------------------
// LINE チェックイン（店舗専用の公式LINE）
// ---------------------------------------------------------------------------

function LineChannelSection({
  canEdit,
  initial,
  checkinUrl,
}: {
  canEdit: boolean
  initial: { line_channel_id: string; line_channel_secret: string; line_liff_id: string; line_login_channel_id: string }
  checkinUrl: string
}) {
  const [pending, startTransition] = useTransition()
  const [form, setForm] = useState(initial)
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const configured = !!initial.line_channel_id && !!initial.line_liff_id

  function save() {
    const check = validateLineChannel(form)
    if (!check.ok) return toast.error(check.error)
    startTransition(async () => {
      const res = await saveLineChannel(form)
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success('LINEチェックインの設定を保存しました')
    })
  }

  return (
    <section className="rounded-2xl border bg-card p-4">
      <div className="flex items-center gap-2">
        <h2 className="font-bold">LINE チェックイン</h2>
        {configured ? (
          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">設定済み</span>
        ) : (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">未設定</span>
        )}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        店舗専用の公式LINE（LINE Developers コンソールで作成した Messaging API チャンネル）の接続先と、
        LIFF 用に別途作成した LINE Login チャンネルの情報（2026-12-03〜、Messaging API チャンネルには LIFF を追加できなくなったため）。
        店頭の QR コードから開く受付ページは <code className="rounded bg-muted px-1 py-0.5">{checkinUrl}</code> で、
        LIFF アプリのエンドポイント URL にこの URL を設定してください。
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Messaging API チャンネル ID">
          <Input value={form.line_channel_id} onChange={set('line_channel_id')} placeholder="1234567890" disabled={!canEdit} className="h-11" />
        </Field>
        <Field label="チャンネルシークレット">
          <Input value={form.line_channel_secret} onChange={set('line_channel_secret')} placeholder="32桁の16進文字列" disabled={!canEdit} className="h-11" type="password" />
        </Field>
        <Field label="LINE Login チャンネル ID（LIFF用）">
          <Input value={form.line_login_channel_id} onChange={set('line_login_channel_id')} placeholder="1234567890" disabled={!canEdit} className="h-11" />
        </Field>
        <Field label="LIFF ID">
          <Input value={form.line_liff_id} onChange={set('line_liff_id')} placeholder="1234567890-abcdWXYZ" disabled={!canEdit} className="h-11" />
        </Field>
      </div>
      {canEdit ? (
        <div className="mt-4 flex justify-end">
          <Button type="button" onClick={save} disabled={pending} className="h-11">
            <Save className="h-4 w-4" />
            LINE設定を保存
          </Button>
        </div>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------------------
// 店頭の受付用の端末（LINE を使わないお客様が本人情報を入力するタブレット）
// ---------------------------------------------------------------------------

function KioskSection({ canEdit, configured }: { canEdit: boolean; configured: boolean }) {
  const [pending, startTransition] = useTransition()
  const [url, setUrl] = useState<string | null>(null)
  const [on, setOn] = useState(configured)

  function issue() {
    startTransition(async () => {
      const res = await issueKioskLink()
      if (res.error || !res.url) {
        toast.error(res.error ?? 'リンクを発行できませんでした')
        return
      }
      setUrl(res.url)
      setOn(true)
    })
  }

  function revoke() {
    startTransition(async () => {
      const res = await revokeKiosk()
      if (res.error) {
        toast.error(res.error)
        return
      }
      setUrl(null)
      setOn(false)
      toast.success('受付用の端末の登録を取り消しました')
    })
  }

  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-bold">受付用の端末</h2>
        <span className={`rounded-full px-3 py-1 text-xs ${on ? 'bg-emerald-100 text-emerald-800' : 'bg-muted text-muted-foreground'}`}>
          {on ? '登録用のリンクを発行済み' : '未設定'}
        </span>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        LINE を使わないお客様に、店頭のタブレットでお名前・ご住所・ご職業・生年月日を入力してもらうための画面です。
        POS にはログインしない専用の画面なので、お客様がほかの画面を開くことはありません。入力が終わると受付番号が表示され、「進行中の受付」に出ます。
      </p>
      {canEdit ? (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={issue} disabled={pending} className="h-11">
              {on ? '登録用のリンクを発行し直す' : '登録用のリンクを発行する'}
            </Button>
            {on ? (
              <Button type="button" variant="outline" onClick={revoke} disabled={pending} className="h-11">
                登録を取り消す
              </Button>
            ) : null}
          </div>
          {on && !url ? <p className="text-xs text-muted-foreground">発行し直すと、前に登録した端末は使えなくなります。端末を増やすときは、発行し直したリンクをすべての端末で開いてください。</p> : null}
          {url ? (
            <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
              <p className="font-medium">受付に使うタブレットで、次のリンクを 1 回開いてください。</p>
              <p className="break-all rounded bg-white p-2 font-mono text-xs">{url}</p>
              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                <li>このリンクは、いまこの画面にしか表示されません。画面を離れる前に端末で開いてください。</li>
                <li>開いたあとは「買取の受付」の画面になります。ホーム画面に追加しておくと、次から 1 回押すだけで開けます。</li>
                <li>リンクを知っている人は受付を作れてしまうので、お客様の目に触れる場所に貼らないでください。</li>
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------------------
// 高額承認（管理者のLINE連携）
// ---------------------------------------------------------------------------

function AdminLineApprovalSection({ canEdit, linked, channelConfigured }: { canEdit: boolean; linked: boolean; channelConfigured: boolean }) {
  const [pending, startTransition] = useTransition()
  const [code, setCode] = useState<string | null>(null)

  function issue() {
    startTransition(async () => {
      const res = await createAdminLinkCode()
      if (res.error || !res.code) {
        toast.error(res.error ?? 'コードを発行できませんでした')
        return
      }
      setCode(res.code)
    })
  }

  function unlink() {
    startTransition(async () => {
      const res = await unlinkAdminLine()
      if (res.error) {
        toast.error(res.error)
        return
      }
      setCode(null)
      toast.success('連携を解除しました')
    })
  }

  return (
    <section className="rounded-2xl border bg-card p-4">
      <div className="flex items-center gap-2">
        <h2 className="font-bold">高額承認（管理者のLINE）</h2>
        {linked ? (
          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">連携済み</span>
        ) : (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">未連携</span>
        )}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        高額承認ライン（店舗情報の欄）以上の支払いは、ここで連携した管理者個人のLINEに通知し、「承認する」ボタンの返信で承認します。
        上の店舗専用の公式LINEをあなた（管理者）が友だち追加してから使います。
      </p>
      {canEdit ? (
        <div className="mt-3 space-y-3">
          {!channelConfigured ? (
            <p className="text-xs text-muted-foreground">先に上の「LINE チェックイン」でチャンネルIDを登録してください。</p>
          ) : linked ? (
            <Button type="button" variant="outline" onClick={unlink} disabled={pending} className="h-11">
              連携を解除
            </Button>
          ) : (
            <>
              <Button type="button" onClick={issue} disabled={pending} className="h-11">
                登録用コードを発行
              </Button>
              {code ? (
                <div className="rounded-xl border bg-muted/30 p-3 text-sm">
                  <p>店舗の公式LINEを友だち追加し、次のメッセージをそのまま送ってください（10分有効）。</p>
                  <p className="mt-2 break-all rounded-lg bg-background px-3 py-2 font-mono text-xs">承認者登録 {code}</p>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------------------
// 店舗情報・レシート文面
// ---------------------------------------------------------------------------

function StoreInfoSection({
  canEdit,
  header,
  fallback,
  tenantFields,
}: {
  canEdit: boolean
  header: ReceiptHeader
  fallback: { store_name: string; license_number: string }
  tenantFields: {
    invoice_registration_number: string
    high_value_approval_threshold: number | null
    customer_price_display: 'ipad' | 'qr' | 'none'
    printer_address: string
  }
}) {
  const [pending, startTransition] = useTransition()
  const [form, setForm] = useState({
    store_name: header.store_name ?? '',
    address: header.address ?? '',
    phone: header.phone ?? '',
    license_number: header.license_number ?? '',
    notes: header.notes ?? '',
    invoice_registration_number: tenantFields.invoice_registration_number,
    high_value_approval_threshold: tenantFields.high_value_approval_threshold === null ? '' : String(tenantFields.high_value_approval_threshold),
    customer_price_display: tenantFields.customer_price_display as string,
    printer_address: tenantFields.printer_address,
  })
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))

  const previewName = form.store_name.trim() || fallback.store_name
  const previewLicense = form.license_number.trim() || fallback.license_number

  function save() {
    const check = validateStoreInfo(form)
    if (!check.ok) return toast.error(check.error)
    startTransition(async () => {
      const res = await saveStoreInfo(form)
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success('店舗情報を保存しました')
    })
  }

  return (
    <section className="rounded-2xl border bg-card p-4">
      <h2 className="font-bold">店舗情報・レシート文面</h2>
      <p className="mt-1 text-xs text-muted-foreground">買取明細書・申込書の見出しに載ります。空欄はテナントの表示名と古物商許可番号で補います。</p>
      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_minmax(260px,300px)]">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="店名（レシートの見出し）">
            <Input value={form.store_name} onChange={set('store_name')} placeholder={fallback.store_name} disabled={!canEdit} className="h-11" />
          </Field>
          <Field label="電話番号">
            <Input value={form.phone} onChange={set('phone')} placeholder="083-000-0000" inputMode="tel" disabled={!canEdit} className="h-11" />
          </Field>
          <Field label="住所" className="sm:col-span-2">
            <Input value={form.address} onChange={set('address')} placeholder="山口県山口市○○1-2-3" disabled={!canEdit} className="h-11" />
          </Field>
          <Field label="古物商許可番号">
            <Input value={form.license_number} onChange={set('license_number')} placeholder={fallback.license_number || '山口県公安委員会 第000000000000号'} disabled={!canEdit} className="h-11" />
          </Field>
          <Field label="インボイス登録番号（販売レシート用・任意）">
            <Input value={form.invoice_registration_number} onChange={set('invoice_registration_number')} placeholder="T1234567890123" disabled={!canEdit} className="h-11" />
          </Field>
          <Field label="レシートの注意書き" className="sm:col-span-2">
            <Textarea value={form.notes} onChange={set('notes')} rows={3} disabled={!canEdit} placeholder="買取成立後の返品・取消はできません。本明細は申込書兼誓約書（署名済み）の要旨です。" />
          </Field>
          <Field label="高額承認ライン（円・空欄なら承認不要）">
            <Input value={form.high_value_approval_threshold} onChange={set('high_value_approval_threshold')} inputMode="numeric" placeholder="100000" disabled={!canEdit} className="h-11" />
            <p className="mt-1 text-xs text-muted-foreground">この金額以上の買取は、支払い画面で管理者への連絡を促します（遠隔承認は未実装）。</p>
          </Field>
          <Field label="レシートプリンタの接続先（任意。例: 192.168.1.50）">
            <Input value={form.printer_address} onChange={set('printer_address')} placeholder="192.168.1.50" disabled={!canEdit} className="h-11" />
            <p className="mt-1 text-xs text-muted-foreground">店の Wi-Fi 内での IP アドレス。空欄なら受付票の印刷ボタンは出ません。プリンタ本体の自己署名証明書を端末に入れる作業は別途必要です。</p>
          </Field>
          <Field label="客向けの金額表示">
            <div className="flex flex-wrap gap-2">
              {CUSTOMER_PRICE_DISPLAYS.map((d) => (
                <Chip key={d.value} active={form.customer_price_display === d.value} disabled={!canEdit} onClick={() => setForm((f) => ({ ...f, customer_price_display: d.value }))} label={d.label} />
              ))}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{CUSTOMER_PRICE_DISPLAYS.find((d) => d.value === form.customer_price_display)?.note}</p>
          </Field>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">見出しの見え方（80mm）</div>
          <div className="mt-1 w-[80mm] max-w-full rounded border bg-white p-3 font-mono text-[11px] leading-snug text-black">
            <div className="text-center">
              <div className="text-sm font-bold">{previewName}</div>
              {form.address.trim() ? <div>{form.address.trim()}</div> : null}
              {form.phone.trim() ? <div>TEL {form.phone.trim()}</div> : null}
              {previewLicense ? <div>古物商許可番号 {previewLicense}</div> : null}
              <div className="mt-2 text-sm font-bold">買取明細書</div>
            </div>
            <hr className="my-2 border-dashed border-black" />
            <div className="text-muted-foreground">…明細…</div>
            <hr className="my-2 border-dashed border-black" />
            <p className="mt-2 text-[10px]">{form.notes.trim() || '買取成立後の返品・取消はできません。本明細は申込書兼誓約書（署名済み）の要旨です。'}</p>
            <p className="text-[10px]">店頭買取はクーリングオフの対象外です。</p>
          </div>
        </div>
      </div>
      {canEdit ? (
        <div className="mt-4 flex justify-end">
          <Button type="button" onClick={save} disabled={pending} className="h-11">
            <Save className="h-4 w-4" />
            店舗情報を保存
          </Button>
        </div>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------------------
// 価格の決め方（買取率・売価の上乗せ・端数）
// ---------------------------------------------------------------------------

function PricingSection({ canEdit, initial, sourceName }: { canEdit: boolean; initial: StorePricing; sourceName: string | null }) {
  const [pending, startTransition] = useTransition()
  const [form, setForm] = useState(() => pricingToInput(initial))
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const check = validateStorePricing(form)
  // 入力中の設定での計算例（通販 16,000 円の商品を A ランクで買い取り、そのまま売る場合）
  const exampleOnline = 16000
  const exampleBuy = check.ok ? storeBuyPrice(exampleOnline, check.value) : null
  const exampleSale = check.ok && exampleBuy !== null ? storeSalePrice(exampleBuy, { ...check.value, enforceSaleUnit: initial.enforceSaleUnit }) : null

  function save() {
    if (!check.ok) return toast.error(check.error)
    startTransition(async () => {
      const res = await saveStorePricing(form)
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success('価格の決め方を保存しました')
    })
  }

  const unitSelect = (k: 'buy_round_unit' | 'sale_round_unit', suffix: string) => (
    <select value={form[k]} onChange={set(k)} disabled={!canEdit} className="h-11 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60">
      {ROUND_UNITS.map((u) => (
        <option key={u} value={String(u)}>
          {u} 円単位で{suffix}
        </option>
      ))}
    </select>
  )

  return (
    <section className="rounded-2xl border bg-card p-4">
      <h2 className="font-bold">価格の決め方</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        {sourceName ? `買取価格は ${sourceName} の価格表に率を掛けて出します。` : '通販の価格表が未設定のため、この店舗の商品の価格に率を掛けます。'}
        商品ごとの価格は「価格表」で調整でき、調整した商品はここを変えても変わりません。
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="買取率（通販の何 %）">
          <Input value={form.buy_rate_percent} onChange={set('buy_rate_percent')} inputMode="decimal" placeholder="95" disabled={!canEdit} className="h-11 text-right" />
        </Field>
        <Field label="買取価格の端数">{unitSelect('buy_round_unit', '切り捨て')}</Field>
        <Field label="売価の上乗せ（仕入単価の +何 %）">
          <Input value={form.sale_markup_percent} onChange={set('sale_markup_percent')} inputMode="decimal" placeholder="10" disabled={!canEdit} className="h-11 text-right" />
        </Field>
        {initial.enforceSaleUnit
          ? <div className="text-sm">売価の端数<p className="mt-1 font-medium">{saleRoundingLabel}</p></div>
          : <Field label="売価の端数">{unitSelect('sale_round_unit', '切り上げ')}</Field>}
      </div>
      <p className="mt-3 rounded-xl bg-muted/50 p-3 text-sm">
        {check.ok && exampleBuy !== null ? (
          <>
            例: 通販の買取 {formatYen(exampleOnline)} → 店舗の買取 <b>{formatYen(exampleBuy)}</b> → 売価の初期値 <b>{exampleSale === null ? '—' : formatYen(exampleSale)}</b>
            <span className="ml-1 text-xs text-muted-foreground">（状態ランクで減額した場合は、減額後の買取単価に上乗せします）</span>
          </>
        ) : (
          <span className="text-red-700">{check.ok ? '' : check.error}</span>
        )}
      </p>
      {canEdit ? (
        <div className="mt-3 flex justify-end">
          <Button type="button" onClick={save} disabled={pending} className="h-11">
            <Save className="h-4 w-4" />
            価格の決め方を保存
          </Button>
        </div>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------------------
// 状態ランク表
// ---------------------------------------------------------------------------

function toRankInput(r: ConditionRank): ConditionRankInput {
  return { id: r.id, code: r.code, label: r.label, rate_percent: rateToPercent(r.rate), description: r.description ?? '', is_active: r.is_active }
}

function RanksSection({ canEdit, initial }: { canEdit: boolean; initial: ConditionRank[] }) {
  const [pending, startTransition] = useTransition()
  const [rows, setRows] = useState<ConditionRankInput[]>(initial.map(toRankInput))
  const [dirty, setDirty] = useState(false)

  function update(i: number, patch: Partial<ConditionRankInput>) {
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))
    setDirty(true)
  }
  function move(i: number, d: -1 | 1) {
    setRows((rs) => {
      const j = i + d
      if (j < 0 || j >= rs.length) return rs
      const next = [...rs]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
    setDirty(true)
  }
  function remove(i: number) {
    setRows((rs) => rs.filter((_, j) => j !== i))
    setDirty(true)
  }
  function add() {
    setRows((rs) => [...rs, { id: null, code: '', label: '', rate_percent: '', description: '', is_active: true }])
    setDirty(true)
  }
  function save() {
    const check = safeValidateConditionRanks(rows)
    if (!check.ok) return toast.error(check.error)
    startTransition(async () => {
      const res = await saveConditionRanks(rows)
      if (res.error) {
        toast.error(res.error)
        return
      }
      setRows((res.ranks ?? []).map(toRankInput))
      setDirty(false)
      toast.success(res.deactivated?.length ? `保存しました。${res.deactivated.join('・')} は査定で使われているため削除せず無効にしました` : '状態ランク表を保存しました')
    })
  }

  return (
    <section className="rounded-2xl border bg-card p-4">
      <h2 className="font-bold">状態ランク表</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        価格表の単価に率（%）を掛けて買取単価にします。率を空欄にすると「個別に金額と理由を入れる」ランクになります。並び順は査定画面のボタンの順です。
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="w-10 py-1" />
              <th className="w-20 py-1 text-left font-normal">記号</th>
              <th className="w-40 py-1 text-left font-normal">名前</th>
              <th className="w-28 py-1 text-left font-normal">率（%）</th>
              <th className="py-1 text-left font-normal">説明（査定画面に出ます）</th>
              <th className="w-16 py-1 text-left font-normal">有効</th>
              <th className="w-10 py-1" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.id ?? `new-${i}`} className={['border-t align-top', r.is_active ? '' : 'opacity-60'].join(' ')}>
                <td className="py-1.5">
                  {canEdit ? (
                    <div className="flex flex-col">
                      <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="rounded p-0.5 hover:bg-muted disabled:opacity-30" aria-label="上へ">
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" onClick={() => move(i, 1)} disabled={i === rows.length - 1} className="rounded p-0.5 hover:bg-muted disabled:opacity-30" aria-label="下へ">
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : null}
                </td>
                <td className="py-1.5 pr-2">
                  <Input value={r.code} onChange={(e) => update(i, { code: e.target.value.toUpperCase() })} maxLength={4} disabled={!canEdit} className="h-10 font-mono uppercase" />
                </td>
                <td className="py-1.5 pr-2">
                  <Input value={r.label} onChange={(e) => update(i, { label: e.target.value })} disabled={!canEdit} className="h-10" placeholder="美品" />
                </td>
                <td className="py-1.5 pr-2">
                  <Input value={r.rate_percent} onChange={(e) => update(i, { rate_percent: e.target.value })} inputMode="decimal" disabled={!canEdit} className="h-10" placeholder="個別" />
                </td>
                <td className="py-1.5 pr-2">
                  <Input value={r.description} onChange={(e) => update(i, { description: e.target.value })} disabled={!canEdit} className="h-10" placeholder="目立つ傷・白かけなし" />
                </td>
                <td className="py-1.5">
                  <input type="checkbox" checked={r.is_active} onChange={(e) => update(i, { is_active: e.target.checked })} disabled={!canEdit} className="mt-3 h-4 w-4" />
                </td>
                <td className="py-1.5">
                  {canEdit ? (
                    <button type="button" onClick={() => remove(i)} className="mt-2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive" aria-label="削除">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-muted-foreground">
          例: 価格表 10,000 円のカードは
          {rows
            .filter((r) => r.is_active && r.code)
            .slice(0, 4)
            .map((r) => {
              const pct = Number(r.rate_percent)
              return ` ${r.code}=${r.rate_percent === '' || !Number.isFinite(pct) ? '個別' : formatYen(Math.floor((10000 * Math.round(pct * 10)) / 1000))}`
            })
            .join('、')}
        </div>
        {canEdit ? (
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={add} disabled={pending || rows.length >= 20} className="h-11">
              <Plus className="h-4 w-4" />
              ランクを追加
            </Button>
            <Button type="button" onClick={save} disabled={pending || !dirty} className="h-11">
              <Save className="h-4 w-4" />
              ランク表を保存
            </Button>
          </div>
        ) : null}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">削除した行は、査定で一度も使われていなければ消え、使われていれば無効になります（過去の明細の表示を守るため）。記号を変えても過去の明細はそのままです。</p>
    </section>
  )
}

// ---------------------------------------------------------------------------
// 価格帯
// ---------------------------------------------------------------------------

function toBandInput(b: PriceBand): PriceBandInput {
  return { id: b.id, label: b.label, buy_price: String(b.buy_price), sell_price: b.sell_price === null ? '' : String(b.sell_price), sleeve_color: b.sleeve_color ?? '', is_active: b.is_active }
}

function BandsSection({ pricing, canEdit, initial }: { pricing: StorePricing; canEdit: boolean; initial: PriceBand[] }) {
  const [pending, startTransition] = useTransition()
  const [rows, setRows] = useState<PriceBandInput[]>(initial.map(toBandInput))
  const [saved, setSaved] = useState(initial)
  const [dirty, setDirty] = useState(false)

  function update(i: number, patch: Partial<PriceBandInput>) {
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))
    setDirty(true)
  }
  function move(i: number, d: -1 | 1) {
    setRows((rs) => {
      const j = i + d
      if (j < 0 || j >= rs.length) return rs
      const next = [...rs]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
    setDirty(true)
  }
  function remove(i: number) {
    setRows((rs) => rs.filter((_, j) => j !== i))
    setDirty(true)
  }
  function add() {
    setRows((rs) => [...rs, { id: null, label: '', buy_price: '', sell_price: '', sleeve_color: '', is_active: true }])
    setDirty(true)
  }
  function save() {
    const check = safeValidatePriceBands(rows)
    if (!check.ok) return toast.error(check.error)
    const changes: string[] = []
    const normalized = rows.map((row, i) => {
      const n = check.value[i].sell_price
      if (n == null || saved.find(b => b.id === row.id)?.sell_price === n) return row
      const final = enteredSale(n, pricing)
      if (final !== n) changes.push(check.value[i].label + '　' + formatYen(n) + ' → ' + formatYen(final))
      return { ...row, sell_price: String(final) }
    })
    if (changes.length && !window.confirm('価格帯の売価を切り上げます。\n' + changes.join('\n'))) return
    startTransition(async () => {
      const res = await savePriceBands(normalized)
      if (res.error) {
        toast.error(res.error)
        return
      }
      setSaved(res.bands ?? [])
      setRows((res.bands ?? []).map(toBandInput))
      setDirty(false)
      toast.success(res.deactivated?.length ? `保存しました。${res.deactivated.join('・')} は査定で使われているため削除せず無効にしました` : '価格帯を保存しました')
    })
  }

  const activeWithColor = rows.filter((r) => r.is_active && r.sleeve_color.trim())

  return (
    <section className="rounded-2xl border bg-card p-4">
      <h2 className="font-bold">価格帯（安価カードのまとめ買取・販売）</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        価格帯はスリーブの色で見分けます。開店前に色を決め、以後は変えないでください（docs/pos/design.md 6.2 節）。売価は販売（段階 2）で使います。
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[680px] text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="w-10 py-1" />
              <th className="w-32 py-1 text-left font-normal">名前</th>
              <th className="w-32 py-1 text-left font-normal">買取価格（円）</th>
              <th className="w-32 py-1 text-left font-normal">売価（円・任意）</th>
              <th className="py-1 text-left font-normal">スリーブの色</th>
              <th className="w-16 py-1 text-left font-normal">有効</th>
              <th className="w-10 py-1" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.id ?? `new-${i}`} className={['border-t align-top', r.is_active ? '' : 'opacity-60'].join(' ')}>
                <td className="py-1.5">
                  {canEdit ? (
                    <div className="flex flex-col">
                      <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="rounded p-0.5 hover:bg-muted disabled:opacity-30" aria-label="上へ">
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" onClick={() => move(i, 1)} disabled={i === rows.length - 1} className="rounded p-0.5 hover:bg-muted disabled:opacity-30" aria-label="下へ">
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : null}
                </td>
                <td className="py-1.5 pr-2">
                  <Input value={r.label} onChange={(e) => update(i, { label: e.target.value })} disabled={!canEdit} className="h-10" placeholder={r.buy_price ? `${r.buy_price}円` : '100円'} />
                </td>
                <td className="py-1.5 pr-2">
                  <Input value={r.buy_price} onChange={(e) => update(i, { buy_price: e.target.value })} inputMode="numeric" disabled={!canEdit} className="h-10" />
                </td>
                <td className="py-1.5 pr-2">
                  <Input value={r.sell_price} onChange={(e) => update(i, { sell_price: e.target.value })} inputMode="numeric" disabled={!canEdit} className="h-10" />
                </td>
                <td className="py-1.5 pr-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Input value={r.sleeve_color} onChange={(e) => update(i, { sleeve_color: e.target.value })} list="sleeve-colors" disabled={!canEdit} className="h-10 w-28" placeholder="透明" />
                    {canEdit
                      ? SLEEVE_COLOR_PRESETS.slice(0, 6).map((c) => (
                          <button key={c} type="button" onClick={() => update(i, { sleeve_color: c })} className={['rounded-full border px-2 py-0.5 text-xs', r.sleeve_color === c ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'].join(' ')}>
                            {c}
                          </button>
                        ))
                      : null}
                  </div>
                </td>
                <td className="py-1.5">
                  <input type="checkbox" checked={r.is_active} onChange={(e) => update(i, { is_active: e.target.checked })} disabled={!canEdit} className="mt-3 h-4 w-4" />
                </td>
                <td className="py-1.5">
                  {canEdit ? (
                    <button type="button" onClick={() => remove(i)} className="mt-2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive" aria-label="削除">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <datalist id="sleeve-colors">
          {SLEEVE_COLOR_PRESETS.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </div>
      {activeWithColor.length > 0 ? (
        <div className="mt-3 rounded-xl border bg-muted/30 p-3 text-sm">
          <div className="text-xs text-muted-foreground">レジ横に貼る対応表</div>
          <div className="mt-1 flex flex-wrap gap-2">
            {activeWithColor.map((r) => (
              <span key={r.id ?? r.label} className="rounded-full border bg-background px-3 py-1">
                {r.sleeve_color.trim()} = {r.label.trim() || `${r.buy_price}円`}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {canEdit ? (
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={add} disabled={pending || rows.length >= 30} className="h-11">
            <Plus className="h-4 w-4" />
            価格帯を追加
          </Button>
          <Button type="button" onClick={save} disabled={pending || !dirty} className="h-11">
            <Save className="h-4 w-4" />
            価格帯を保存
          </Button>
        </div>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------------------

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={['block text-sm', className ?? ''].join(' ')}>
      <span className="text-muted-foreground">{label}</span>
      <div className="mt-1">{children}</div>
    </label>
  )
}

function Chip({ active, onClick, label, disabled }: { active: boolean; onClick: () => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={['rounded-full border px-3 py-1.5 text-sm disabled:cursor-not-allowed', active ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'].join(' ')}
    >
      {label}
    </button>
  )
}
