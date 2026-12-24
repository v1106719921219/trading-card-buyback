/**
 * レシートプリンタ（Epson TM-m30III-H 等、ePOS-Print 対応機種）への受付票の印刷。
 * docs/pos/design.md 9 章・11 章。プリンタは店の Wi-Fi 上にあり、iPad から直接 HTTPS で印刷命令を送る
 * （サーバーは経由しない）。証明書をプリンタに入れる作業は別途必要（9 章の注意点）。
 *
 * 受付票はテキスト、買取明細書は日本語の画像として組み立て、ブラウザから送信する。
 */

import { tenantOrigin } from '@/lib/tenant-slug'

export type PrintCommand =
  | { type: 'align'; value: 'left' | 'center' | 'right' }
  | { type: 'size'; width: number; height: number }
  | { type: 'text'; value: string }
  | { type: 'feed'; lines?: number }
  | { type: 'qr'; value: string }
  | { type: 'barcode'; value: string }
  | { type: 'image'; data: string; height: number }
  | { type: 'cut' }

/** XML の特殊文字をエスケープする */
export function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** コマンド列を ePOS-Print の XML（<epos-print> 要素の中身）に組み立てる */
export function commandsToEposBody(commands: PrintCommand[]): string {
  return commands
    .map((c) => {
      switch (c.type) {
        case 'align':
          return `<text align="${c.value}"/>`
        case 'size':
          return `<text width="${c.width}" height="${c.height}"/>`
        case 'text':
          return `<text>${escapeXml(c.value)}</text>`
        case 'feed':
          return c.lines && c.lines > 1 ? `<feed line="${c.lines}"/>` : `<feed/>`
        case 'barcode':
          return '<barcode type="code128" width="2" height="72" hri="below" align="center">{B' + escapeXml(c.value) + '</barcode>'
        case 'qr':
          return `<symbol type="qrcode_model_2" level="level_m" width="5">${escapeXml(c.value)}</symbol>`
        case 'image':
          return '<image width="384" height="' + c.height + '" color="color_1" mode="mono" align="center">' + c.data + '</image>'
        case 'cut':
          return `<cut type="feed"/>`
      }
    })
    .join('')
}

/** ePOS-Print の SOAP リクエスト本文（プリンタに送る HTTP ボディ全体） */
export function buildEposRequestXml(commands: PrintCommand[]): string {
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">` +
    `<s:Body>` +
    `<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">` +
    `<text lang="ja"/>` +
    commandsToEposBody(commands) +
    `</epos-print>` +
    `</s:Body>` +
    `</s:Envelope>`
  )
}

/** 設定の printer_address（IP かホスト名。ポート任意）から ePOS-Print のリクエスト URL を作る */
export function eposRequestUrl(printerAddress: string): string {
  const host = printerAddress.replace(/^https?:\/\//i, '').replace(/\/$/, '')
  return `https://${host}/cgi-bin/epos/service.cgi?devid=local_printer&timeout=10000`
}

export interface IntakeTicketInput {
  storeName: string
  orderNumber: string
  intakeNumber: string
  customerName: string
  itemNames: string[]
  createdAt: Date
}

/** 受付票（番号と客名、分かっている商品名だけ）のコマンド列を組み立てる */
export function buildIntakeTicketCommands(input: IntakeTicketInput): PrintCommand[] {
  const dt = input.createdAt
  const stamp = `${dt.getFullYear()}/${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
  const commands: PrintCommand[] = [
    { type: 'align', value: 'center' },
    { type: 'text', value: `${input.storeName}\n` },
    { type: 'text', value: '買取受付票\n' },
    { type: 'size', width: 3, height: 3 },
    { type: 'text', value: `${input.intakeNumber}\n` },
    { type: 'size', width: 1, height: 1 },
    { type: 'align', value: 'left' },
    { type: 'text', value: `受付番号 ${input.orderNumber}\n` },
    { type: 'text', value: `${input.customerName} 様\n` },
    { type: 'text', value: `${stamp} 受付\n` },
  ]
  if (input.itemNames.length > 0) {
    commands.push({ type: 'text', value: '--------------------------------\n' })
    for (const name of input.itemNames) commands.push({ type: 'text', value: `${name}\n` })
  }
  commands.push(
    { type: 'text', value: '--------------------------------\n' },
    { type: 'align', value: 'center' },
    { type: 'text', value: 'この票は査定が終わるまでお持ちください\n' },
    { type: 'feed', lines: 3 },
    { type: 'cut' }
  )
  return commands
}

export type PrintResult = { ok: true } | { ok: false; error: string }

/** 受付票を実際にプリンタへ送る（ブラウザ側で呼ぶ。失敗しても受付自体は取り消さない） */
export async function sendIntakeTicket(printerAddress: string, input: IntakeTicketInput): Promise<PrintResult> {
  return sendCommands(printerAddress, buildIntakeTicketCommands(input), false)
}

async function sendCommands(printerAddress: string, commands: PrintCommand[], requireAck: boolean): Promise<PrintResult> {
  const body = buildEposRequestXml(commands)
  try {
    const res = await fetch(eposRequestUrl(printerAddress), {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""' },
      body,
      signal: requireAck ? AbortSignal.timeout(15_000) : undefined,
    })
    if (!res.ok) return { ok: false, error: `プリンタが応答しませんでした（${res.status}）` }
    const text = await res.text()
    if (/success="false"/.test(text)) return { ok: false, error: 'プリンタが印刷できませんでした（用紙切れ等を確認してください）' }
    if (requireAck) {
      const xml = new DOMParser().parseFromString(text, 'application/xml')
      const response = xml.getElementsByTagNameNS('*', 'response')[0]
      if (xml.querySelector('parsererror') || response?.getAttribute('success') !== 'true') {
        return { ok: false, error: '印刷結果を確認できません。用紙とプリンタの状態をご確認ください' }
      }
    }
    return { ok: true }
  } catch {
    return { ok: false, error: 'プリンタに接続できませんでした。IP アドレスと Wi-Fi を確認してください' }
  }
}

export type TicketCopies = 'both' | 'customer' | 'store'

/** お客様用では受付番号・店名・日時だけを参照する。 */
export type WaitingTicket = {
  storeName: string
  intakeNumber: string
  createdAt: string
  reprint?: boolean
}

export type WaitingTicketPair = WaitingTicket & { customerName: string; orderId?: string; orderNumber?: string }

function waitingHeader(ticket: WaitingTicket, copy: 'customer' | 'store'): PrintCommand[] {
  const stamp = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(ticket.createdAt))
  const commands: PrintCommand[] = [
    { type: 'align', value: 'center' },
    { type: 'size', width: 2, height: 2 },
    { type: 'text', value: copy === 'store' ? '【店舗保管用】\n' : '【お客様用】\n' },
    { type: 'size', width: 1, height: 1 },
    { type: 'text', value: ticket.storeName + '\n' },
    { type: 'text', value: '買取お待ち番号\n' },
    { type: 'feed' },
    { type: 'size', width: 4, height: 4 },
    { type: 'text', value: ticket.intakeNumber + '\n' },
    { type: 'size', width: 1, height: 1 },
    { type: 'feed' },
    { type: 'text', value: stamp + ' 受付\n' },
  ]
  if (ticket.reprint) commands.push({ type: 'text', value: '（再発行）\n' })
  return commands
}

export function buildWaitingTicketCommands(ticket: WaitingTicket): PrintCommand[] {
  const commands = waitingHeader(ticket, 'customer')
  commands.push(
    { type: 'feed' },
    { type: 'text', value: 'この券をお持ちください。\n' },
    { type: 'text', value: '番号をお呼びしたら\n' },
    { type: 'text', value: '買取カウンターまでどうぞ。\n' },
    { type: 'feed', lines: 2 },
    { type: 'cut' },
  )
  return commands
}

function buildStoreCopy(ticket: WaitingTicketPair): PrintCommand[] {
  // 12文字のCODE128-Bなら、左右の余白を含めて58mm紙の384ドットにも収まる。
  const parts = /^ST-(\d{8})-(\d{3})$/.exec(ticket.orderNumber ?? '')
  const barcode = ticket.orderId && parts ? 'Y' + parts[1] + parts[2] :
    !ticket.orderId && ticket.intakeNumber === '000' ? 'Y00000000000' : null
  // お客様の入力から改行・制御文字を取り除き、氏名欄の外に印字させない。
  const name = ticket.customerName.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim()
  return [
    ...waitingHeader(ticket, 'store'),
    { type: 'text', value: '商品と一緒に保管してください\n' },
    { type: 'feed' },
    { type: 'align', value: 'left' },
    { type: 'text', value: 'お客様氏名\n' },
    { type: 'text', value: name ? name + ' 様\n' : '________________________ 様\n' },
    { type: 'feed', lines: 2 },
    { type: 'text', value: '商品点数  ______________ 点\n' },
    { type: 'feed' },
    { type: 'text', value: '備考\n' },
    { type: 'feed', lines: 2 },
    { type: 'text', value: '____________________________\n' },
    { type: 'feed', lines: 2 },
    { type: 'text', value: '____________________________\n' },
    { type: 'feed' },
    { type: 'align', value: 'center' },
    { type: 'text', value: ticket.orderId ? '受付を開く（スタッフ専用）\n' : 'テスト：買取受付を開く\n' },
    { type: 'feed' },
    { type: 'qr', value: tenantOrigin('yamaguchi-cardshop') + '/pos/buy' + (ticket.orderId ? '/' + ticket.orderId : '') },
    { type: 'feed' },
    ...(barcode ? [
      { type: 'text', value: 'スキャナーで査定開始\n' },
      { type: 'feed' },
      { type: 'barcode', value: barcode },
      { type: 'feed' },
    ] as PrintCommand[] : []),
    { type: 'text', value: '【店舗保管用】お渡し禁止\n' },
    { type: 'feed', lines: 2 },
    { type: 'cut' },
  ]
}

/** 2枚を1回の送信にまとめ、別の受付が間に入らないよう各票の末尾でカットする。 */
export function buildWaitingPrintJob(ticket: WaitingTicketPair, copies: TicketCopies): PrintCommand[] {
  if (copies === 'customer') return buildWaitingTicketCommands(ticket)
  if (copies === 'store') return buildStoreCopy(ticket)
  return [...buildWaitingTicketCommands(ticket), ...buildStoreCopy(ticket)]
}

// 印字・紙送り・カットを含まない通信確認。失敗しても受付の発行権は消費しない。
export function checkWaitingPrinter(address: string) {
  return sendCommands(address, [], true)
}

export function defaultTicketDevice(userAgent: string, platform: string, touches: number) {
  return /iPad/i.test(userAgent) || (touches > 1 && (/Macintosh/.test(userAgent) || platform === 'MacIntel'))
}

export async function sendWaitingTicket(address: string, ticket: WaitingTicketPair, copies: TicketCopies): Promise<PrintResult> {
  return sendCommands(address, buildWaitingPrintJob(ticket, copies), true)
}

// 支払いを記録したタブだけで、完了画面を開いた直後の1回に限定する。
const receiptKey = 'pos:paid-receipt'
export function queueReceipt(id: string, amount: number) {
  try { sessionStorage.setItem(receiptKey, JSON.stringify({ id, amount, at: Date.now() })) } catch { /* 手動印刷可 */ }
}

export function takeReceipt(id: string, amount: number) {
  try {
    const job = JSON.parse(sessionStorage.getItem(receiptKey) ?? 'null')
    if (!job || job.id !== id) return false
    sessionStorage.removeItem(receiptKey)
    const age = Date.now() - job.at
    return job.amount === amount && age >= 0 && age < 120000
  } catch { return false }
}

type PaidReceipt = {
  store: import('./pos-buyback').StoreHeader
  customerName?: string
  transfer?: boolean
  appraisalOnly?: boolean
  paidAtJst: string
  orderNumber: string
  intakeNumber: string
  items: { product_name: string; condition_rank?: string | null; quantity: number; unit_price: number }[]
  amount: number
  reprint: boolean
}

export function buildPaidReceipt(input: PaidReceipt): PrintCommand[] {
  const { store, items, amount, appraisalOnly } = input
  if (appraisalOnly && (!Number.isSafeInteger(amount) || amount < 0 || input.transfer || !items.length ||
      items.some(i => !Number.isSafeInteger(i.unit_price) || i.unit_price < 0 || !Number.isSafeInteger(i.quantity) || i.quantity <= 0) ||
      items.reduce((n, i) => n + i.quantity * i.unit_price, 0) !== amount)) {
    throw new Error('査定明細をご確認ください')
  }
  const commands: PrintCommand[] = [{ type: 'align', value: 'center' }, { type: 'size', width: 1, height: 1 }]
  const yen = (n: number) => n.toLocaleString('ja-JP') + '円'
  const rule = '--------------------------------'
  function line(value: string) {
    let buffer = '', width = 0
    for (const char of value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim()) {
      const columns = char.codePointAt(0)! < 128 ? 1 : 2
      if (width + columns > 32) { buffer += '\n'; width = 0 }
      buffer += char
      width += columns
    }
    if (buffer) commands.push({ type: 'text', value: buffer + '\n' })
  }
  line(store.store_name)
  if (store.invoice) line('登録番号 ' + store.invoice)
  if (store.address) line(store.address)
  if (store.phone) line('TEL ' + store.phone)
  if (store.license_number) line('古物商許可番号 ' + store.license_number)
  commands.push({ type: 'size', width: 2, height: 2 })
  line(appraisalOnly ? '買取査定明細書' : amount === 0 ? 'お引き取り明細書' : '買取明細書')
  commands.push({ type: 'size', width: 1, height: 1 })
  line(input.reprint ? 'お客様控え（再発行）' : 'お客様控え')
  if (input.customerName) line(input.customerName + ' 様')
  line((appraisalOnly ? '発行 ' : input.transfer ? '振込日 ' : '') + input.paidAtJst + '  受付 ' + input.intakeNumber)
  line('取引番号 ' + input.orderNumber)
  commands.push({ type: 'align', value: 'left' })
  line(rule)
  let subtotal = 0, count = 0
  for (const item of items) {
    const value = item.unit_price * item.quantity
    line(item.product_name + (item.condition_rank ? '（' + item.condition_rank + '）' : ''))
    commands.push({ type: 'align', value: 'right' })
    line(item.quantity + '点 × ' + yen(item.unit_price) + ' = ' + yen(value))
    commands.push({ type: 'align', value: 'left' })
    subtotal += value
    count += item.quantity
  }
  line(rule)
  commands.push({ type: 'align', value: 'right' })
  if (subtotal !== amount) line('調整額 ' + yen(amount - subtotal))
  line((appraisalOnly ? '査定合計  ' : amount === 0 ? 'お引き取り合計  ' : input.transfer ? '銀行振込合計  ' : '現金お支払い合計  ') + count + '点')
  commands.push({ type: 'size', width: 2, height: 2 })
  line(yen(amount))
  commands.push({ type: 'size', width: 1, height: 1 }, { type: 'align', value: 'left' }, { type: 'feed' })
  if (appraisalOnly) {
    line('査定額のご案内です。取引は未成立です。')
    if (!amount) line('お支払いはありません。')
    line('ご希望の際はこの紙をお持ちください。')
  } else {
    if (!amount) line('0円でお引き取りしました。現金のお渡しはありません。')
    line(store.notes)
  }
  commands.push({ type: 'feed', lines: 2 }, { type: 'cut' })
  return commands
}

export async function sendPaidReceipt(address: string, input: PaidReceipt) {
  const commands = buildPaidReceipt(input)
  let receipt = commands
  try { receipt = japaneseReceipt(commands) } catch { /* 描画できない場合だけ送信前に日本語テキストへ戻す */ }
  return sendCommands(address, receipt, true)
}

// 明細書だけを端末の日本語フォントで描画。白黒1ビット、上位ビットが左端。
export function japaneseReceipt(commands: PrintCommand[]): PrintCommand[] {
  const canvas = document.createElement('canvas')
  canvas.lang = 'ja'
  canvas.width = 384
  canvas.height = 600
  const ctx = canvas.getContext('2d', { willReadFrequently:true })
  if (!ctx) return commands
  const output: PrintCommand[] = []
  let top = 0, size = 23
  let align: 'left' | 'center' | 'right' = 'left'
  const flush = () => {
    if (!top) return
    const pixels = ctx.getImageData(0,0,384,top).data
    const bytes = new Uint8Array(48 * top)
    for (let i = 0; i < top * 384; i++) {
      if (pixels[i*4+3] >= 112) bytes[i >> 3] |= 128 >> (i & 7)
    }
    output.push({ type:'image', height:top, data:btoa(String.fromCharCode(...bytes)) })
    ctx.clearRect(0,0,384,top)
    top = 0
  }
  for (const cmd of commands) {
    if (cmd.type === 'align') align = cmd.value
    else if (cmd.type === 'size') size = cmd.height > 1 ? 36 : 23
    else if (cmd.type === 'text') {
      ctx.font = '500 ' + size + 'px "Hiragino Sans", "Yu Gothic", "Noto Sans JP", sans-serif'
      ctx.textBaseline = 'middle'
      ctx.textAlign = align
      const height = size + 9
      for (const line of cmd.value.trimEnd().split('\n')) {
        if (top + height > canvas.height) flush()
        ctx.fillText(line, align === 'left' ? 2 : align === 'right' ? 382 : 192, top + height / 2, 380)
        top += height
      }
    } else { flush(); output.push(cmd) }
  }
  flush()
  return output
}
