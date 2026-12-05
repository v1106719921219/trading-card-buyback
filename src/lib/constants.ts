import { OrderStatus, ReturnStatus, BuybackType, InspectionStatus } from '@/types/database'

// 公式LINE友だち追加URL（Webからの申込はすべてLINE経由に統一）
export const OFFICIAL_LINE_URL = 'https://lin.ee/UlPHTOoU'

// 公式LINEのベーシックID（連携用の定型文送信リンクに使用）
export const OFFICIAL_LINE_BASIC_ID = '@215txiig'

export const ORDER_STATUSES: OrderStatus[] = [
  '承認待ち',
  '申込',
  '発送済',
  '検品完了',
  '振込済',
  '振込確認済',
  '精算済',
  'キャンセル',
]

// Valid status transitions (from -> allowed to statuses)
export const STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  '承認待ち': ['申込', 'キャンセル'],
  '申込': ['発送済', 'キャンセル'],
  '発送済': ['検品完了', 'キャンセル'],
  '検品完了': ['振込済', 'キャンセル'],
  '振込済': ['振込確認済'],
  '振込確認済': [],
  '精算済': [],
  'キャンセル': [],
}

export const STATUS_COLORS: Record<OrderStatus, string> = {
  '承認待ち': 'bg-purple-100 text-purple-800',
  '申込': 'bg-blue-100 text-blue-800',
  '発送済': 'bg-yellow-100 text-yellow-800',
  '検品完了': 'bg-green-100 text-green-800',
  '振込済': 'bg-orange-100 text-orange-800',
  '振込確認済': 'bg-gray-100 text-gray-800',
  '精算済': 'bg-teal-100 text-teal-800',
  'キャンセル': 'bg-red-100 text-red-800',
}

// ステータスを1つ前に戻す（admin/managerのみ）
export const STATUS_REVERT: Partial<Record<OrderStatus, OrderStatus>> = {
  '申込': '承認待ち',
  '発送済': '申込',
  '検品完了': '発送済',
  '振込済': '検品完了',
  '振込確認済': '振込済',
}

export const INSPECTION_STATUSES: InspectionStatus[] = ['問題あり']

export const INSPECTION_STATUS_COLORS: Record<InspectionStatus, string> = {
  '問題あり': 'bg-red-100 text-red-800',
}

export const RETURN_STATUSES: ReturnStatus[] = ['返送待ち', '返送済']

/** 検品の商品ごとの減額理由によく使う選択肢（複数選択可）。シングルとBOXで項目を分ける */
export const INSPECTION_REDUCTION_REASONS_SINGLE: string[] = [
  '凹み',
  '白かけ',
  '傷',
  '折れ',
  '汚れ',
  '反り',
  '状態相違（申告より状態が悪い）',
]

export const INSPECTION_REDUCTION_REASONS_BOX: string[] = [
  '潰れ',
  '穴あき',
  'シュリンク切れ',
  '汚れ',
  '状態相違（申告より状態が悪い）',
]

export const RETURN_STATUS_COLORS: Record<ReturnStatus, string> = {
  '返送待ち': 'bg-orange-100 text-orange-800',
  '返送済': 'bg-green-100 text-green-800',
}

export const BUYBACK_TYPE_LABELS: Record<BuybackType, string> = {
  ar_quality: 'AR美品',
  minimum_guarantee: '最低保証',
}

export const BUYBACK_TYPE_COLORS: Record<BuybackType, string> = {
  ar_quality: 'bg-purple-100 text-purple-800',
  minimum_guarantee: 'bg-teal-100 text-teal-800',
}

export const ROLE_LABELS: Record<string, string> = {
  admin: '管理者',
  manager: 'マネージャー',
  staff: 'スタッフ',
}

export const ITEMS_PER_PAGE = 20

export const PREFECTURES = [
  '北海道',
  '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県',
  '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県',
  '山梨県', '長野県',
  '岐阜県', '静岡県', '愛知県', '三重県',
  '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県',
  '鳥取県', '島根県', '岡山県', '広島県', '山口県',
  '徳島県', '香川県', '愛媛県', '高知県',
  '福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県',
  '沖縄県',
] as const

export type Prefecture = (typeof PREFECTURES)[number]

export const BANK_NAMES = [
  'みずほ銀行',
  '三菱UFJ銀行',
  '三井住友銀行',
  'りそな銀行',
  '埼玉りそな銀行',
  'PayPay銀行',
  'セブン銀行',
  'ソニー銀行',
  '楽天銀行',
  'ドコモSMTBネット銀行',
  'auじぶん銀行',
  'イオン銀行',
  'GMOあおぞらネット銀行',
  'UI銀行',
  'みんなの銀行',
  'SBI新生銀行',
  'あおぞら銀行',
  'きらぼし銀行',
  '横浜銀行',
  '千葉銀行',
  '静岡銀行',
  '福岡銀行',
  '西日本シティ銀行',
  '北洋銀行',
  '常陽銀行',
  '群馬銀行',
  '足利銀行',
  '武蔵野銀行',
  'スルガ銀行',
  '八十二銀行',
  '北陸銀行',
  '山口銀行',
  '広島銀行',
  '伊予銀行',
  '百十四銀行',
  '十八親和銀行',
  '肥後銀行',
  '鹿児島銀行',
  '琉球銀行',
  '沖縄銀行',
  '北海道銀行',
  '青森銀行',
  'みちのく銀行',
  '秋田銀行',
  '山形銀行',
  '岩手銀行',
  '東邦銀行',
  '七十七銀行',
  '第四北越銀行',
  '北國銀行',
  '福井銀行',
  '山梨中央銀行',
  '大垣共立銀行',
  '十六銀行',
  '清水銀行',
  '百五銀行',
  '三十三銀行',
  '滋賀銀行',
  '京都銀行',
  '関西みらい銀行',
  '池田泉州銀行',
  '南都銀行',
  '紀陽銀行',
  '山陰合同銀行',
  '中国銀行',
  '阿波銀行',
  '四国銀行',
  '大分銀行',
  '宮崎銀行',
  '佐賀銀行',
  'ゆうちょ銀行',
  '信用金庫',
  '労働金庫',
  'JAバンク',
] as const

// 配送日数テーブル: 発送元都道府県 → 事務所所在地キー → 日数
// CSVデータに基づく（事務所: 山口, 東京）
export const DELIVERY_DAYS_DEFAULT = 2

export const DELIVERY_DAYS: Record<string, Record<string, number>> = {
  '北海道':   { '山口': 2, '東京': 2 },
  '青森県':   { '山口': 2, '東京': 1 },
  '岩手県':   { '山口': 2, '東京': 1 },
  '宮城県':   { '山口': 2, '東京': 1 },
  '秋田県':   { '山口': 2, '東京': 1 },
  '山形県':   { '山口': 2, '東京': 1 },
  '福島県':   { '山口': 2, '東京': 1 },
  '茨城県':   { '山口': 2, '東京': 1 },
  '栃木県':   { '山口': 2, '東京': 1 },
  '群馬県':   { '山口': 2, '東京': 1 },
  '埼玉県':   { '山口': 2, '東京': 1 },
  '千葉県':   { '山口': 2, '東京': 1 },
  '東京都':   { '山口': 2, '東京': 1 },
  '神奈川県': { '山口': 2, '東京': 1 },
  '新潟県':   { '山口': 2, '東京': 1 },
  '富山県':   { '山口': 1, '東京': 1 },
  '石川県':   { '山口': 1, '東京': 1 },
  '福井県':   { '山口': 1, '東京': 1 },
  '山梨県':   { '山口': 2, '東京': 1 },
  '長野県':   { '山口': 1, '東京': 1 },
  '岐阜県':   { '山口': 1, '東京': 1 },
  '静岡県':   { '山口': 2, '東京': 1 },
  '愛知県':   { '山口': 1, '東京': 1 },
  '三重県':   { '山口': 1, '東京': 1 },
  '滋賀県':   { '山口': 1, '東京': 1 },
  '京都府':   { '山口': 1, '東京': 1 },
  '大阪府':   { '山口': 1, '東京': 1 },
  '兵庫県':   { '山口': 1, '東京': 1 },
  '奈良県':   { '山口': 1, '東京': 1 },
  '和歌山県': { '山口': 1, '東京': 1 },
  '鳥取県':   { '山口': 1, '東京': 2 },
  '島根県':   { '山口': 1, '東京': 2 },
  '岡山県':   { '山口': 1, '東京': 2 },
  '広島県':   { '山口': 1, '東京': 2 },
  '山口県':   { '山口': 1, '東京': 2 },
  '徳島県':   { '山口': 1, '東京': 2 },
  '香川県':   { '山口': 1, '東京': 2 },
  '愛媛県':   { '山口': 1, '東京': 2 },
  '高知県':   { '山口': 1, '東京': 2 },
  '福岡県':   { '山口': 1, '東京': 2 },
  '佐賀県':   { '山口': 1, '東京': 2 },
  '長崎県':   { '山口': 1, '東京': 2 },
  '熊本県':   { '山口': 1, '東京': 2 },
  '大分県':   { '山口': 1, '東京': 2 },
  '宮崎県':   { '山口': 1, '東京': 2 },
  '鹿児島県': { '山口': 1, '東京': 2 },
  '沖縄県':   { '山口': 2, '東京': 2 },
}

// 職業の選択肢（古物営業法の本人確認で必須入力。選択式にして手入力の手間・表記ゆれを減らす）
// 「その他」を選ぶとその場で自由入力してもらう
export const OCCUPATIONS = [
  '会社員',
  '公務員',
  '自営業',
  'パート・アルバイト',
  '学生',
  '主婦・主夫',
  '無職',
  'その他',
] as const

// 都道府県名から事務所キーを抽出（東京都→東京, 千葉県→千葉, 山口県→山口）
export function prefectureToOfficeKey(prefecture: string): string {
  return prefecture.replace(/[都道府県]$/, '')
}
