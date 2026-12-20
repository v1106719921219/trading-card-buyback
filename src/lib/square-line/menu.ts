import 'server-only'
import { reference, type Branch } from './estimate'
import { editLink, intakeLink } from './intake'

const uri = (label: string, uri: string) => ({ type: 'uri' as const, label, uri })

export type Menu =
  | { stage: 'estimate' }
  | { stage: 'pending'; editUrl?: string }
  | { stage: 'review'; order: string }
  | { stage: 'approved'; order: string; place: Branch; editUrl?: string }

export function lineMessages(id: string, pages: string[], menu?: Menu) {
  const messages = pages.map(text => ({ type: 'text' as const, text }))
  if (!menu) return messages

  const title = 'order' in menu ? '注文番号 ' + menu.order : '受付番号 ' + reference(id)
  const actions = []
  let text: string
  if (menu.stage === 'estimate') {
    text = '申込画面で商品・数量を変更できます。お客様情報を確認し、申込を確定してください。'
    actions.push(uri('📋 内容を確認して申し込む', intakeLink(id)))
  } else if (menu.stage === 'review') {
    text = '変更申請を確認中です。スタッフからのご案内まで発送をお待ちください。'
  } else {
    actions.push(uri('📋 申込内容を確認・変更する', menu.editUrl ?? editLink(id)))
    if (menu.stage === 'approved') {
      const db = menu.place === 'chiba' ? 'chiba' : 'tokyo'
      actions.push(uri('🚚 追跡番号を登録する',
        'https://liff.line.me/2011335597-TeRNC7Jm?view=track&shipment=' + encodeURIComponent(db + '-' + menu.order)))
      text = '発送前の変更には再承認が必要です。発送後は荷物ごとに追跡番号をご登録ください。'
    } else {
      text = 'スタッフの承認前は、商品や数量を変更できます。発送はまだお待ちください。'
    }
  }
  actions.push(uri('💬 スタッフに相談する',
    'https://line.me/R/oaMessage/%40215txiig/?' + encodeURIComponent(title + ' について相談です。')))

  // LINE accepts five messages per request. Keep all five detail pages in one delivery.
  if (messages.length === 5) {
    return [...messages.slice(0, 4), { ...messages[4], quickReply: {
      items: actions.map(action => ({ type: 'action' as const, action })),
    } }]
  }
  return [...messages, {
    type: 'template' as const, altText: title + '｜' + actions.map(a => a.label).join('・'),
    template: { type: 'buttons' as const, title, text, actions },
  }]
}
