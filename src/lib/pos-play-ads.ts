import { z } from 'zod'

const slide = z.object({
  enabled: z.boolean(),
  title: z.string().trim().min(1).max(16),
  body: z.string().trim().min(1).max(44),
  until: z.union([z.literal(''), z.iso.date()]),
}).strict()
export const adsSchema = z.object({ sale: slide, buy: slide }).strict()
export type Ads = z.infer<typeof adsSchema>
export const defaultAds: Ads = {
  sale: { enabled: true, title: 'デッキにあと１枚', body: 'お探しのカードがあれば、スタッフにお声がけください。', until: '' },
  buy: { enabled: true, title: 'カード買取受付中', body: '使わなくなったカードは、買取カウンターへお持ちください。', until: '' },
}

export function visibleAds(ads: Ads, now: number) {
  const today = new Date(now + 9 * 3600000).toISOString().slice(0,10)
  return (['sale', 'buy'] as const).flatMap(kind => {
    const ad = ads[kind]
    return ad.enabled && (!ad.until || ad.until >= today) ? [{ kind, title: ad.title, body: ad.body }] : []
  })
}
