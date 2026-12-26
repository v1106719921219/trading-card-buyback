'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { enterFullscreen } from '@/lib/pos-display-mode'
import type { visibleAds } from '@/lib/pos-play-ads'
import styles from './screen.module.css'

const rules = [
  '店内での個人売買・交換・賭けは禁止です',
  '飲み物はふた付きのみ。食事はご遠慮ください',
  '大声や無断撮影はお控えください',
  '荷物での席取りはせず、貴重品はお手元に',
  '混雑時は対戦が終わったら交代をお願いします',
  'ゴミを片付け、退席時はレジへお知らせください',
]
export function PlayDisplay({ ads, fetchedAt }: { ads: ReturnType<typeof visibleAds>; fetchedAt: number }) {
  const router = useRouter()
  const [tick,setTick] = useState(0)
  const [expired,setExpired] = useState<number>()
  useEffect(() => {
    const refresh = () => { if (!document.hidden) router.refresh() }
    const poll = setInterval(refresh, 60000)
    document.addEventListener('visibilitychange', refresh)
    return () => { clearInterval(poll); document.removeEventListener('visibilitychange', refresh) }
  }, [router])
  useEffect(() => {
    const flip = setInterval(() => setTick(i => i+1), 12000)
    return () => clearInterval(flip)
  }, [])
  useEffect(() => {
    const untilMidnight = 86400000 - (fetchedAt + 9 * 3600000) % 86400000
    const expire = setTimeout(() => setExpired(fetchedAt), Math.min(125000, untilMidnight))
    return () => clearTimeout(expire)
  }, [fetchedAt])
  const ad = expired !== fetchedAt && ads.length ? ads[tick % ads.length] : null
  return <main className={styles.screen} onClick={() => void enterFullscreen().catch(() => {})}>
    <header><strong>トレカLOBBY</strong><span>プレイ席のご案内　／　全12席</span></header>
    <div className={styles.content}>
      <section className={styles.rules}>
        <h1>ご利用前にレジで受付</h1>
        <p>スタッフに人数をお伝えください。</p>
        <ol>{rules.map((s,i) => <li key={s}><b>0{i+1}</b>{s}</li>)}</ol>
      </section>
      <section className={styles.ad} data-kind={ad?.kind}>
        <strong>{ad ? ad.kind === 'sale' ? '販売のご案内' : '買取のご案内' : 'プレイマナー'}</strong>
        <h2>{ad?.title ?? '気持ちよく対戦を'}</h2>
        <p>{ad?.body ?? '相手のカードに触れる前に、ひと声かけましょう。'}</p>
      </section>
    </div>
    <footer>お困りのときは、お近くのスタッフにお声がけください。</footer>
  </main>
}
