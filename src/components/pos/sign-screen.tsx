'use client'

import { buyDisplay, signedRevision } from '@/lib/pos-display'
import { DisplayStatus, useDisplay } from './display-bridge'
import Image from 'next/image'
import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, ArrowRight, FileText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { BuySteps } from '@/components/pos/buy-steps'
import { SignaturePad } from '@/components/admin/signature-pad'
import { getStoreDocumentUrl, signAgreement } from '@/actions/pos-checkout'
import { agreementText, formatYen, guardianRelationLabel, identityDocumentLabel, identityMethodLabel, intakeNumberFromOrderNumber, sumAppraisal } from '@/lib/pos-buyback'
import type { Order, OrderItem, StoreAgreement, StoreIdentityCheck } from '@/types/database'

/**
 * 申込書兼受領書への署名（docs/pos/design.md 4 章 #6、3.1 節 5）。
 * 明細・合計・誓約事項・個人情報の利用目的・本人確認の内容を 1 画面に出し、署名してもらう。
 * 支払方法の変更時は署名を消し、新しい条件で署名する。
 */
export function SignScreen({
  order,
  items,
  identity,
  storeName, invoice, allowTransfer,
  existing,
  compact = false,
}: {
  order: Order
  items: OrderItem[]
  identity: StoreIdentityCheck
  storeName: string
  invoice?: string
  allowTransfer?: boolean
  existing: StoreAgreement | null
  compact?: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [signature, setSignature] = useState<string | null>(null)
  const [transfer, setTransfer] = useState(existing?.content_snapshot.payment_method === 'bank_transfer')
  const { count, total } = sumAppraisal(items)
  const zero = compact && total === 0
  const template = agreementText(transfer, compact, zero)
  const next = zero ? '支払いへ（0円引取）' : transfer ? '振込手続きへ' : '現金支払いへ'

  const [remote,setRemote] = useState<{id:string;revision:string} | null>(null)
  const revision = signedRevision(order,identity,items)
  const stale = !!remote && remote.revision !== revision
  const method = transfer ? 'bank_transfer' : 'cash'
  const display = useDisplay(existing ? null : {
    ...buyDisplay(order.order_number,items), method, invoice,
    mode: remote && !stale ? (zero ? 'zeroSign' : 'sign') : 'buy',
    request: stale ? undefined : remote?.id,
    received: !!remote && !!signature,
  }, remote && !stale && !signature ? setSignature : undefined)

  function switchPad(useRemote:boolean) {
    setSignature(null)
    setRemote(useRemote ? {id:crypto.randomUUID(),revision} : null)
  }

  function submit() {
    if (!signature) {
      toast.error('署名してください')
      return
    }
    startTransition(async () => {
      const res = await signAgreement(order.id, signature, zero ? 'no_payment' : method, remote?.revision ?? (zero ? revision : undefined))
      if (res.error) {
        toast.error(res.error)
        return
      }
      router.push(`/pos/buy/${order.id}/pay`)
    })
  }

  function openPdf() {
    startTransition(async () => {
      const res = await getStoreDocumentUrl(order.id, 'agreement_pdf')
      if (res.error || !res.url) {
        toast.error(res.error ?? 'PDF がありません')
        return
      }
      window.open(res.url, '_blank', 'noopener')
    })
  }

  const terms = (
    <>
      <h2 className="font-bold">ご確認事項</h2>
      <ol className="mt-1 list-decimal space-y-0.5 pl-5">
        {template.pledges.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ol>

      <h2 className="mt-1 font-bold">個人情報の利用目的</h2>
      <p className="mt-1">{template.privacy}</p>
    </>
  )
  const agreement = (
    <article className="rounded-2xl border bg-card p-5 text-sm leading-relaxed">
      <h1 className="text-center text-lg font-bold">{template.title}</h1>
      <p className="mt-1 text-center text-xs text-muted-foreground">
        {storeName} {invoice && '登録番号 ' + invoice} ・ 受付 {intakeNumberFromOrderNumber(order.order_number)}（{order.order_number}）
      </p>

      <h2 className="mt-5 font-bold">お客様情報</h2>
      <dl className="mt-1 grid grid-cols-[6em_1fr] gap-y-1">
        <dt className="text-muted-foreground">氏名</dt>
        <dd>{identity.name}</dd>
        <dt className="text-muted-foreground">住所</dt>
        <dd>{identity.address}</dd>
        <dt className="text-muted-foreground">生年月日</dt>
        <dd>
          {identity.birth_date}（{identity.age_at_check} 歳）
        </dd>
        <dt className="text-muted-foreground">職業</dt>
        <dd>{identity.occupation}</dd>
        <dt className="text-muted-foreground">本人確認</dt>
        <dd>{identityMethodLabel(identity.method, identity.document_type)}</dd>
      </dl>

      {identity.guardian_name ? (
        <>
          <h2 className="mt-5 font-bold">保護者（親権者等）</h2>
          <dl className="mt-1 grid grid-cols-[6em_1fr] gap-y-1">
            <dt className="text-muted-foreground">氏名</dt>
            <dd>{identity.guardian_name}</dd>
            <dt className="text-muted-foreground">続柄</dt>
            <dd>{guardianRelationLabel(identity.guardian_relation)}</dd>
            <dt className="text-muted-foreground">本人確認</dt>
            <dd>{identity.guardian_document_type ? identityDocumentLabel(identity.guardian_document_type) : '（書類の提示なし）'}</dd>
          </dl>
          <p className="mt-2 rounded-xl bg-muted/40 px-3 py-2 text-xs text-muted-foreground">{template.guardian_consent}（保護者の同意署名は本人確認の画面で記録済み。申込書 PDF に載ります）</p>
        </>
      ) : null}

      <h2 className="mt-5 font-bold">買取商品明細</h2>
      <table className="mt-1 w-full">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="py-1 text-left font-normal">品名</th>
            <th className="py-1 text-right font-normal">数量</th>
            <th className="py-1 text-right font-normal">単価</th>
            <th className="py-1 text-right font-normal">金額</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id} className="border-t">
              <td className="py-1">
                {i.product_name}
                {i.condition_rank ? <span className="ml-1 text-xs text-muted-foreground">（{i.condition_rank}）</span> : null}
              </td>
              <td className="py-1 text-right tabular-nums">{i.quantity}</td>
              <td className="py-1 text-right tabular-nums">{formatYen(i.unit_price)}</td>
              <td className="py-1 text-right tabular-nums">{formatYen(i.unit_price * i.quantity)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t font-bold">
            <td className="py-2">合計 {count} 点</td>
            <td colSpan={3} className="py-2 text-right text-lg tabular-nums">
              {formatYen(total)}
            </td>
          </tr>
        </tfoot>
      </table>

      <div className="mt-5">{terms}</div>
    </article>
  )
  const signing = (
    <section className={compact ? 'space-y-1' : 'rounded-2xl border bg-card p-4'}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-bold">お客様ご署名</h2>
        <DisplayStatus status={display}/>
      </div>
      {remote ? <div className="space-y-3 py-3">
        {stale ? <p role="alert">受付が変わりました。再度署名を依頼してください。</p> :
          signature ? <>
            <p className="text-sm font-bold text-emerald-700">署名を受信しました。確認して下の保存ボタンを押してください。</p>
            <Image alt="お客様の署名" unoptimized src={signature} width={480} height={156} className="h-32 w-full rounded-lg border bg-white object-contain"/>
          </> : <p>{display === 'online' ? 'お客様用iPadで署名をお待ちしています。署名欄が出ない場合はお客様用画面を再読み込みしてください。' : '接続を確認してください。この端末でも署名できます。'}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={pending} onClick={()=>switchPad(false)}>この端末で署名</Button>
          {(signature || stale) && <Button disabled={pending || display!=='online'} onClick={()=>switchPad(true)}>署名を依頼し直す</Button>}
        </div>
      </div> : <>
      <p className="mb-2 text-sm">{zero ? 'お支払いがないことと、商品を店舗にお渡しいただくことをご確認のうえ、ご署名ください。' : transfer ? '申込内容と銀行振込に同意のうえ、ご署名ください。' : '申込内容と現金の受領をご確認のうえ、ご署名ください。'}{!compact && 'iPad をお客様に向けて、指かペンで署名してもらってください。'}</p>
      <SignaturePad key={String(transfer)} onChange={setSignature} disabled={pending} compact={compact} />
      </>}
    </section>
  )

  return (
    <div className={compact ? 'flex min-w-0 flex-1 flex-col md:sticky md:top-0 md:h-dvh md:flex-none' : 'flex flex-1 flex-col'}>
      <BuySteps current="署名" orderNumber={order.order_number} />
      <div className={compact
        ? 'mx-auto grid w-full max-w-6xl flex-1 gap-3 p-3 md:min-h-0 md:grid-cols-2 md:grid-rows-1'
        : 'mx-auto w-full max-w-3xl flex-1 space-y-4 p-4'}>
        {compact ? (
          <article className="rounded-2xl border bg-card p-3 text-sm leading-5 md:overflow-y-auto md:overscroll-contain">
            <div className="flex flex-wrap items-center justify-between">
              <h1 className="font-bold sm:text-base">{template.title}</h1>
              <span className="text-xs">{storeName} {invoice && '登録番号 ' + invoice}</span>
            </div>
            {zero ? <p className="my-2 font-semibold">0円でお引き取り・お支払いなし</p> : <div role="group" aria-label="支払方法" className="my-2 flex gap-2">
              {[false, true].map(bank => <Button type="button" key={String(bank)} className="h-11 flex-1"
                aria-pressed={bank === transfer} variant={bank === transfer ? 'default' : 'outline'}
                disabled={pending || !!existing || (bank && !allowTransfer)}
                onClick={() => { if (bank !== transfer) { switchPad(false); setTransfer(bank) } }}>
                {bank ? '銀行振込' : '現金'}
              </Button>)}
            </div>}
            {!zero && !allowTransfer && !existing && <p className="text-xs">銀行振込にはLINEチェックインが必要です。</p>}
            {terms}
          </article>
        ) : agreement}
        <div className={compact ? 'min-w-0 space-y-3 rounded-2xl border bg-card p-3 md:overflow-y-auto md:overscroll-contain' : undefined}>
          {compact && (
            <div className="flex items-center justify-between gap-2 border-b pb-2">
              <div className="min-w-0">
                <p className="truncate text-sm">{identity.name} 様 ・ {count} 点</p>
                <p className="text-2xl font-bold tabular-nums">{formatYen(total)}</p>
              </div>
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="outline" className="h-11 px-2"><FileText />本人情報・明細</Button>
                </DialogTrigger>
                <DialogContent className="max-h-[90dvh] gap-2 overflow-y-auto p-3 sm:max-w-3xl" aria-describedby={undefined}>
                  <DialogTitle className="px-2 py-1">お客様情報・買取商品明細</DialogTitle>
                  {agreement}
                </DialogContent>
              </Dialog>
            </div>
          )}
          {existing ? (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-sm">
              <span>署名済みです（{new Date(existing.signed_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}）。そのまま支払いに進めます。</span>
              <Button type="button" variant="outline" size="sm" onClick={openPdf} disabled={pending || !existing.pdf_path}>
                <FileText className="h-4 w-4" />
                申込書 PDF を開く
              </Button>
            </section>
          ) : signing}
        </div>
      </div>

      <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t bg-card px-4 py-3">
        <Button asChild variant="ghost">
          <Link href={`/pos/buy/${order.id}/identity`}>
            <ArrowLeft className="h-4 w-4" />
            本人確認に戻る
          </Link>
        </Button>
        {display && !existing && !remote && <Button className="h-12" variant="outline" disabled={display!=='online' || pending} onClick={()=>switchPad(true)}>お客様用iPadで署名</Button>}
        {existing ? (
          <Button asChild className="h-12 px-6 text-base">
            <Link href={`/pos/buy/${order.id}/pay`}>
              {next}
              <ArrowRight className="h-4 w-4" />
            </Link>
          </Button>
        ) : (
          <Button type="button" onClick={submit} disabled={pending || !signature || stale} className="h-12 px-6 text-base">
            署名を保存して{next}
            <ArrowRight className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  )
}
