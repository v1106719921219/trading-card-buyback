import 'server-only'
import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import { getFont } from '@/lib/pdf'
import { formatDateTimeJst, formatYen, type AgreementSnapshot, type StoreHeader } from '@/lib/pos-buyback'

/**
 * 店頭買取の帳票（docs/pos/design.md 8 章）。
 * - 申込書兼受領書: A4。店が保管する（紙は出さない）。警察照会・再発行のための保存形式。
 * - 買取明細書: 80mm 幅の縦長。客に渡す。段階 1 では画面表示と PDF、プリンタ送信は機材決定後。
 * どちらも帳票の形は後で再検討する約束（客用を A4 にする可能性あり）なので、レイアウトは独立させておく。
 */

const FONT = 'NotoSansJP'

async function withFont(doc: jsPDF) {
  const font = await getFont()
  doc.addFileToVFS('NotoSansJP-Regular.ttf', font)
  doc.addFont('NotoSansJP-Regular.ttf', FONT, 'normal')
  doc.addFont('NotoSansJP-Regular.ttf', FONT, 'bold')
  doc.setFont(FONT)
}

/** 申込書兼誓約書兼受領書（A4）。署名画像を末尾に入れる */
export async function generateAgreementPdf(
  snapshot: AgreementSnapshot,
  signaturePngBase64: string,
  signedAtIso: string,
  guardianSignaturePngBase64: string | null = null
): Promise<Buffer> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  await withFont(doc)
  const w = doc.internal.pageSize.getWidth()
  const left = 16
  const right = w - 16
  let y = 18

  doc.setFontSize(16)
  doc.setFont(FONT, 'bold')
  doc.text(snapshot.title, w / 2, y, { align: 'center' })
  doc.setFont(FONT, 'normal')
  doc.setFontSize(9)
  y += 7
  doc.text(`受付番号: ${snapshot.intake_number}（${snapshot.order_number}）`, left, y)
  doc.text(`署名日時: ${formatDateTimeJst(signedAtIso)}`, right, y, { align: 'right' })
  y += 8

  // 買受人（店）
  doc.setFontSize(10)
  doc.setFont(FONT, 'bold')
  doc.text('買受人', left, y)
  doc.setFont(FONT, 'normal')
  y += 5
  doc.setFontSize(9)
  const storeLines = [
    snapshot.store.store_name,
    snapshot.store.invoice ? '登録番号 ' + snapshot.store.invoice : '',
    snapshot.store.address,
    snapshot.store.phone ? `TEL ${snapshot.store.phone}` : '',
    snapshot.store.license_number ? `古物商許可番号 ${snapshot.store.license_number}` : '',
  ].filter(Boolean)
  doc.text(storeLines, left, y)
  y += storeLines.length * 4.5 + 4

  // 売渡人（客）
  doc.setFontSize(10)
  doc.setFont(FONT, 'bold')
  doc.text('お客様情報', left, y)
  doc.setFont(FONT, 'normal')
  y += 2
  autoTable(doc, {
    startY: y,
    margin: { left, right: 16 },
    theme: 'grid',
    styles: { font: FONT, fontSize: 9, cellPadding: 1.5 },
    headStyles: { font: FONT, fillColor: [240, 240, 240], textColor: 20 },
    columnStyles: { 0: { cellWidth: 30, fillColor: [248, 248, 248] } },
    body: [
      ['氏名', snapshot.customer.name],
      ['住所', snapshot.customer.address],
      ['生年月日・年齢', `${snapshot.customer.birth_date}（${snapshot.customer.age} 歳）`],
      ['職業', snapshot.customer.occupation],
      ['本人確認', snapshot.identity.label],
    ],
  })
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6

  // 保護者（売渡人が 18 歳未満のとき）
  if (snapshot.guardian) {
    doc.setFontSize(10)
    doc.setFont(FONT, 'bold')
    doc.text('保護者（親権者等）', left, y)
    doc.setFont(FONT, 'normal')
    y += 2
    autoTable(doc, {
      startY: y,
      margin: { left, right: 16 },
      theme: 'grid',
      styles: { font: FONT, fontSize: 9, cellPadding: 1.5 },
      columnStyles: { 0: { cellWidth: 30, fillColor: [248, 248, 248] } },
      body: [
        ['氏名', snapshot.guardian.name],
        ['続柄', snapshot.guardian.relation_label],
        ['本人確認', snapshot.guardian.document_label ?? '（書類の提示なし）'],
      ],
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6
  }

  // 明細
  doc.setFontSize(10)
  doc.setFont(FONT, 'bold')
  doc.text('買取商品明細', left, y)
  doc.setFont(FONT, 'normal')
  y += 2
  autoTable(doc, {
    startY: y,
    margin: { left, right: 16 },
    theme: 'grid',
    styles: { font: FONT, fontSize: 8.5, cellPadding: 1.5 },
    headStyles: { font: FONT, fillColor: [240, 240, 240], textColor: 20 },
    head: [['品名', '状態', '数量', '単価', '金額']],
    body: snapshot.items.map((i) => [
      i.reason ? `${i.name}\n減額理由: ${i.reason}` : i.name,
      i.rank ?? '',
      String(i.quantity),
      formatYen(i.unit_price),
      formatYen(i.amount),
    ]),
    foot: [['合計', '', String(snapshot.count), '', formatYen(snapshot.total)]],
    footStyles: { font: FONT, fillColor: [250, 250, 250], textColor: 20, fontStyle: 'bold' },
    columnStyles: { 1: { cellWidth: 14, halign: 'center' }, 2: { cellWidth: 14, halign: 'right' }, 3: { cellWidth: 26, halign: 'right' }, 4: { cellWidth: 28, halign: 'right' } },
  })
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 7

  // 誓約
  const ensureSpace = (needed: number) => {
    if (y + needed > doc.internal.pageSize.getHeight() - 16) {
      doc.addPage()
      y = 18
    }
  }
  ensureSpace(40)
  doc.setFontSize(10)
  doc.setFont(FONT, 'bold')
  doc.text('ご確認事項', left, y)
  doc.setFont(FONT, 'normal')
  doc.setFontSize(8.5)
  y += 5
  snapshot.pledges.forEach((p, i) => {
    const lines = doc.splitTextToSize(`${i + 1}. ${p}`, right - left)
    ensureSpace(lines.length * 4 + 2)
    doc.text(lines, left, y)
    y += lines.length * 4 + 1
  })
  y += 3
  ensureSpace(20)
  doc.setFontSize(10)
  doc.setFont(FONT, 'bold')
  doc.text('個人情報の利用目的', left, y)
  doc.setFont(FONT, 'normal')
  doc.setFontSize(8.5)
  y += 5
  const privacyLines = doc.splitTextToSize(snapshot.privacy, right - left)
  doc.text(privacyLines, left, y)
  y += privacyLines.length * 4 + 6

  // 署名
  ensureSpace(45)
  doc.setFontSize(9)
  doc.text(snapshot.payment_method === 'no_payment' ? '上記の商品を無償で店舗に譲り渡すことに同意します。代金の支払いはありません。' : snapshot.payment_method === 'bank_transfer' ? '上記の内容と本人名義の指定口座への銀行振込に同意し、売却を申し込みます。' : '上記の内容に同意し、売却を申し込むとともに、買取代金を現金で受領しました。', left, y)
  y += 6
  doc.text('お客様ご署名', left, y + 4)
  doc.setDrawColor(120)
  doc.rect(left + 26, y - 2, 80, 28)
  try {
    doc.addImage(`data:image/png;base64,${signaturePngBase64}`, 'PNG', left + 27, y - 1, 78, 26)
  } catch {
    doc.text('（署名画像を読み込めませんでした）', left + 30, y + 12)
  }
  doc.text(`立会: ${snapshot.witnessed_by_name}`, right, y + 4, { align: 'right' })
  doc.text(`署名日時: ${formatDateTimeJst(signedAtIso)}`, right, y + 10, { align: 'right' })
  y += 34

  // 保護者の同意署名
  if (snapshot.guardian) {
    ensureSpace(45)
    doc.setFontSize(8.5)
    const consentLines = doc.splitTextToSize(snapshot.guardian.consent, right - left)
    doc.text(consentLines, left, y)
    y += consentLines.length * 4 + 2
    doc.setFontSize(9)
    doc.text('保護者 署名', left, y + 4)
    doc.rect(left + 26, y - 2, 80, 28)
    if (guardianSignaturePngBase64) {
      try {
        doc.addImage(`data:image/png;base64,${guardianSignaturePngBase64}`, 'PNG', left + 27, y - 1, 78, 26)
      } catch {
        if (snapshot.guardian_identity_id) throw new Error('保護者署名の印字に失敗しました')
        doc.text('（署名画像を読み込めませんでした）', left + 30, y + 12)
      }
    } else {
      doc.text('（署名画像なし）', left + 30, y + 12)
    }
    doc.text(`${snapshot.guardian.relation_label}: ${snapshot.guardian.name}`, right, y + 4, { align: 'right' })
    y += 34
  }
  doc.setFontSize(7.5)
  doc.setTextColor(110)
  doc.text(`様式 ${snapshot.template_version}`, left, y)

  return Buffer.from(doc.output('arraybuffer'))
}

export interface ReceiptData {
  store: StoreHeader
  customerName?: string
  transfer?: boolean
  paidOn?: string
  orderNumber: string
  intakeNumber: string
  paidAt: string
  staffName: string
  identityLabel: string
  items: { name: string; quantity: number; unit_price: number; amount: number; rank: string | null }[]
  count: number
  total: number
}

/** 買取明細書（80mm 幅）。長さは明細数に応じて伸ばす */
export async function generateReceiptPdf(data: ReceiptData): Promise<Buffer> {
  const width = 80
  const margin = 4
  const inner = width - margin * 2
  const doc = new jsPDF({ unit: 'mm', format: [width, 120] })
  await withFont(doc)
  type Row = { left: string; right?: string; size: number; height: number; center?: boolean; rule?: boolean }
  const rows: Row[] = []
  function text(value: string, size = 9, center = false, right?: string) {
    doc.setFontSize(size)
    if (right && doc.getTextWidth(value + '  ' + right) > inner) {
      text(value, size)
      value = ' '
    }
    const lines: string[] = doc.splitTextToSize(value, inner)
    for (const left of lines) rows.push({ left, size, center, right, height: size * 0.48 + 0.4 })
  }
  function rule() { rows.push({ left: '', size: 0, height: 3, rule: true }) }
  text(data.store.store_name, 12, true)
  if (data.store.address) text(data.store.address, 8, true)
  if (data.store.phone) text('TEL ' + data.store.phone, 8, true)
  if (data.store.license_number) text('古物商許可番号 ' + data.store.license_number, 8, true)
  if (data.store.invoice) text('登録番号 ' + data.store.invoice, 9, true)
  rule()
  text(data.total === 0 ? 'お引き取り明細書' : '買取明細書', 13, true)
  if (data.customerName) text(data.customerName + ' 様', 11)
  text(data.transfer && data.paidOn ? '振込日 ' + data.paidOn.replaceAll('-', '/') : '日時 ' + formatDateTimeJst(data.paidAt))
  text('取引番号 ' + data.orderNumber + '（受付 ' + data.intakeNumber + '）', 8)
  if (data.staffName) text('担当 ' + data.staffName, 8)
  rule()
  let subtotal = 0
  for (const item of data.items) {
    text(item.name + (item.rank ? '（' + item.rank + '）' : ''))
    text(item.quantity + '点 × ' + formatYen(item.unit_price), 9, false, formatYen(item.amount))
    subtotal += item.amount
  }
  rule()
  if (subtotal !== data.total) text('調整額', 9, false, formatYen(data.total - subtotal))
  text('合計 ' + data.count + '点', 12, false, formatYen(data.total))
  text('支払方法　' + (data.total === 0 ? '0円引取・お支払いなし' : data.transfer ? '銀行振込' : '現金'), 10)
  text('本人確認 済（' + data.identityLabel + '）', 8)
  rule()
  text(data.store.notes, 8)
  text('店頭買取はクーリングオフの対象外です。', 8)

  // 長い商品名や多数の明細も収まるよう、折り返し後の行高で用紙を分割する。
  let start = 0
  doc.deletePage(1)
  while (start < rows.length) {
    let end = start, height = 10
    while (end < rows.length && height + rows[end].height < 450) height += rows[end++].height
    doc.addPage([width, Math.max(85, height)], 'portrait')
    doc.setFont(FONT, 'normal')
    doc.setLineWidth(0.06)
    let y = 4
    for (const row of rows.slice(start, end)) {
      y += row.height
      if (row.rule) { doc.line(margin, y - 1, width - margin, y - 1); continue }
      doc.setFontSize(row.size)
      const renderingMode = 'fillThenStroke' as const
      doc.text(row.left, row.center ? width / 2 : margin, y - 1, { align: row.center ? 'center' : 'left', renderingMode })
      if (row.right) doc.text(row.right, width - margin, y - 1, { align: 'right', renderingMode })
    }
    start = end
  }
  return Buffer.from(doc.output('arraybuffer'))
}
