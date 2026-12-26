export const postCreatorHome = '/admin/marketing/image'
export const postCreatorTitle = '画像・投稿文作成'

export const postCreatorGroups = [
  {
    label: 'ポケモン',
    items: [
      { href: postCreatorHome, label: 'BOX' },
      { href: '/admin/marketing/image-special-box', label: 'スペシャルBOX' },
      { href: '/admin/marketing/image-single', label: 'シングル・プロモ・最低保証' },
      { href: '/admin/singles', label: 'シリーズ別' },
    ],
  },
  {
    label: 'ワンピース',
    items: [
      { href: '/admin/marketing/image-onepiece', label: 'BOX' },
      { href: '/admin/marketing/image-onepiece-promo', label: 'プロモ' },
    ],
  },
  {
    label: 'PSA10',
    items: [
      { href: '/admin/marketing/image-psa10', label: '通常買取' },
      { href: '/admin/marketing/image-psa10-boost', label: '強化買取' },
    ],
  },
]

export function isPostCreator(pathname: string) {
  return postCreatorGroups.some(group => group.items.some(item => item.href === pathname))
}
