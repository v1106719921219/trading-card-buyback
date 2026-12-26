'use client'

import { useState } from 'react'
import { savePlayAds } from '@/actions/pos-play-ads'
import type { Ads } from '@/lib/pos-play-ads'

export function PlayAdsEditor({ initial }: { initial: { ads: Ads; version: string | null } }) {
  const [ads,setAds] = useState(initial.ads)
  const [version,setVersion] = useState(initial.version)
  const [busy,setBusy] = useState(false)
  const [status,setStatus] = useState('')
  async function save() {
    setBusy(true)
    setStatus('')
    try {
      const result = await savePlayAds(version, ads)
      if (!result.version) return setStatus(result.error ?? '保存できませんでした。')
      setVersion(result.version)
      setStatus('保存しました。モニターは約1分以内に更新されます。')
    } catch { setStatus('保存結果を確認できません。画面を再読み込みしてください。') }
    finally { setBusy(false) }
  }
  return <details className="mx-auto mb-8 w-full max-w-6xl border-t p-5">
    <summary className="cursor-pointer font-bold">モニター広告を編集</summary>
    <p className="my-3 text-sm">案内画面はログイン不要です。公開できる情報だけを入力してください。掲載期限は日本時間の当日まで、空欄なら無期限です。</p>
    <form onSubmit={e => {e.preventDefault(); void save()}}>
      <fieldset disabled={busy} className="mb-4 grid gap-4 sm:grid-cols-2">
        {(['sale','buy'] as const).map(k => {
          const a = ads[k]
          const update = (patch: Partial<typeof a>) => { setStatus(''); setAds({...ads,[k]:{...a,...patch}}) }
          const field = 'mt-1 block w-full rounded-lg border bg-background p-2'
          return <div className="space-y-3 rounded-xl border bg-card p-4" key={k}>
            <label className="flex items-center gap-2 font-bold"><input type="checkbox" className="size-5" checked={a.enabled} onChange={e=>update({enabled:e.target.checked})} />{k==='sale'?'販売':'買取'}広告を表示</label>
            <label className="block">見出し（16文字まで）<input required className={field} maxLength={16} value={a.title} onChange={e=>update({title:e.target.value})}/></label>
            <label className="block">本文（44文字まで）<textarea required className={field} maxLength={44} value={a.body} onChange={e=>update({body:e.target.value})}/></label>
            <label className="block">掲載期限<input type="date" className={field} value={a.until} onChange={e=>update({until:e.target.value})}/></label>
          </div>
        })}
      </fieldset>
      <button disabled={busy} className="rounded-lg bg-primary px-5 py-3 font-bold text-primary-foreground">保存してモニターに反映</button>
      <span role="status" className="ml-2">{status}</span>
    </form>
  </details>
}
