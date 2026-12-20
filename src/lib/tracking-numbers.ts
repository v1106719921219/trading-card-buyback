export const trackingRows = (value: string) => value.split(/[\r\n,，、;；\t]+/).map(s => s.trim()).filter(Boolean)

function normalize(raw: string) {
  return raw.normalize('NFKC').replace(/[‐‑‒–—―ー−\s-]/g, '').toUpperCase()
}

export function mergeTracking(existing: string | null, input: string) {
  if (typeof input !== 'string' || input.length > 16000) return { error: '追跡番号の入力内容をご確認ください。' }
  const rows = trackingRows(input)
  if (!rows.length) return { error: '追跡番号を入力してください。' }
  const original = trackingRows(existing ?? '')
  const seen = new Set(original.map(normalize))
  const added: string[] = []
  for (const [index, row] of rows.entries()) {
    const number = normalize(row)
    if (!/^(?:[0-9]{10,14}|[A-Z]{2}[0-9]{9}[A-Z]{2})$/.test(number)) {
      return { error: (index + 1) + '件目の追跡番号をご確認ください。荷物ごとに欄を分けてください。' }
    }
    if (seen.has(number)) return { error: (index + 1) + '件目の追跡番号が重複しています。' }
    seen.add(number)
    added.push(number)
  }
  return { value: [...original, ...added].join('\n'), count: added.length }
}
