// Listing artwork for sealed promos, verified by name and printed card number.
// The registration image remains the source for packaging and for image failures.
const promos: Record<string, [name: string, code: string, file: string]> = {
  'a7b73aff-db6e-4404-8380-db70febedd3c': ['Nのゾロア', '200/SV-P', 'SV-P/047165_P_NNOZOROA.jpg'],
  '532b58cf-cf01-4fd0-8753-33310dd2397d': ['アルセウスV', '267/S-P', 'S-P/041181_P_ARUSEUSUV.jpg'],
  '5d74d814-aa9c-47fd-9789-b1e7a4e02f6e': ['イーブイ', '196/SV-P', 'SV-P/046229_P_IBUI.jpg'],
  '4c576762-b6bc-4784-a146-147067152fc6': ['いたずら好きのピチュー', '214/S-P', 'S-P/041792_P_ITAZURASUKINOPICHIXYU.jpg'],
  '116f8819-370e-4db4-b3bd-a01955590fce': ['ダークライ', '046/DP-P', 'DPP/006045_P_DAKURAI.gif'],
  '64f98b19-1d8b-4fd2-b8de-eac2e1272ca1': ['ニャース', '192/SV-P', 'SV-P/047160_P_NIXYASU.jpg'],
  'd7824236-4e2d-4b74-ae18-7d89eab505b8': ['ビクティニ', '271/SV-P', 'SV-P/049619_P_BIKUTEINI.jpg'],
  '59a5b514-4cba-41e2-b206-6be846cf225f': ['フシギダネ', '337/S-P', 'S-P/042258_P_FUSHIGIDANE.jpg'],
  '0b52e35a-d9da-4455-8b01-c2ad9e1c7155': ['ポッチャマ', '232/S-P', 'S-P/040063_P_POCCHAMA.jpg'],
  '11bc980f-8d10-4445-9ccf-6cf0ad9d6923': ['ルギア', '237/SM-P', 'SMP/035223_P_RUGIA.jpg'],
  'a81f0a60-3f08-4eb0-a198-85e093a80bf6': ['ルギアV', '322/S-P', 'S-P/042224_P_RUGIAV.jpg'],
}

type Promo = { id:string; name:string; subcategory?: {name:string} | null }

export function promoArt(p: Promo) {
  const match = promos[p.id]
  if (!match || !p.subcategory?.name.includes('プロモ')) return null
  const [name,code,file] = match
  const title = p.name.normalize('NFKC').trim().replace(/\s*\/\s*/g,'/')
  const numbers = title.match(/\d+\/[A-Z]+-P(?![A-Z0-9-])/gi)
  if (!title.startsWith(name) || !title.includes('未開封') ||
      numbers?.length !== 1 || numbers[0].toUpperCase() !== code) return null
  return 'https://www.pokemon-card.com/assets/images/card_images/large/' + file
}

export function sealedLabel(p: Promo) {
  if (!p.subcategory?.name.includes('プロモ') || !p.name.includes('未開封')) return null
  const extra = p.name.normalize('NFKC').match(/(他|同カード)(\d+)枚同封/)
  return extra ? '未開封・計' + (Number(extra[2]) + 1) + '枚' : '未開封'
}
