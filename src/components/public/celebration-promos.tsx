'use client'

import { useState } from 'react'

// https://www.30th.pokemon-card.com/product/cardset
// The bundle is the promo cards only. Never apply this to the sealed retail products.
export function isCelebrationBundle(item: {id:string;name:string}) {
  return item.id === '682c1f3f-8e89-4f02-b84e-c26845ad19a1' &&
    /30th CELEBRATION.*全9種.*27枚/i.test(item.name.normalize('NFKC'))
}

const sets = [
  { region: 'カントー', cover: 0, cards: [
    { name: 'フシギダネ', file: 'promo_101_aumftuat.webp' },
    { name: 'ヒトカゲ', file: 'promo_102_pt9obsca.webp' },
    { name: 'ゼニガメ', file: 'promo_103_4ewh05a9.webp' },
  ] },
  { region: 'ジョウト', cover: 1, cards: [
    { name: 'チコリータ', file: 'promo_104_0hjzlyap.webp' },
    { name: 'ヒノアラシ', file: 'promo_105_d69y7lqp.webp' },
    { name: 'ワニノコ', file: 'promo_106_cn01nfwy.webp' },
  ] },
  { region: 'ホウエン', cover: 2, cards: [
    { name: 'キモリ', file: 'promo_107_fo9kbv0z.webp' },
    { name: 'アチャモ', file: 'promo_108_w8uo5010.webp' },
    { name: 'ミズゴロウ', file: 'promo_109_tddzzzgs.webp' },
  ] },
  { region: 'シンオウ', cover: 2, cards: [
    { name: 'ナエトル', file: 'promo_110_8vcdtj1b.webp' },
    { name: 'ヒコザル', file: 'promo_111_k6lf6kih.webp' },
    { name: 'ポッチャマ', file: 'promo_112_omlkqn9k.webp' },
  ] },
  { region: 'イッシュ', cover: 0, cards: [
    { name: 'ツタージャ', file: 'promo_113_hu6x7wmd.webp' },
    { name: 'ポカブ', file: 'promo_114_n28qwgxs.webp' },
    { name: 'ミジュマル', file: 'promo_115_mnrfal5b.webp' },
  ] },
  { region: 'カロス', cover: 1, cards: [
    { name: 'ハリマロン', file: 'promo_116_ot4rv5w3.webp' },
    { name: 'フォッコ', file: 'promo_117_4wk6z26d.webp' },
    { name: 'ケロマツ', file: 'promo_118_s38jcptz.webp' },
  ] },
  { region: 'アローラ', cover: 1, cards: [
    { name: 'モクロー', file: 'promo_119_7t38ep1y.webp' },
    { name: 'ニャビー', file: 'promo_120_f25bwe3z.webp' },
    { name: 'アシマリ', file: 'promo_121_4bs8bu09.webp' },
  ] },
  { region: 'ガラル', cover: 2, cards: [
    { name: 'サルノリ', file: 'promo_122_k336sfa5.webp' },
    { name: 'ヒバニー', file: 'promo_123_m073z7hq.webp' },
    { name: 'メッソン', file: 'promo_124_nth0rgfs.webp' },
  ] },
  { region: 'パルデア', cover: 0, cards: [
    { name: 'ニャオハ', file: 'promo_125_b775ygf7.webp' },
    { name: 'ホゲータ', file: 'promo_126_i1s034lw.webp' },
    { name: 'クワッス', file: 'promo_127_m6p8f3c0.webp' },
  ] },
]

function CardArt({card}:{card:{name:string;file:string}}) {
  const [failed,setFailed] = useState(false)
  if (failed) return <span role="img" aria-label={card.name} style={{display:'grid',height:'100%',placeItems:'center',color:'#595959',fontSize:10,textAlign:'center',background:'#f6f6f6'}}>{card.name}</span>
  // eslint-disable-next-line @next/next/no-img-element
  return <img alt={card.name} loading="lazy" decoding="async" referrerPolicy="no-referrer"
    src={'https://www.30th.pokemon-card.com/images/cardset/cards/'+card.file}
    className="block h-full w-full object-contain object-center" onError={()=>setFailed(true)} />
}

export function CelebrationCover() {
  return <span className="relative block aspect-square w-full shrink-0 bg-white" aria-label="全9種・計27枚のうち各地方から1枚を表示">
    <span style={{position:'absolute',inset:0,width:'63%',height:'86%',display:'grid',gridTemplateColumns:'repeat(3, minmax(0, 1fr))',
      gridTemplateRows:'repeat(3, minmax(0, 1fr))',gap:'2%',margin:'auto'}}>
      {sets.map(set=><span key={set.region} style={{minWidth:0,minHeight:0}}><CardArt card={set.cards[set.cover]}/></span>)}
    </span>
  </span>
}

export function CelebrationDetail() {
  const [index,choose]=useState(0)
  const selected=sets[index]
  return <div>
    <p className="text-sm font-bold">全9種 × 各3枚　計27枚</p>
    <p className="mt-1 text-xs text-zinc-600">プロモカードのみが対象です。地方を選ぶと各3枚の絵柄を確認できます。</p>
    <div role="group" aria-label="地方ごとの絵柄" style={{display:'grid',gridTemplateColumns:'repeat(3, minmax(0,1fr))',gap:5,margin:'14px 0'}}>
      {sets.map((set,i)=><button type="button" key={set.region} aria-pressed={i===index} onClick={()=>choose(i)}
        style={{background:i===index?'#242424':'#f5f5f5',color:i===index?'white':'#444',fontWeight:600,borderRadius:5,padding:'9px 0',fontSize:12}}>
        {set.region}
      </button>)}
    </div>
    <div aria-live="polite" style={{display:'grid',gridTemplateColumns:'repeat(3, minmax(0,1fr))',gap:8}}>
      {selected.cards.map(card=><figure key={card.file}>
        <div style={{aspectRatio:'63 / 88'}}><CardArt card={card}/></div>
        <figcaption className="mt-1 text-center text-xs">{card.name}</figcaption>
      </figure>)}
    </div>
  </div>
}
