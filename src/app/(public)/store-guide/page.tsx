import type { Metadata } from 'next'
import Image from 'next/image'
import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { resolveReceiptHeader } from '@/lib/pos-buyback'

export const dynamic = 'force-dynamic'

/**
 * 店頭買取のご案内（買取の流れ・持ち物）。
 * 店舗専用の公式LINEのリッチメニューから開く、お客様向けのページ。店舗テナントだけで表示する。
 * 内容は docs/pos/design.md の受付・本人確認の決まり（書類は原本を目視確認、18 歳未満は保護者の同席が必要で
 * LINE チェックインは不可）に合わせている。決まりを変えたら、このページも直す。
 */

export async function generateMetadata(): Promise<Metadata> {
  const tenant = await getTenant()
  const storeName = tenant && isStoreMode(tenant.mode) ? resolveReceiptHeader(tenant).store_name : ''
  return {
    title: storeName ? `店頭買取のご案内｜${storeName}` : '店頭買取のご案内',
    // 開店前。内容が確定して開店したら、検索に出すかを決める
    robots: { index: false, follow: false },
  }
}

const STEPS: { title: string; body: string }[] = [
  { title: 'LINE でチェックイン', body: 'お名前・ご住所・ご職業・生年月日を入力します。2 回目からは、前回の内容を確かめて押すだけです。' },
  { title: '商品と身分証をスタッフへ', body: 'チェックイン後の画面（受付番号）をお見せください。身分証は原本を確認します。' },
  { title: '査定', body: '店内でお待ちいただくか、外出もできます。' },
  { title: 'LINE でお知らせ', body: '査定が終わると、公式 LINE に通知が届きます。' },
  { title: '金額のご確認とご署名', body: '内容と金額をご確認のうえ、店頭のタブレットにご署名いただきます。' },
  { title: 'お支払い', body: 'その場でお支払いし、買取明細をお渡しします。' },
]

/** 店舗ごとのロゴ（public/images/stores/）。無い店舗は店名を文字で出す */
const STORE_LOGOS: Record<string, { src: string; width: number; height: number }> = {
  'yamaguchi-cardshop': { src: '/images/stores/yamaguchi-cardshop-logo.png', width: 1200, height: 605 },
}

const DOCUMENTS = ['運転免許証', 'マイナンバーカード', 'パスポート', '在留カード', '健康保険証']

export default async function StoreGuidePage() {
  const tenant = await getTenant()
  if (!tenant || !isStoreMode(tenant.mode)) {
    return (
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-muted-foreground">このページは利用できません</p>
      </div>
    )
  }
  const header = resolveReceiptHeader(tenant)
  const logo = STORE_LOGOS[tenant.slug]
  const checkinUrl = tenant.line_liff_id && tenant.line_channel_id && tenant.line_login_channel_id ? `https://liff.line.me/${tenant.line_liff_id}` : null

  return (
    <div className="min-h-screen bg-[#f6f3f0] text-[#303234]">
      <header className="border-b-4 border-[#e97829] bg-white px-5 pb-5 pt-6 text-center">
        {logo ? (
          <Image src={logo.src} width={logo.width} height={logo.height} alt={header.store_name} priority className="mx-auto h-auto w-56 max-w-full" />
        ) : (
          <p className="text-2xl font-black tracking-wide">{header.store_name}</p>
        )}
        <h1 className="mt-3 text-base font-bold">店頭買取のご案内</h1>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-col gap-5 px-4 py-6">
        {checkinUrl ? (
          <a href={checkinUrl} className="block rounded-xl bg-[#06C755] px-4 py-4 text-center text-base font-bold text-white shadow-sm active:opacity-80">
            LINE でチェックインする
          </a>
        ) : null}

        <section className="rounded-xl border border-[#e6ded7] bg-white p-5">
          <h2 className="text-lg font-bold">買取の流れ</h2>
          <ol className="mt-3 flex flex-col gap-4">
            {STEPS.map((step, i) => (
              <li key={step.title} className="flex gap-3">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#e97829] text-sm font-bold text-white tabular-nums">{i + 1}</span>
                <div className="min-w-0">
                  <p className="font-bold leading-7">{step.title}</p>
                  <p className="text-sm leading-6 text-[#5c6064]">{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="rounded-xl border border-[#e6ded7] bg-white p-5">
          <h2 className="text-lg font-bold">お持ちいただくもの</h2>
          <ul className="mt-3 flex flex-col gap-4 text-sm leading-6">
            <li className="flex gap-3">
              <span aria-hidden className="mt-2 h-3 w-3 shrink-0 rounded-sm bg-[#e97829]" />
              <div className="min-w-0">
                <p className="font-bold text-base">売りたい商品</p>
              </div>
            </li>
            <li className="flex gap-3">
              <span aria-hidden className="mt-2 h-3 w-3 shrink-0 rounded-sm bg-[#e97829]" />
              <div className="min-w-0">
                <p className="font-bold text-base">身分証の原本（いずれか 1 点）</p>
                <ul className="mt-1 flex flex-wrap gap-2">
                  {DOCUMENTS.map((d) => (
                    <li key={d} className="rounded-full border border-[#f0c9a8] bg-[#fdf3ea] px-3 py-1">{d}</li>
                  ))}
                </ul>
                <p className="mt-2 text-[#5c6064]">有効期限内で、現在のご住所が確認できるものをお持ちください。コピーや写真の画面では受け付けできません。</p>
              </div>
            </li>
            <li className="flex gap-3">
              <span aria-hidden className="mt-2 h-3 w-3 shrink-0 rounded-sm bg-[#e97829]" />
              <div className="min-w-0">
                <p className="font-bold text-base">LINE アプリの入ったスマートフォン</p>
                <p className="text-[#5c6064]">お持ちでない方は、スタッフにお声がけください。</p>
              </div>
            </li>
          </ul>
        </section>

        <section className="rounded-xl border border-amber-300 bg-amber-50 p-5">
          <h2 className="text-lg font-bold">18 歳未満のお客様</h2>
          <ul className="mt-3 flex list-disc flex-col gap-1 pl-5 text-sm leading-6">
            <li>保護者（親権者など）の方とご一緒にお越しください。保護者の方の同意とご署名が必要です。</li>
            <li>LINE でのチェックインはご利用いただけません。ご来店のうえ、スタッフにお声がけください。</li>
            <li>保護者の方がご一緒でない場合は、買取をお受けできません。</li>
          </ul>
        </section>

        <section className="rounded-xl border border-[#e6ded7] bg-white p-5">
          <h2 className="text-lg font-bold">ご注意</h2>
          <ul className="mt-3 flex list-disc flex-col gap-1 pl-5 text-sm leading-6">
            <li>買取成立後の返品・取消はできません。金額にご納得いただいてからご署名ください。</li>
            <li>査定の結果、買い取りできない商品があります。その場合は商品をお返しします。</li>
            <li>法令に基づき、買取のたびに本人確認を行います。</li>
          </ul>
        </section>

        {header.address || header.phone || header.license_number ? (
          <section className="px-1 text-sm leading-6 text-[#5c6064]">
            <p className="font-bold text-[#303234]">{header.store_name}</p>
            {header.address ? <p>{header.address}</p> : null}
            {header.phone ? <p>電話 {header.phone}</p> : null}
            {header.license_number ? <p>古物商許可 {header.license_number}</p> : null}
          </section>
        ) : null}
      </main>
    </div>
  )
}
