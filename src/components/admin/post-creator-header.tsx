'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { postCreatorGroups, postCreatorTitle } from '@/lib/post-creators'
import { cn } from '@/lib/utils'

export function PostCreatorHeader() {
  const pathname = usePathname()
  const router = useRouter()

  return (
    <header className="mb-5 space-y-3">
      <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{postCreatorTitle}</h1>
      <nav aria-label="作成する投稿の種類" className="hidden flex-wrap gap-x-6 gap-y-3 xl:flex">
        {postCreatorGroups.map(group => (
          <div key={group.label} role="group" aria-label={group.label}>
            <div className="mb-1 text-xs font-medium text-muted-foreground">{group.label}</div>
            <div className="flex rounded-lg bg-muted p-1">
              {group.items.map(item => {
                const current = pathname === item.href
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    prefetch={false}
                    aria-label={`${group.label} ${item.label}`}
                    aria-current={current ? 'page' : undefined}
                    onNavigate={event => { if (current) event.preventDefault() }}
                    className={cn(
                      'rounded-md px-3 py-2 text-sm font-medium transition-colors',
                      current ? 'bg-primary text-primary-foreground' : 'hover:bg-background',
                    )}
                  >
                    {item.label}
                  </Link>
                )
              })}
            </div>
          </div>
        ))}
      </nav>
      <select
        aria-label="作成する投稿の種類"
        className="h-11 w-full rounded-md border bg-background px-3 text-sm font-medium xl:hidden"
        value={pathname}
        onChange={event => router.push(event.target.value)}
      >
        {postCreatorGroups.map(group => (
          <optgroup key={group.label} label={group.label}>
            {group.items.map(item => (
              <option key={item.href} value={item.href}>{group.label} {item.label}</option>
            ))}
          </optgroup>
        ))}
      </select>
    </header>
  )
}
