import type { Metadata } from 'next'
import { LabelsScreen, type LabelItem } from '@/components/pos/labels-screen'

export const metadata: Metadata = {
  title: 'ラベルの試し印刷',
  robots: { index: false, follow: false },
}

/**
 * ラベルプリンタの試し印刷（ログイン不要）。
 * 見本の在庫だけを出す。DB は読まないので、実際の在庫・価格は出ない。
 * 在庫ラベル（/pos/stock/labels）と同じ部品で刷るので、ここで合えば本番のラベルも同じ寸法で出る。
 * バーコードの番号は在庫と同じ形（S + 数字 8 桁）で、実在しない番号にしている。
 */
const SAMPLE_ITEMS: LabelItem[] = [
  { id: 'sample-1', name: '見本カード ピカチュウex', model_number: 'SV0 001/100 SAR', condition_rank: 'A', psa_cert_number: null, barcode: 'S99999901', sale_price: 12800, quantity: 1 },
  { id: 'sample-2', name: '見本カード 名前が長いときに 2 行目で切れるかを確かめるための商品', model_number: 'SV0 002/100 UR', condition_rank: 'B', psa_cert_number: null, barcode: 'S99999902', sale_price: 1234560, quantity: 1 },
  { id: 'sample-3', name: '見本カード PSA10', model_number: 'SV0 003/100', condition_rank: null, psa_cert_number: '12345678', barcode: 'S99999903', sale_price: 98000, quantity: 1 },
]

export default function LabelTestPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <LabelsScreen items={SAMPLE_ITEMS} loadError={null} selected={false} q="" max={SAMPLE_ITEMS.length + 1} trial />
    </div>
  )
}
