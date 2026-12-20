'use client'

import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { mergeTracking, trackingRows } from '@/lib/tracking-numbers'

type Props = {
  existing: string | null
  showSaved?: boolean
  status: string | null
  save: (value: string) => Promise<{ error?: string; tracking?: string }>
  onSaved: (value: string) => void
}

export function ParcelTracking({ existing, status, save, onSaved, showSaved = true }: Props) {
  const [rows, setRows] = useState([''])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const saved = trackingRows(existing ?? '')
  const first = status === '申込'
  const editable = first || status === '発送済'
  if (!editable && !saved.length) return null

  function update(values: string[]) {
    setRows(values)
    setError('')
    setNotice('')
  }

  async function submit() {
    if (busy) return
    const input = rows.join('\n')
    const merged = mergeTracking(existing, input)
    if (merged.error !== undefined) return setError(merged.error)
    setBusy(true)
    setError('')
    try {
      const result = await save(input)
      if (!result.tracking) return setError(result.error || '登録できませんでした。画面を更新してください。')
      setRows([''])
      setNotice(merged.count + '件の追跡番号を登録しました。')
      onSaved(result.tracking)
    } catch {
      setError('通信結果を確認できません。画面を更新して登録済みの番号をご確認ください。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3 rounded-lg border bg-muted/30 p-3 text-left text-sm">
      {showSaved && saved.length > 0 && <div>
        <p className="font-semibold">登録済みの追跡番号（{saved.length}口）</p>
        <ol className="mt-1 space-y-1">
          {saved.map((n, i) => <li key={i} className="flex gap-3">
            <span className="text-muted-foreground">{i + 1}口目</span>
            <span className="break-all font-mono">{n}</span>
          </li>)}
        </ol>
      </div>}
      {notice && <p role="status" className="text-green-800">{notice}</p>}
      {editable && <fieldset disabled={busy} className="min-w-0 space-y-2">
        <legend className="font-semibold">{first ? '発送後に追跡番号を登録' : '別の荷物の追跡番号を追加'}</legend>
        <p className="text-xs text-muted-foreground">1口につき1つ入力してください。改行で区切った番号もまとめて貼り付けできます。</p>
        {rows.map((value, i) => {
          const label = (saved.length + i + 1) + '口目'
          return <div className="flex items-center gap-2" key={i}>
            <span className="shrink-0 text-xs">{label}</span>
            <Input aria-label={label + 'の追跡番号'} className="min-w-0 bg-white" value={value}
              placeholder="追跡番号" autoComplete="off" inputMode="numeric"
              onChange={e => update(rows.map((r, j) => j === i ? e.target.value : r))}
              onPaste={e => {
                const pasted = e.clipboardData.getData('text')
                if (pasted.length > 16000) {
                  e.preventDefault()
                  setError('一度に貼り付ける件数を減らしてください。')
                  return
                }
                const parts = trackingRows(pasted)
                if (parts.length > 1) {
                  e.preventDefault()
                  update([...rows.slice(0, i), ...parts, ...rows.slice(i + 1)])
                }
              }} />
            {rows.length > 1 && <Button type="button" size="icon" variant="outline" aria-label={label + 'の欄を削除'}
              onClick={() => update(rows.filter((_, j) => i !== j))}><X className="size-4" /></Button>}
          </div>
        })}
        <Button type="button" variant="outline" className="w-full" onClick={() => update([...rows, ''])}>
          <Plus className="size-4" />追跡番号の入力欄を追加
        </Button>
        {first && <p className="text-xs">登録すると発送済みになり、商品の変更にはスタッフへの相談が必要です。</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <Button type="button" className="w-full" disabled={busy || rows.some(row => !row.trim())} onClick={submit}>
          {busy ? '登録中…' : rows.length + '件' + (first ? 'を登録して発送済みにする' : 'を追加登録する')}
        </Button>
      </fieldset>}
    </div>
  )
}
