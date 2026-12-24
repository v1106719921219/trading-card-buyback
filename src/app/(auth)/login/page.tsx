import { getTenant } from '@/lib/tenant'
import { isStoreMode } from '@/lib/store-mode'
import { resolveReceiptHeader } from '@/lib/pos-buyback'
import { LoginForm } from './login-form'

/**
 * スタッフログイン。見出しは開いたドメインのテナントに合わせる。
 * 店舗テナントでは設定の「店名（レシートの見出し）」、通販テナントでは従来どおりサイト名を出す。
 */
export default async function LoginPage() {
  const tenant = await getTenant()
  const title = tenant && isStoreMode(tenant.mode)
    ? resolveReceiptHeader(tenant).store_name
    : (tenant?.display_name ?? '買取スクエア')
  return <LoginForm title={title} />
}
