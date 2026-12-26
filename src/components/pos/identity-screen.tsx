'use client'


import { useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, ArrowRight, Camera, RotateCcw, ShieldCheck, UserCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { BuySteps } from '@/components/pos/buy-steps'
import { useWaitingTickets } from './waiting-tickets'
import { SummaryPane } from '@/components/pos/summary-pane'
import { SignaturePad } from '@/components/admin/signature-pad'
import { saveIdentityCheck } from '@/actions/pos-checkout'
import { walkAwayAppraisal } from '@/actions/pos-buyback'
import {
  AGREEMENT_TEMPLATE,
  agreementText,
  GUARDIAN_RELATIONS,
  IDENTITY_DOCUMENT_TYPES,
  birthEraYear,
  calcAge,
  guardianRelationLabel,
  formatYen,
  identityDocumentLabel,
  intakeNumberFromOrderNumber,
  isMinor,
  validateGuardianConsent,
  type IdentityMethod,
} from '@/lib/pos-buyback'
import { OCCUPATIONS } from '@/lib/constants'
import type { Order, OrderItem, StoreCustomer, StoreIdentityCheck } from '@/types/database'

const OCCUPATION_PRESETS = OCCUPATIONS.slice(0, -1)

/** "YYYY-MM-DD" を年/月/日の選択欄の値（月日は先頭ゼロなし）に分解する */
function splitBirthDate(d: string | null | undefined): [string, string, string] {
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return ['', '', '']
  const [y, m, dd] = d.split('-')
  return [y, String(Number(m)), String(Number(dd))]
}

/** 撮った写真を長辺 1600px の JPEG に縮めてから送る（iPad の写真はそのままだと数 MB になる） */
async function fileToJpegDataUrl(file: File, maxEdge = 1600): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.85)
}

/**
 * 本人確認（docs/pos/design.md 4 章 #5、3.1 節 4）。
 * 書類の種類 → 目視で確認（撮影はしない。2026-11-23 決定）→ 氏名・住所・生年月日・職業 → 年齢の自動判定。
 * 18 歳未満は保護者（親権者）の同席が必要。保護者の氏名・続柄・同意署名を記録すれば進める（山口県青少年健全育成条例 10 条）。
 * 保護者がいなければ「お断り」にする。リピーターは前回の内容を呼び出して確認だけにする。
 */
export function IdentityScreen({
  order,
  items,
  customer,
  existing,
}: {
  order: Order
  items: OrderItem[]
  customer: StoreCustomer | null
  existing: StoreIdentityCheck | null
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const yamaguchi = !!useWaitingTickets()
  const zero = yamaguchi && order.inspected_total_amount === 0
  const src = existing ?? customer
  // 本人確認書類の提示のみに統一（2026-12-04 決定）。既存の手書き記録を開いたときだけ、その内容で表示を保つ
  const [method] = useState<IdentityMethod>(existing?.method ?? 'id_document')
  const [docType, setDocType] = useState<string>(existing?.document_type ?? 'drivers_license')
  const [name, setName] = useState(src?.name ?? (order.customer_name !== '店頭のお客様' ? order.customer_name : ''))
  const [address, setAddress] = useState(src?.address ?? '')
  // 生年月日はiPadのネイティブ日付ホイール（今日からの大量スクロールが必要）を避け、年/月/日の選択式にする。
  // birthは単一の文字列状態を持たず、年/月/日の選択から毎回組み立てる（他のstateとの同期をeffectに頼らない）
  const [birthYear, setBirthYear] = useState(() => splitBirthDate(src?.birth_date)[0])
  const [birthMonth, setBirthMonth] = useState(() => splitBirthDate(src?.birth_date)[1])
  const [birthDay, setBirthDay] = useState(() => splitBirthDate(src?.birth_date)[2])
  const birth = birthYear && birthMonth && birthDay ? `${birthYear}-${birthMonth.padStart(2, '0')}-${birthDay.padStart(2, '0')}` : ''
  const [occupation, setOccupation] = useState(src?.occupation ?? '')
  // 書類は撮影せず、目視で確かめたことを記録する
  const [visuallyConfirmed, setVisuallyConfirmed] = useState(false)
  const [handImage, setHandImage] = useState<string | null>(null)
  const handInput = useRef<HTMLInputElement>(null)

  // 保護者同意（18 歳未満のときだけ使う）
  const [guardianName, setGuardianName] = useState(existing?.guardian_name ?? '')
  const [guardianRelation, setGuardianRelation] = useState(existing?.guardian_relation ?? '')
  const [guardianDocType, setGuardianDocType] = useState<string>(existing?.guardian_document_type ?? '')
  const [guardianSignature, setGuardianSignature] = useState<string | null>(null)
  const [witnessed, setWitnessed] = useState(false)
  // 署名後に対象者や金額が変わった場合、前の署名を使い回さない。
  const consentKey = JSON.stringify([order.id, order.updated_at, name, birth, guardianName, guardianRelation])
  const [signedFor, setSignedFor] = useState(consentKey)
  if (signedFor !== consentKey) {
    setSignedFor(consentKey)
    setGuardianSignature(null)
    setWitnessed(false)
  }

  // 18歳未満も保護者同意で買取できるため、年の範囲は18歳未満を含めて広めに取る
  const currentYear = new Date().getFullYear()
  const BIRTH_YEARS = Array.from({ length: 100 }, (_, i) => currentYear - i)
  const BIRTH_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1)
  const birthDayOptions = birthYear && birthMonth
    ? Array.from({ length: new Date(Number(birthYear), Number(birthMonth), 0).getDate() }, (_, i) => i + 1)
    : Array.from({ length: 31 }, (_, i) => i + 1)

  const occupationSelectValue = occupation
    ? (OCCUPATION_PRESETS.includes(occupation as typeof OCCUPATION_PRESETS[number]) ? occupation : 'その他')
    : ''

  const doc = IDENTITY_DOCUMENT_TYPES.find((d) => d.value === docType)
  const age = birth ? calcAge(birth) : null
  const era = yamaguchi && birthYear
    ? birthEraYear(Number(birthYear), Number(birthMonth) || undefined, Number(birthDay) || undefined)
    : ''
  const minor = age !== null && isMinor(age)
  const canReuse = !!customer?.last_verified_at && !existing
  const guardianCheck = age === null ? { ok: false as const, error: '' } : validateGuardianConsent(age, { guardian_name: guardianName, guardian_relation: guardianRelation, guardian_signature: guardianSignature })
  const baseFilled = !!name && !!address && !!birth && !!occupation
  const confirmed = method === 'handwritten' ? !!handImage : visuallyConfirmed
  const blocked = minor && (!guardianCheck.ok || (yamaguchi && !witnessed))
  const canSubmit = baseFilled && confirmed && age !== null && !blocked

  function reuse() {
    if (!customer) return
    setName(customer.name)
    setAddress(customer.address ?? '')
    const [y, m, d] = splitBirthDate(customer.birth_date)
    setBirthYear(y)
    setBirthMonth(m)
    setBirthDay(d)
    setOccupation(customer.occupation ?? '')
    toast.info('前回の本人確認内容を呼び出しました。書類と見比べて確認してください')
  }

  async function onPick(e: React.ChangeEvent<HTMLInputElement>, set: (v: string | null) => void) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      set(await fileToJpegDataUrl(file))
    } catch {
      toast.error('画像を読み込めませんでした。撮り直してください')
    }
  }

  function submit() {
    if (!canSubmit) return
    startTransition(async () => {
      const res = await saveIdentityCheck(order.id, {
        method,
        document_type: method === 'id_document' ? docType : null,
        name,
        address,
        birth_date: birth,
        occupation,
        front_image: null,
        visually_confirmed: method === 'id_document' ? visuallyConfirmed : false,
        handwritten_image: method === 'handwritten' ? handImage : null,
        guardian_name: minor ? guardianName : null,
        guardian_relation: minor ? guardianRelation : null,
        guardian_document_type: minor && guardianDocType ? guardianDocType : null,
        guardian_image: null,
        guardian_witnessed: minor && yamaguchi && witnessed,
        guardian_signature: minor ? guardianSignature : null,
      })
      if (res.error) {
        toast.error(res.error)
        return
      }
      router.push(`/pos/buy/${order.id}/sign`)
    })
  }

  function refuse() {
    if (yamaguchi && !window.confirm('保護者の同意がないため、商品をすべて返却してこの受付を終了しますか？')) return
    startTransition(async () => {
      const res = await walkAwayAppraisal(order.id, '18 歳未満のためお断り（保護者同意なし）')
      if (res.error) {
        toast.error(res.error)
        return
      }
      toast.success('お断りとして記録し、受付を終了しました')
      router.push('/pos/standby')
    })
  }

  return (
    <div className="flex flex-1 flex-col">
      <BuySteps current="本人確認" orderNumber={order.order_number} />
      <div className="grid flex-1 gap-4 p-4 lg:grid-cols-[1fr_minmax(300px,34%)]">
        <div className="flex flex-col gap-4">
          {existing ? (
            <div className="rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm">
              この受付は本人確認済みです（{existing.method === 'handwritten' ? '面前での手書き' : identityDocumentLabel(existing.document_type)}、{existing.age_at_check} 歳
              {existing.guardian_name ? `、保護者同意あり: ${guardianRelationLabel(existing.guardian_relation)} ${existing.guardian_name}` : ''}）。
              内容を直す場合はこのまま入力し直して保存すると、前の記録は取消になります{existing.guardian_name ? '（保護者の署名も取り直しになります）' : ''}。
            </div>
          ) : null}
          {canReuse ? (
            <div className="flex items-center justify-between gap-3 rounded-2xl border bg-card px-4 py-3 text-sm">
              <span>
                <UserCheck className="mr-1 inline h-4 w-4 text-emerald-700" />
                前回 {customer?.last_document_type} で確認済みのお客様です
              </span>
              <Button type="button" variant="outline" size="sm" onClick={reuse}>
                <RotateCcw className="h-4 w-4" />
                前回の内容を呼び出す
              </Button>
            </div>
          ) : null}

          <section className="rounded-2xl border bg-card p-4">
            <h2 className="mb-3 font-bold">確認方法</h2>
            {method === 'id_document' ? (
              <>
                <div className="mt-4 flex flex-wrap gap-2">
                  {IDENTITY_DOCUMENT_TYPES.map((d) => (
                    <Chip key={d.value} active={docType === d.value} onClick={() => setDocType(d.value)} label={d.label} />
                  ))}
                </div>
                {doc?.note ? <p className="mt-2 text-xs text-amber-700">{doc.note}</p> : null}
                <label className="mt-4 flex items-start gap-3 rounded-xl border bg-muted/30 p-3 text-sm">
                  <input type="checkbox" checked={visuallyConfirmed} onChange={(e) => setVisuallyConfirmed(e.target.checked)} disabled={pending} className="mt-0.5 h-6 w-6 shrink-0" />
                  <span>
                    <span className="font-medium">書類の原本を目視で確認しました</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      顔写真と本人、氏名・住所・生年月日が下の入力内容と合っていること、有効期限内であることを確かめてください。書類の撮影・コピーはしません。
                    </span>
                  </span>
                </label>
              </>
            ) : (
              <div className="mt-4 space-y-2 text-sm">
                <p className="text-muted-foreground">
                  お客様に住所・氏名・職業・年齢を目の前で紙に手書きしてもらい、その紙を撮影します（古物営業法の「署名文書の交付」）。
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <input ref={handInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => onPick(e, setHandImage)} />
                  <Button type="button" variant="outline" onClick={() => handInput.current?.click()} disabled={pending} className="h-11">
                    <Camera className="h-4 w-4" />
                    手書き文書を撮影（必須）
                  </Button>
                  {handImage ? (
                    <div className="flex items-center gap-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={handImage} alt="手書き文書" className="h-16 rounded border object-cover" />
                      <Button type="button" variant="ghost" size="sm" onClick={() => setHandImage(null)}>
                        取消
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </section>

          <section className="rounded-2xl border bg-card p-4">
            <h2 className="mb-3 font-bold">確認した内容（台帳に記録します）</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">
                <span className="text-muted-foreground">氏名</span>
                <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 h-11" placeholder="山本 拓也" />
              </label>
              <label className="text-sm">
                <span className="text-muted-foreground">職業</span>
                <Select
                  value={occupationSelectValue}
                  onValueChange={(v) => setOccupation(v === 'その他' ? '' : v)}
                >
                  <SelectTrigger className="mt-1 h-11"><SelectValue placeholder="選択してください" /></SelectTrigger>
                  <SelectContent>
                    {OCCUPATIONS.map((o) => (
                      <SelectItem key={o} value={o}>{o}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {occupationSelectValue === 'その他' ? (
                  <Input
                    value={occupation}
                    onChange={(e) => setOccupation(e.target.value)}
                    className="mt-2 h-11"
                    placeholder="職業を入力してください"
                  />
                ) : null}
              </label>
              <label className="text-sm sm:col-span-2">
                <span className="text-muted-foreground">住所</span>
                <Input value={address} onChange={(e) => setAddress(e.target.value)} className="mt-1 h-11" placeholder="山口県山口市○○1-2-3" />
              </label>
              <div className="flex flex-wrap items-start gap-x-6 gap-y-2 sm:col-span-2">
                <div className="text-sm">
                  <span className="text-muted-foreground">生年月日</span>
                  <div className="mt-1 flex flex-wrap gap-2">
                    <Select value={birthYear} onValueChange={setBirthYear}>
                      <SelectTrigger aria-label="生年" className="data-[size=default]:h-11">
                        <SelectValue placeholder="年">{birthYear ? birthYear + '年' + (era ? '（' + era + '）' : '') : undefined}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {BIRTH_YEARS.map((y) => (
                          <SelectItem key={y} value={String(y)}>{y}年{yamaguchi && '（' + birthEraYear(y) + '）'}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select value={birthMonth} onValueChange={setBirthMonth}>
                      <SelectTrigger aria-label="生月" className="data-[size=default]:h-11"><SelectValue placeholder="月" /></SelectTrigger>
                      <SelectContent>
                        {BIRTH_MONTHS.map((m) => (
                          <SelectItem key={m} value={String(m)}>{m}月</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select value={birthDay} onValueChange={setBirthDay}>
                      <SelectTrigger aria-label="生日" className="data-[size=default]:h-11"><SelectValue placeholder="日" /></SelectTrigger>
                      <SelectContent>
                        {birthDayOptions.map((d) => (
                          <SelectItem key={d} value={String(d)}>{d}日</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {yamaguchi && birth && age === null && <p role="alert" className="mt-1 text-destructive">生年月日を確認してください。</p>}
                </div>
                <div className="text-sm">
                  <span className="text-muted-foreground">年齢（自動）</span>
                  <div className={['mt-1 flex h-11 items-center text-lg font-bold', minor ? 'text-destructive' : ''].join(' ')}>
                    {age === null ? '—' : `${age} 歳`}
                    {minor ? <span className="ml-2 rounded-full bg-destructive px-2 py-0.5 text-xs text-white">18 歳未満</span> : null}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {minor ? (
            <section className="rounded-2xl border border-amber-400 bg-amber-50/60 p-4">
              <div className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                <div className="text-sm">
                  <h2 className="text-lg font-bold text-amber-950">保護者の電子同意書</h2>
                  <p className="mt-1 text-sm">
                    保護者（親権者・未成年後見人）が店頭で署名する場合のみ、お取引できます。電話や紙の同意書だけではお受けできません。
                  </p>
                </div>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="text-sm">
                  <span className="text-muted-foreground">保護者の氏名</span>
                  <Input value={guardianName} onChange={(e) => setGuardianName(e.target.value)} className="mt-1 h-11" placeholder="山本 花子" />
                </label>
                <div className="text-sm">
                  <span className="text-muted-foreground">続柄</span>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {GUARDIAN_RELATIONS.map((r) => (
                      <Chip key={r.value} active={guardianRelation === r.value} onClick={() => setGuardianRelation(r.value)} label={r.label} />
                    ))}
                  </div>
                </div>
                <div className="text-sm sm:col-span-2">
                  <span className="text-muted-foreground">保護者の本人確認書類（任意。提示があれば種類を選ぶ）</span>
                  <div className="mt-1 flex flex-wrap gap-2">
                    <Chip active={guardianDocType === ''} onClick={() => setGuardianDocType('')} label="提示なし" />
                    {IDENTITY_DOCUMENT_TYPES.map((d) => (
                      <Chip key={d.value} active={guardianDocType === d.value} onClick={() => setGuardianDocType(d.value)} label={d.label} />
                    ))}
                  </div>
                  {guardianDocType ? <p className="mt-2 text-xs text-muted-foreground">保護者の書類も目視で確認します。撮影はしません。</p> : null}
                </div>
              </div>

              <div className="mt-4">
                <h3 className="font-bold">保護者の同意署名</h3>
                {yamaguchi && <p className="mt-1 break-words font-semibold">受付 {intakeNumberFromOrderNumber(order.order_number)}　{name} 様（{age}歳）　{zero ? '0円引取' : '買取合計 ' + formatYen(order.inspected_total_amount ?? order.total_amount)}</p>}
                <p className="mb-2 mt-1 text-xs text-muted-foreground">{zero ? agreementText(false,true,true).guardian_consent : AGREEMENT_TEMPLATE.guardian_consent}　iPad を保護者に向けて署名してもらってください。この署名は申込書 PDF に残ります。</p>
                <SignaturePad key={consentKey} onChange={value => { setGuardianSignature(value); setWitnessed(false) }} disabled={pending} />
                {yamaguchi && <label className="mt-3 flex min-h-12 items-center gap-3 rounded-lg border bg-white px-3 py-2 text-sm font-bold">
                  <input type="checkbox" className="size-5 shrink-0" checked={witnessed} disabled={pending || !guardianCheck.ok}
                    onChange={e => setWitnessed(e.target.checked)} />
                  スタッフ確認　店頭で保護者ご本人が署名したことを確認しました
                </label>}
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-amber-200 pt-3">
                <span className="text-xs text-muted-foreground">{!guardianCheck.ok ? guardianCheck.error : blocked ? '署名後にスタッフ確認を行ってください。' : '保護者同意の記録がそろいました。'}</span>
                <Button type="button" variant="destructive" size="sm" onClick={refuse} disabled={pending}>
                  保護者の同意なし・商品を返却して受付終了
                </Button>
              </div>
            </section>
          ) : null}
        </div>

        <div className="min-h-[280px]">
          <SummaryPane items={items} customerLabel={`受付 ${intakeNumberFromOrderNumber(order.order_number)}`} />
        </div>
      </div>

      <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t bg-card px-4 py-3">
        <Button asChild variant="ghost">
          <Link href={`/pos/buy/${order.id}/present`}>
            <ArrowLeft className="h-4 w-4" />
            提示に戻る
          </Link>
        </Button>
        {yamaguchi && minor && (blocked
          ? <strong role="alert" className="rounded-lg bg-red-700 px-3 py-2 text-center text-sm text-white">18歳未満（{age}歳）・買取不可<br />保護者の店頭署名とスタッフ確認が必要です</strong>
          : <strong role="status" className="text-emerald-800">18歳未満・保護者署名確認済み</strong>)}
        <Button type="button" onClick={submit} disabled={pending || !canSubmit} className="h-12 px-6 text-base">
          {yamaguchi && blocked ? '保護者同意待ち' : minor ? '保護者同意を記録して署名へ' : '確認して署名へ'}
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}

function Chip({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={['rounded-full border px-4 py-2 text-sm', active ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'].join(' ')}
    >
      {label}
    </button>
  )
}
