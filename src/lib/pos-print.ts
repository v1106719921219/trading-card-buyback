/**
 * レシートプリンタ（Epson TM-m30III-H 等、ePOS-Print 対応機種）への受付票の印刷。
 * docs/pos/design.md 9 章・11 章。プリンタは店の Wi-Fi 上にあり、iPad から直接 HTTPS で印刷命令を送る
 * （サーバーは経由しない）。証明書をプリンタに入れる作業は別途必要（9 章の注意点）。
 *
 * この層は DB にも DOM にも依存しない純粋な組み立てだけを持つ。実際に送る処理は呼び出し側（画面）で行う。
 */

export type PrintCommand =
  | { type: 'align'; value: 'left' | 'center' | 'right' }
  | { type: 'size'; width: number; height: number }
  | { type: 'text'; value: string }
  | { type: 'feed'; lines?: number }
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

/** お客様が持つ番号札。氏名・商品・注文番号はプリンタに渡さない。 */
export type WaitingTicket = {
  storeName: string
  intakeNumber: string
  createdAt: string
  reprint?: boolean
}

export function buildWaitingTicketCommands(ticket: WaitingTicket): PrintCommand[] {
  const stamp = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(ticket.createdAt))
  const commands: PrintCommand[] = [
    { type: 'align', value: 'center' },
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

export async function sendWaitingTicket(address: string, ticket: WaitingTicket): Promise<PrintResult> {
  return sendCommands(address, buildWaitingTicketCommands(ticket), true)
}
