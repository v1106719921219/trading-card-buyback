export function LineIntakeTerms({ corporate = false, viaLine = false }: { corporate?: boolean; viaLine?: boolean }) {
  return (
    <div className="space-y-1 rounded-lg bg-zinc-50 px-3 py-2.5 text-sm leading-relaxed text-zinc-700">
      <p className="font-semibold">お申し込みにあたって</p>
      <p>発送先が千葉の場合、別法人の千葉が買取・振込を担当します。発送は<strong>ヤマト運輸限定</strong>です。</p>
      <p>{viaLine ? 'LINEで送信' : '申込を確定'}すると、千葉が担当する場合に、買取・本人確認・振込のため、申込情報（氏名・住所・連絡先・LINE ID・商品明細など）、振込先、本人確認結果{corporate && '、法人情報・登記簿画像（登録済みのものを含む）'}を同法人に提供することに同意したものとします。</p>
    </div>
  )
}
