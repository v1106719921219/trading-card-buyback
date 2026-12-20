'use client'

import { useEffect, useState } from 'react'
import type { Category, Subcategory } from '@/types/database'

export interface ProductItem {
  featured?: boolean
  max_quantity: number
  id: string
  name: string
  price: number
  image_url: string | null
  model_number: string | null
  set_number: string | null
  sort_order: number
  category_id: string
  subcategory_id: string | null
  category: Category
  subcategory: Subcategory | null
}

export function usePublicCatalog() {
  const [categories, setCategories] = useState<Category[]>([])
  const [subcategories, setSubcategories] = useState<Subcategory[]>([])
  const [products, setProducts] = useState<ProductItem[]>([])
  const [loading, setLoading] = useState(true)
  const [preview, setPreview] = useState<ProductItem | null>(null)
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const [checkedAt, setCheckedAt] = useState('')

  useEffect(() => {
    let active = true
    let request: AbortController | null = null
    async function fetchData() {
      if (request) return
      const controller = new AbortController()
      request = controller
      const timeout = window.setTimeout(() => controller.abort(), 30000)
      try {
        const res = await fetch('/api/public/line-estimate', { cache: 'no-store', signal: controller.signal })
        if (!res.ok) throw new Error('Price list unavailable')
        const data = await res.json()
        if (!active) return
        const current = data.products as ProductItem[]
        setCategories(data.categories)
        setSubcategories(data.subcategories)
        setProducts(current)
        setPreview(previous => previous ? current.find(p => p.id === previous.id) ?? null : null)
        setCheckedAt(new Date(data.checked_at ?? Date.now()).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' }))
        setFailed(false)
      } catch {
        if (!active) return
        setFailed(true)
        setProducts([])
        setPreview(null)
        setCheckedAt('')
      } finally {
        window.clearTimeout(timeout)
        request = null
        if (active) setLoading(false)
      }
    }
    const refresh = () => { if (document.visibilityState === 'visible') void fetchData() }
    void fetchData()
    document.addEventListener('visibilitychange', refresh)
    const interval = window.setInterval(refresh, 60000)
    return () => {
      active = false
      request?.abort()
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [revision])

  return { categories, subcategories, products, loading, preview, setPreview, checkedAt, failed,
    retry: () => { setLoading(true); setRevision(n => n + 1) } }
}
