'use client'

import { publicSubcategories } from '@/lib/public-subcategories'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { Checkbox } from '@/components/ui/checkbox'
import { Loader2, Minus, Plus, Sparkles, Trash2, ShoppingCart, User, CheckCircle, MapPin, Search, ArrowRight, ArrowLeft, Check, Send, ImageIcon } from 'lucide-react'
import { Textarea } from '@/components/ui/textarea'
import { Footer } from '@/components/public/footer'
import { Header } from '@/components/public/header'
import { createOrder } from '@/actions/orders'
import { getLinePrefillByIdToken } from '@/actions/customers'
import { checkKycForApply, getEkycRolloutEnabled } from '@/actions/kyc'
import { KycFlow } from '@/app/(public)/kyc/kyc-flow'
import { initLiff, type LiffState } from '@/lib/liff-client'
import { parseOrderText } from '@/actions/ai-parse-order'
import { toast } from 'sonner'
import { PREFECTURES, BANK_NAMES, OCCUPATIONS } from '@/lib/constants'

const OCCUPATION_PRESETS = OCCUPATIONS.slice(0, -1)
import { splitProductCode, matchesProductSearch } from '@/lib/product-display'
import type { Category, Product, Office, Subcategory } from '@/types/database'

interface CartItem {
  product_id: string
  product_name: string
  unit_price: number
  quantity: number
  category_name: string
}

const STEPS = [
  { label: '商品選択', icon: ShoppingCart },
  { label: '個人情報', icon: User },
  { label: '確認', icon: CheckCircle },
]

interface PrefillCustomer {
  customer_name: string | null
  customer_line_name: string | null
  customer_email: string | null
  customer_phone: string | null
  customer_birth_date: string | null
  customer_occupation: string | null
  customer_prefecture: string | null
  customer_address: string | null
  customer_not_invoice_issuer: boolean | null
  invoice_issuer_number: string | null
  customer_identity_method: string | null
  bank_name: string | null
  bank_branch: string | null
  bank_account_type: string | null
  bank_account_number: string | null
  bank_account_holder: string | null
}

interface ApplyFormProps {
  quoteToken: string
  initialCategories: Category[]
  initialProducts: (Product & { category: Category; subcategory: Subcategory | null })[]
  initialSubcategories: Subcategory[]
  initialOffices: Office[]
  priceDate?: string | null
  priceAt?: string | null
  /** 管理者が発行した過去価格リンク（?pl=）で固定された基準日時 */
  priceLockedAt?: string | null
  priceLockExpired?: boolean
  showAll?: boolean
  arQualityEnabled?: boolean
  fromLine?: boolean
  initialCart?: CartItem[]
  prefillCustomer?: PrefillCustomer | null
  lineUserToken?: string | null
  defaultOfficeId?: string
}

export function ApplyForm({ quoteToken, initialCategories, initialProducts, initialSubcategories, initialOffices, priceDate, priceAt, priceLockedAt, priceLockExpired, showAll, arQualityEnabled, fromLine, initialCart, prefillCustomer, lineUserToken, defaultOfficeId }: ApplyFormProps) {
  const router = useRouter()
  const [step, setStep] = useState(0)
  const [loading, setLoading] = useState(false)
  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [selectedSubcategory, setSelectedSubcategory] = useState<string>('all')
  const [cart, setCart] = useState<CartItem[]>(initialCart ?? [])
  const [search, setSearch] = useState('')
  // 事務所別リンク（?office_id=）から開いた場合は発送先を固定し、選択させない
  const officeLocked = !!(defaultOfficeId && initialOffices.some(o => o.id === defaultOfficeId))
  const [selectedOfficeId, setSelectedOfficeId] = useState<string>(
    (officeLocked ? defaultOfficeId : null) ?? initialOffices[0]?.id ?? ''
  )
  const [shippedDate, setShippedDate] = useState<string>('')
  const [aiText, setAiText] = useState('')
  const [aiParsing, setAiParsing] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [selectedBuybackType, setSelectedBuybackType] = useState<'minimum_guarantee' | 'ar_quality'>('minimum_guarantee')
  const [showBuybackDialog, setShowBuybackDialog] = useState(false)

  // Repeater lookup state
  const [customerLoaded, setCustomerLoaded] = useState(!!prefillCustomer)

  // Customer form（LINE経由の場合は過去注文の情報を初期値としてプレフィル）
  const [customerName, setCustomerName] = useState(prefillCustomer?.customer_name ?? '')
  const [customerLineName, setCustomerLineName] = useState(prefillCustomer?.customer_line_name ?? '')
  const [customerEmail, setCustomerEmail] = useState(prefillCustomer?.customer_email ?? '')
  const [customerPhone, setCustomerPhone] = useState(prefillCustomer?.customer_phone ?? '')
  const [customerBirthDate, setCustomerBirthDate] = useState(prefillCustomer?.customer_birth_date ?? '')
  // 生年月日はLINE内ブラウザのネイティブ日付ホイール（今日からの大量スクロールが必要）を避け、年/月/日の選択式にする
  const [birthYear, setBirthYear] = useState('')
  const [birthMonth, setBirthMonth] = useState('')
  const [birthDay, setBirthDay] = useState('')
  // プレフィル・下書き復元など外部からcustomerBirthDateが変わった時だけ、選択欄に反映する
  useEffect(() => {
    if (customerBirthDate && /^\d{4}-\d{2}-\d{2}$/.test(customerBirthDate)) {
      const [y, m, d] = customerBirthDate.split('-')
      setBirthYear(y)
      setBirthMonth(String(Number(m)))
      setBirthDay(String(Number(d)))
    }
  }, [customerBirthDate])
  useEffect(() => {
    if (birthYear && birthMonth && birthDay) {
      setCustomerBirthDate(`${birthYear}-${birthMonth.padStart(2, '0')}-${birthDay.padStart(2, '0')}`)
    }
  }, [birthYear, birthMonth, birthDay])
  const [customerOccupation, setCustomerOccupation] = useState(prefillCustomer?.customer_occupation ?? '')
  const [customerPrefecture, setCustomerPrefecture] = useState(prefillCustomer?.customer_prefecture ?? '')
  const [customerAddress, setCustomerAddress] = useState(prefillCustomer?.customer_address ?? '')
  const [customerPostalCode, setCustomerPostalCode] = useState('')
  const [postalLookingUp, setPostalLookingUp] = useState(false)

  // 郵便番号（7桁）から都道府県・住所を自動入力（zipcloud）
  async function lookupAddressByPostal(raw: string) {
    const zip = raw.replace(/[^0-9]/g, '')
    if (zip.length !== 7) return
    setPostalLookingUp(true)
    try {
      const res = await fetch(`https://zipcloud.ibsnet.co.jp/api/search?zipcode=${zip}`)
      const json = await res.json()
      const r = json?.results?.[0]
      if (r) {
        setCustomerPrefecture(r.address1 || '')
        // 市区町村＋町域を住所欄へ。番地以降はお客様が続けて入力
        setCustomerAddress(`${r.address2 || ''}${r.address3 || ''}`)
      } else {
        toast.error('該当する住所が見つかりませんでした。郵便番号をご確認ください')
      }
    } catch {
      toast.error('住所の取得に失敗しました。手動で入力してください')
    } finally {
      setPostalLookingUp(false)
    }
  }
  const [customerNotInvoiceIssuer, setCustomerNotInvoiceIssuer] = useState(prefillCustomer?.customer_not_invoice_issuer ?? true)
  const [invoiceIssuerNumber, setInvoiceIssuerNumber] = useState(prefillCustomer?.invoice_issuer_number ?? '')
  const [bankName, setBankName] = useState(prefillCustomer?.bank_name ?? '')
  const [bankBranch, setBankBranch] = useState(prefillCustomer?.bank_branch ?? '')
  const [bankAccountType, setBankAccountType] = useState<'普通' | '当座'>((prefillCustomer?.bank_account_type as '普通' | '当座') ?? '普通')
  const [bankAccountNumber, setBankAccountNumber] = useState(prefillCustomer?.bank_account_number ?? '')
  const [bankAccountHolder, setBankAccountHolder] = useState(prefillCustomer?.bank_account_holder ?? '')

  // --- 入力途中の一時保存（端末内のみ・LINE本人単位で保存し、別の人の端末では復元しない） ---
  // ※共有端末で前の人の口座情報が復元されないよう、必ずLINE本人ID(idTokenのsub)でキーを分ける
  const [draftUserId, setDraftUserId] = useState<string | null>(null)
  function draftKey(uid: string) {
    return `buyback_apply_draft_v2_${uid}`
  }
  // 本人が確定したら（LIFF本人）その人の下書きだけ復元
  useEffect(() => {
    if (!draftUserId) return
    try {
      const raw = localStorage.getItem(draftKey(draftUserId))
      if (!raw) return
      const d = JSON.parse(raw)
      // 7日以上前の下書きは復元しない（価格・商品の入れ替わりが激しいため）
      if (d.savedAt && Date.now() - d.savedAt > 7 * 24 * 60 * 60 * 1000) return
      // お客様情報は自動入力（過去注文プレフィル）が無い時のみ復元
      if (!prefillCustomer && !linePrefilled) {
        if (d.customerName) setCustomerName(d.customerName)
        if (d.customerLineName) setCustomerLineName(d.customerLineName)
        if (d.customerPhone) setCustomerPhone(d.customerPhone)
        if (d.customerBirthDate) setCustomerBirthDate(d.customerBirthDate)
        if (d.customerOccupation) setCustomerOccupation(d.customerOccupation)
        if (d.customerPrefecture) setCustomerPrefecture(d.customerPrefecture)
        if (d.customerAddress) setCustomerAddress(d.customerAddress)
        if (d.customerPostalCode) setCustomerPostalCode(d.customerPostalCode)
        if (typeof d.customerNotInvoiceIssuer === 'boolean') setCustomerNotInvoiceIssuer(d.customerNotInvoiceIssuer)
        if (d.invoiceIssuerNumber) setInvoiceIssuerNumber(d.invoiceIssuerNumber)
        if (d.bankName) setBankName(d.bankName)
        if (d.bankBranch) setBankBranch(d.bankBranch)
        if (d.bankAccountType) setBankAccountType(d.bankAccountType)
        if (d.bankAccountNumber) setBankAccountNumber(d.bankAccountNumber)
        if (d.bankAccountHolder) setBankAccountHolder(d.bankAccountHolder)
      }
      // カート・進行位置の復元。Botリンクで商品が渡されている場合はそちらを優先して上書きしない。
      // 価格は下書き時点でなく現在の商品リストから引き直す（毎日の価格更新・受付停止に追従）
      if (!initialCart?.length && Array.isArray(d.cartItems) && d.cartItems.length > 0) {
        const restored: CartItem[] = []
        for (const it of d.cartItems) {
          const p = initialProducts.find((pp) => pp.id === it.product_id)
          if (!p) continue
          restored.push({
            product_id: p.id,
            product_name: p.name,
            unit_price: p.price,
            quantity: p.subcategory?.name === 'PSA10' ? 1 : Math.max(1, Number(it.quantity) || 1),
            category_name: p.category?.name ?? '',
          })
        }
        if (restored.length > 0) {
          setCart(restored)
          if (d.selectedOfficeId && initialOffices.some((o) => o.id === d.selectedOfficeId)) setSelectedOfficeId(d.selectedOfficeId)
          if (d.shippedDate) setShippedDate(d.shippedDate)
          const savedStep = Number(d.step) || 0
          if (savedStep > 0) {
            const hasCustomer = !!(d.customerName && d.bankAccountNumber) || !!prefillCustomer || linePrefilled
            setStep(Math.min(savedStep, hasCustomer ? 2 : 1))
            toast.info('前回の入力内容を復元しました')
          }
        }
      }
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftUserId])
  // 保存（LINE本人がいる時のみ・本人単位のキーで端末内に保存）
  useEffect(() => {
    if (!draftUserId) return
    const t = setTimeout(() => {
      try {
        localStorage.setItem(draftKey(draftUserId), JSON.stringify({
          customerName, customerLineName, customerPhone, customerBirthDate,
          customerOccupation, customerPrefecture, customerAddress, customerPostalCode,
          customerNotInvoiceIssuer, invoiceIssuerNumber,
          bankName, bankBranch, bankAccountType, bankAccountNumber, bankAccountHolder,
          // カート（価格は保存せず復元時に引き直す）・進行位置・発送先/発送日
          cartItems: cart.map((c) => ({ product_id: c.product_id, quantity: c.quantity })),
          step, selectedOfficeId, shippedDate,
          savedAt: Date.now(),
        }))
      } catch {}
    }, 500)
    return () => clearTimeout(t)
  }, [draftUserId, customerName, customerLineName, customerPhone, customerBirthDate, customerOccupation, customerPrefecture, customerAddress, customerPostalCode, customerNotInvoiceIssuer, invoiceIssuerNumber, bankName, bankBranch, bankAccountType, bankAccountNumber, bankAccountHolder, cart, step, selectedOfficeId, shippedDate])

  const categories = initialCategories
  const products = initialProducts
  const subcategories = initialSubcategories
  const offices = initialOffices

  type CustomerData = {
    customer_name?: string | null
    customer_line_name?: string | null
    customer_email?: string | null
    customer_phone?: string | null
    customer_birth_date?: string | null
    customer_occupation?: string | null
    customer_prefecture?: string | null
    customer_address?: string | null
    customer_not_invoice_issuer?: boolean | null
    invoice_issuer_number?: string | null
    customer_identity_method?: string | null
    bank_name?: string | null
    bank_branch?: string | null
    bank_account_type?: string | null
    bank_account_number?: string | null
    bank_account_holder?: string | null
  }

  function fillCustomerFields(data: CustomerData) {
    setCustomerName(data.customer_name || '')
    setCustomerLineName(data.customer_line_name || '')
    setCustomerEmail(data.customer_email || '')
    setCustomerPhone(data.customer_phone || '')
    setCustomerBirthDate(data.customer_birth_date || '')
    setCustomerOccupation(data.customer_occupation || '')
    setCustomerPrefecture(data.customer_prefecture || '')
    setCustomerAddress(data.customer_address || '')
    setCustomerNotInvoiceIssuer(data.customer_not_invoice_issuer ?? true)
    setInvoiceIssuerNumber(data.invoice_issuer_number || '')
    setBankName(data.bank_name || '')
    setBankBranch(data.bank_branch || '')
    setBankAccountType((data.bank_account_type as '普通' | '当座') || '普通')
    setBankAccountNumber(data.bank_account_number || '')
    setBankAccountHolder(data.bank_account_holder || '')
    setCustomerLoaded(true)
  }

  const filteredSubcategories = publicSubcategories(subcategories, categories, products, selectedCategory)

  const filteredProducts = products.filter((p) => {
    const matchesCategory = selectedCategory === 'all' || p.category_id === selectedCategory
    const matchesSubcategory = selectedSubcategory === 'all' || filteredSubcategories.find(s => s.id === selectedSubcategory)?.ids.includes(p.subcategory_id || '')
    const matchesSearch = matchesProductSearch(p, search)
    return matchesCategory && matchesSubcategory && matchesSearch && (showAll || p.category?.is_active)
  })

  // PSA10シングルはお一人様1枚まで（申込1件で自動締切になるため）
  function isPsa10Product(productId: string) {
    return products.find((p) => p.id === productId)?.subcategory?.name === 'PSA10'
  }

  function addToCart(product: Product & { category: Category }) {
    const existing = cart.find((item) => item.product_id === product.id)
    if (existing) {
      if (isPsa10Product(product.id)) {
        toast.info('PSA10商品はお一人様1枚までです')
        return
      }
      setCart(cart.map((item) =>
        item.product_id === product.id
          ? { ...item, quantity: item.quantity + 1 }
          : item
      ))
    } else {
      const isArProduct = product.name.includes('AR')
      const hasArInCart = cart.some(item => item.product_name.includes('AR'))
      setCart([
        ...cart,
        {
          product_id: product.id,
          product_name: product.name,
          unit_price: product.price,
          quantity: 1,
          category_name: product.category?.name || '',
        },
      ])
      // AR商品を初めてカートに追加した時にダイアログ表示
      if (arQualityEnabled && isArProduct && !hasArInCart) {
        setShowBuybackDialog(true)
      }
    }
  }

  function updateQuantity(productId: string, delta: number) {
    setCart(cart.map((item) => {
      if (item.product_id !== productId) return item
      const newQty = item.quantity + delta
      if (newQty > 1 && isPsa10Product(productId)) {
        toast.info('PSA10商品はお一人様1枚までです')
        return item
      }
      return newQty > 0 ? { ...item, quantity: newQty } : item
    }))
  }

  function setQuantity(productId: string, qty: number) {
    const max = isPsa10Product(productId) ? 1 : 9999
    const val = Math.max(1, Math.min(max, qty))
    setCart(cart.map((item) =>
      item.product_id === productId ? { ...item, quantity: val } : item
    ))
  }

  function removeFromCart(productId: string) {
    setCart(cart.filter((item) => item.product_id !== productId))
  }

  const totalAmount = cart.reduce((sum, item) => sum + item.unit_price * item.quantity, 0)
  const cartRef = useRef<HTMLDivElement>(null)
  const submittingRef = useRef(false)

  async function handleAiParse() {
    if (!aiText.trim() || aiParsing) return
    setAiParsing(true)
    try {
      const result = await parseOrderText(
        aiText,
        products.map((p) => ({ id: p.id, name: p.name, price: p.price }))
      )
      if (result.items.length === 0) {
        toast.error(result.error || '商品を認識できませんでした。商品名を確認してください。')
        setAiParsing(false)
        return
      }
      // Merge into cart
      const newCart = [...cart]
      for (const item of result.items) {
        const existing = newCart.find((c) => c.product_id === item.product_id)
        if (existing) {
          existing.quantity = isPsa10Product(item.product_id) ? 1 : existing.quantity + item.quantity
        } else {
          const product = products.find((p) => p.id === item.product_id)
          newCart.push({
            ...item,
            quantity: isPsa10Product(item.product_id) ? 1 : item.quantity,
            category_name: product?.category?.name || '',
          })
        }
      }
      const hadArBefore = cart.some(item => item.product_name.includes('AR'))
      const hasArAfter = newCart.some(item => item.product_name.includes('AR'))
      setCart(newCart)
      // 途中までしか読めなかった場合は、残りを貼り直してもらう必要があるため入力を残す
      if (!result.truncated) setAiText('')
      toast.success(`${result.items.length}件の商品をカートに追加しました`)
      if (result.rejected && result.rejected.length > 0) {
        toast.warning(
          `次の${result.rejected.length}件は型番が一致する商品が見つかりませんでした。下の一覧から手動で選んでください。\n${result.rejected.slice(0, 5).join('\n')}${result.rejected.length > 5 ? '\n…ほか' : ''}`,
          { duration: 15000 }
        )
      }
      if (result.truncated) {
        toast.warning(
          '商品が多いため途中までしか読み取れませんでした。カートの内容を確認し、残りを分けて貼り付けてください。'
        )
      } else if (result.inputLines && result.inputLines > result.items.length + 1) {
        toast.warning(
          `入力${result.inputLines}行に対して${result.items.length}件を追加しました。認識されなかった商品がないかカートを確認してください。`
        )
      }
      if (arQualityEnabled && hasArAfter && !hadArBefore) {
        setShowBuybackDialog(true)
      }
    } catch {
      toast.error('解析に失敗しました')
    }
    setAiParsing(false)
  }

  // 生年月日の上限（今日のJST日付）。未来日は入力ミスなので弾く
  const todayJst = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
  const currentYear = new Date().getFullYear()
  const BIRTH_YEARS = Array.from({ length: 100 }, (_, i) => currentYear - 18 - i)
  const BIRTH_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1)
  const birthDayOptions = birthYear && birthMonth
    ? Array.from({ length: new Date(Number(birthYear), Number(birthMonth), 0).getDate() }, (_, i) => i + 1)
    : Array.from({ length: 31 }, (_, i) => i + 1)
  const occupationSelectValue = customerOccupation
    ? (OCCUPATION_PRESETS.includes(customerOccupation as typeof OCCUPATION_PRESETS[number]) ? customerOccupation : 'その他')
    : ''

  function canProceed() {
    if (step === 0) return cart.length > 0 && !!selectedOfficeId
    if (step === 1) {
      return (
        customerName.trim() &&
        customerLineName.trim() &&
        customerBirthDate &&
        customerBirthDate <= todayJst &&
        customerOccupation.trim() &&
        customerPrefecture &&
        customerAddress.trim() &&
        // 電話番号は任意だが、入れる場合は形式を満たすこと（確定時のエラーを事前に防ぐ）
        (!customerPhone.trim() || /^[0-9-]{10,15}$/.test(customerPhone.trim())) &&
        bankName.trim() &&
        bankBranch.trim() &&
        // 口座番号は7〜8桁の数字
        /^[0-9]{7,8}$/.test(bankAccountNumber.trim()) &&
        bankAccountHolder.trim()
      )
    }
    return true
  }

  // LIFF: LINEアプリ内で開かれた場合、本人のIDトークンを取得して申込に添付（自動紐付け）
  const [liff, setLiff] = useState<LiffState | null>(null)
  const [linePrefilled, setLinePrefilled] = useState(false)
  useEffect(() => {
    initLiff().then(async (state) => {
      setLiff(state)
      // idTokenのsub（LINE本人ID）を取り出し、一時保存を本人単位にするためのキーにする
      if (state.idToken) {
        try {
          const payload = state.idToken.split('.')[1]
          const sub = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).sub
          if (sub) setDraftUserId(String(sub))
        } catch {}
      }
      // LINE連携済み＋eKYC済みの本人なら、過去情報を安全に自動入力
      if (state.inLiff && state.idToken) {
        const data = await getLinePrefillByIdToken(state.idToken)
        if (data) {
          fillCustomerFields(data)
          setLinePrefilled(true)
        }
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 申込前の本人確認（eKYC）: 本人確認は全てeKYCで撮影必須。承認済みの人は自動スキップ
  const [ekycRollout, setEkycRollout] = useState(false)
  const [kycStatus, setKycStatus] = useState<'checking' | 'verified' | 'submitted' | 'recapture' | 'none'>('none')
  const [showKycDialog, setShowKycDialog] = useState(false)
  // eKYC撮影完了時にKycFlowから受け取るリクエストID（申込時にそのまま紐付ける）
  const [kycRequestId, setKycRequestId] = useState<string | null>(null)
  // 撮影・照合が成立した時点の氏名。後から氏名を変えた場合は別名義の書類になるため無効化に使う
  const [kycName, setKycName] = useState<string | null>(null)

  useEffect(() => {
    getEkycRolloutEnabled().then(setEkycRollout)
  }, [])

  // 本人確認方法はフォームでは選ばせず、撮影(eKYC)の中で選ぶ。展開フラグONなら常にeKYC必須
  const needsKyc = ekycRollout
  const [deferKyc, setDeferKyc] = useState(false)
  const kycDone = kycStatus === 'verified' || kycStatus === 'submitted'

  const recapturePromptedName = useRef<string | null>(null)
  useEffect(() => {
    if (step !== 2 || !needsKyc || showKycDialog) return
    if (kycName && kycName !== customerName) {
      setKycStatus('none')
      setKycRequestId(null)
      setKycName(null)
      recapturePromptedName.current = null
    }
    if (!customerName || !liff?.idToken) return
    // 撮影直後の提出済み状態を、画像処理中の照会で上書きしない。
    if (kycRequestId && kycName === customerName) return
    let cancelled = false
    let checking = false
    const token = liff.idToken
    const nameAtCheck = customerName
    async function refresh(initial = false) {
      if (checking || document.visibilityState === 'hidden') return
      checking = true
      if (initial) setKycStatus('checking')
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        const status = await Promise.race([
          checkKycForApply(token, nameAtCheck),
          new Promise<'none'>(resolve => { timeout = setTimeout(() => resolve('none'), 6000) }),
        ])
        if (cancelled) return
        setKycStatus(status)
        if (status === 'verified' || status === 'submitted') setKycName(nameAtCheck)
        if (status === 'recapture') {
          setKycRequestId(null)
          setKycName(null)
          if (recapturePromptedName.current !== nameAtCheck) {
            recapturePromptedName.current = nameAtCheck
            setShowKycDialog(true)
          }
        }
      } catch { if (!cancelled) setKycStatus('none') }
      finally { clearTimeout(timeout); checking = false }
    }
    void refresh(true)
    // 管理者が再登録を指定したとき、開いたままの申込画面にも反映する。
    const onVisible = () => { if (document.visibilityState !== 'hidden') void refresh() }
    const interval = setInterval(() => { void refresh() }, 20000)
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      clearInterval(interval)
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [step, needsKyc, liff?.idToken, customerName, showKycDialog, kycRequestId, kycName])

  async function handleSubmit() {
    if (submittingRef.current) return
    submittingRef.current = true
    setLoading(true)
    setSubmitError(null)

    try {
      const result = await createOrder({
        quote_token: quoteToken,
        items: cart.map(({ product_id, product_name, unit_price, quantity }) => ({
          product_id,
          product_name,
          unit_price,
          quantity,
        })),
        customer: {
          customer_name: customerName,
          customer_line_name: customerLineName,
          customer_phone: customerPhone || '',
          customer_birth_date: customerBirthDate,
          customer_occupation: customerOccupation,
          customer_prefecture: customerPrefecture as typeof PREFECTURES[number],
          customer_address: customerAddress,
          customer_not_invoice_issuer: customerNotInvoiceIssuer,
          invoice_issuer_number: customerNotInvoiceIssuer ? '' : invoiceIssuerNumber,
          bank_name: bankName,
          bank_branch: bankBranch,
          bank_account_type: bankAccountType,
          bank_account_number: bankAccountNumber,
          bank_account_holder: bankAccountHolder,
        },
        office_id: selectedOfficeId,
        shipped_date: shippedDate || undefined,
        price_date: priceDate || undefined,
        buyback_type: cart.some(item => item.product_name.includes('AR')) ? (arQualityEnabled ? selectedBuybackType : 'minimum_guarantee') : undefined,
        from_line: fromLine ?? false,
        line_user_token: lineUserToken || undefined,
        line_id_token: liff?.inLiff ? liff.idToken || undefined : undefined,
        kyc_request_id: kycRequestId || undefined,
        defer_kyc: deferKyc && !kycDone,
      })

      setLoading(false)

      if (result.error) {
        submittingRef.current = false
        setSubmitError(result.error)
        toast.error(result.error)
        return
      }

      // 申込完了したら一時保存を消す
      try { if (draftUserId) localStorage.removeItem(draftKey(draftUserId)) } catch {}
      router.push(`/apply/complete?order_number=${result.order_number}&office_id=${result.office_id}`)
    } catch (e) {
      setLoading(false)
      submittingRef.current = false
      const msg = e instanceof Error ? e.message : '不明なエラー'
      setSubmitError(msg)
      toast.error(msg)
    }
  }

  return (
    <div className="min-h-screen bg-muted/50">
      <Header />

      {/* Steps indicator */}
      <div className="max-w-4xl mx-auto px-4 py-6">
        <div className="flex items-center justify-center gap-2 sm:gap-4 mb-4">
          {STEPS.map((s, i) => {
            const Icon = s.icon
            return (
              <div key={i} className="flex items-center gap-2">
                <div className={`flex items-center justify-center w-10 h-10 rounded-full text-sm font-bold transition-colors ${
                  i < step
                    ? 'bg-primary text-primary-foreground'
                    : i === step
                    ? 'bg-primary text-primary-foreground ring-4 ring-primary/20'
                    : 'bg-muted text-muted-foreground'
                }`}>
                  {i < step ? (
                    <Check className="h-5 w-5" />
                  ) : i === step ? (
                    <Icon className="h-5 w-5" />
                  ) : (
                    i + 1
                  )}
                </div>
                <span className={`text-sm hidden sm:inline ${i <= step ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}>
                  {s.label}
                </span>
                {i < STEPS.length - 1 && (
                  <div className={`w-8 sm:w-16 h-1 rounded-full transition-colors ${i < step ? 'bg-primary' : 'bg-muted'}`} />
                )}
              </div>
            )
          })}
        </div>

        {/* 価格日付バナー */}
        {priceLockExpired && (
          <div className="mb-4 rounded-lg border border-orange-300 bg-orange-50 px-4 py-3 text-sm text-orange-800">
            ご案内した価格の有効期限（1時間）が切れたため、現在の買取価格で表示しています
          </div>
        )}
        {priceLockedAt ? (
          <div className="mb-4 rounded-lg border border-yellow-300 bg-yellow-50 px-4 py-3 text-sm text-yellow-800">
            {new Date(priceLockedAt).toLocaleString('ja-JP', {
              timeZone: 'Asia/Tokyo',
              year: 'numeric',
              month: 'numeric',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })} 時点の買取価格で表示しています
          </div>
        ) : priceAt ? (
          <div className="mb-4 rounded-lg border border-yellow-300 bg-yellow-50 px-4 py-3 text-sm text-yellow-800">
            {new Date(priceAt).toLocaleString('ja-JP', {
              timeZone: 'Asia/Tokyo',
              year: 'numeric',
              month: 'numeric',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })} 時点の買取価格で表示しています（この価格は発行から1時間有効です）
          </div>
        ) : priceDate ? (
          <div className="mb-4 rounded-lg border border-yellow-300 bg-yellow-50 px-4 py-3 text-sm text-yellow-800">
            {priceDate.replace(/-/g, '/')} 時点の買取価格で表示しています
          </div>
        ) : null}

        {/* セクションヘッダー */}
        <div className="text-center mb-8">
          <h2 className="text-xl font-bold">
            {step === 0 && '商品を選択してください'}
            {step === 1 && 'お客様情報を入力してください'}
            {step === 2 && '申込内容をご確認ください'}
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            {step === 0 && '買取を希望する商品を選んでカートに追加してください'}
            {step === 1 && '買取に必要なお客様情報をご入力ください'}
            {step === 2 && '内容に問題がなければ「申込を確定する」を押してください'}
          </p>
        </div>

        {/* Step 1: Product Selection */}
        {step === 0 && (
          <div className="grid gap-6 md:grid-cols-3">
            <div className="md:col-span-2 space-y-4">
              {/* Office selection */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <MapPin className="h-5 w-5" />
                    {officeLocked ? '発送先' : '発送先の選択'}
                  </CardTitle>
                  <CardDescription>
                    {officeLocked
                      ? '発送先はこちらの事務所になります'
                      : '商品を発送する事務所を選択してください'}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(officeLocked ? offices.filter((o) => o.id === selectedOfficeId) : offices).map((office) => (
                      <div
                        key={office.id}
                        className={`cursor-pointer rounded-lg border-2 p-4 transition-colors ${
                          selectedOfficeId === office.id
                            ? 'border-primary bg-primary/5'
                            : 'border-border hover:border-primary/50'
                        }`}
                        onClick={() => setSelectedOfficeId(office.id)}
                      >
                        <div className="flex items-start gap-3">
                          <div className={`mt-0.5 h-4 w-4 rounded-full border-2 flex items-center justify-center ${
                            selectedOfficeId === office.id ? 'border-primary' : 'border-muted-foreground'
                          }`}>
                            {selectedOfficeId === office.id && (
                              <div className="h-2 w-2 rounded-full bg-primary" />
                            )}
                          </div>
                          <div className="flex-1">
                            <p className="font-medium">{office.address.match(/^.+?[都道府県]/)?.[0] ?? office.name}</p>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>

              {/* 買取種別（AR商品がカートにある場合、選択済みの種別を表示） */}
              {arQualityEnabled && cart.some(item => item.product_name.includes('AR')) && (
                <Card className="border-purple-300 bg-purple-50">
                  <CardContent className="pt-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-purple-800">買取種別</p>
                        <p className="text-lg font-bold text-purple-900">
                          {selectedBuybackType === 'ar_quality' ? '美品査定希望' : '最低保証'}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="border-purple-300 text-purple-700 hover:bg-purple-100"
                        onClick={() => setShowBuybackDialog(true)}
                      >
                        変更する
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* 発送日 */}
              <Card>
                <CardHeader>
                  <CardTitle>発送日</CardTitle>
                  <CardDescription>商品を発送する日（または発送した日）を入力してください</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex items-center gap-2">
                    <Input
                      type="date"
                      value={shippedDate}
                      onChange={(e) => setShippedDate(e.target.value)}
                      className="w-full sm:w-56"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setShippedDate(new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }))}
                    >
                      今日
                    </Button>
                  </div>
                </CardContent>
              </Card>

              {/* AI auto-input */}
              <Card className="border-primary/30 bg-primary/5">
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Sparkles className="h-5 w-5 text-primary" />
                    AIで自動入力
                  </CardTitle>
                  <CardDescription>
                    LINEの申込内容をコピペするだけで、商品と数量を自動でカートに追加します
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Textarea
                    placeholder={"例:\nイーブイヒーローズ 3箱\n25thアニバーサリー 2箱\nシャイニースターV 1箱"}
                    value={aiText}
                    onChange={(e) => setAiText(e.target.value)}
                    className="min-h-[100px] bg-background"
                    disabled={aiParsing}
                  />
                  <Button
                    type="button"
                    className="w-full mt-3"
                    onClick={handleAiParse}
                    disabled={!aiText.trim() || aiParsing}
                  >
                    {aiParsing ? (
                      <>
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        解析中...
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4 mr-2" />
                        カートに自動追加
                      </>
                    )}
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>商品を選択</CardTitle>
                  <CardDescription>手動で商品を選択・検索することもできます</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Input
                      placeholder="商品名・型番で検索（例: 118/100）"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className="flex-1 min-w-[150px]"
                    />
                    <Select value={selectedCategory} onValueChange={(v) => { setSelectedCategory(v); setSelectedSubcategory('all') }}>
                      <SelectTrigger className="w-full sm:w-48">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全カテゴリ</SelectItem>
                        {categories.map((c) => (
                          <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {filteredSubcategories.length > 0 && (
                      <Select value={selectedSubcategory} onValueChange={setSelectedSubcategory}>
                        <SelectTrigger aria-label="商品タイプ" className="w-full sm:w-72">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">すべての商品タイプ</SelectItem>
                          {filteredSubcategories.map((s) => (
                            <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>

                  <div className="sm:max-h-[32rem] sm:overflow-y-auto divide-y divide-border -mx-2 sm:mx-0">
                    {filteredProducts.map((product) => {
                      const { name: displayName, code } = splitProductCode(product)
                      const inCartQty = cart.find((c) => c.product_id === product.id)?.quantity ?? 0
                      return (
                        <div
                          key={product.id}
                          className="grid grid-cols-[56px_minmax(0,1fr)_auto] sm:grid-cols-[76px_minmax(0,1fr)_auto] items-center gap-3 sm:gap-4 py-3 px-2 hover:bg-muted/50 cursor-pointer"
                          onClick={() => addToCart(product)}
                        >
                          {product.image_url ? (
                            <div className="h-[76px] w-14 sm:h-[100px] sm:w-[76px] rounded-md border border-border bg-white p-0.5">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={product.image_url}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                className="h-full w-full object-contain"
                              />
                            </div>
                          ) : (
                            <div className="flex h-[76px] w-14 sm:h-[100px] sm:w-[76px] flex-col items-center justify-center rounded-md bg-muted text-muted-foreground">
                              <ImageIcon aria-hidden="true" className="size-5" />
                              <span className="mt-1 text-[10px]">画像なし</span>
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="font-medium text-[13px] sm:text-sm break-words text-foreground">{displayName}</p>
                            {code && <p className="mt-1 text-[11px] sm:text-xs break-words text-muted-foreground">{code}</p>}
                            {inCartQty > 0 && (
                              <p className="mt-1 text-[11px] sm:text-xs font-bold text-[#FF6B00]">追加済み ×{inCartQty}</p>
                            )}
                          </div>
                          <div className="flex flex-col items-end gap-1.5">
                            <span className="font-heading text-base sm:text-lg text-[#FF6B00] whitespace-nowrap">
                              {product.price.toLocaleString('ja-JP')}<span className="text-xs font-sans text-muted-foreground ml-0.5">円</span>
                            </span>
                            <Button
                              type="button"
                              size="icon"
                              variant={inCartQty > 0 ? 'default' : 'outline'}
                              className={`h-9 w-9 rounded-full ${inCartQty > 0 ? 'bg-[#FF6B00] hover:bg-[#FF6B00]/90 text-white' : 'border-[#FF6B00]/50 text-[#FF6B00] hover:bg-[#FF6B00]/10'}`}
                              aria-label={`${displayName}を追加`}
                            >
                              <Plus className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      )
                    })}
                    {filteredProducts.length === 0 && (
                      <p className="text-center py-8 text-muted-foreground">
                        商品が見つかりません
                      </p>
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Cart sidebar */}
            <div ref={cartRef}>
              <Card className="md:sticky md:top-20">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <ShoppingCart className="h-5 w-5" />
                    申込リスト（{cart.length}件）
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {cart.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      商品を選択してください
                    </p>
                  ) : (
                    <>
                      {cart.map((item) => (
                        <div key={item.product_id} className="space-y-1">
                          <div className="flex items-start justify-between">
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium truncate">{item.product_name}</p>
                              <p className="text-xs text-muted-foreground">{item.unit_price.toLocaleString()}円</p>
                            </div>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              onClick={() => removeFromCart(item.product_id)}
                            >
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              variant="outline"
                              size="icon"
                              className="h-9 w-9 sm:h-7 sm:w-7"
                              onClick={() => updateQuantity(item.product_id, -1)}
                            >
                              <Minus className="h-3 w-3" />
                            </Button>
                            <Input
                              type="text"
                              inputMode="numeric"
                              pattern="[0-9]*"
                              value={item.quantity}
                              onChange={(e) => {
                                const v = e.target.value.replace(/[^0-9]/g, '')
                                if (v) setQuantity(item.product_id, Number(v))
                              }}
                              onFocus={(e) => e.target.select()}
                              className="w-16 h-9 sm:h-7 text-center text-sm"
                            />
                            <Button
                              variant="outline"
                              size="icon"
                              className="h-9 w-9 sm:h-7 sm:w-7"
                              disabled={isPsa10Product(item.product_id)}
                              title={isPsa10Product(item.product_id) ? 'PSA10商品はお一人様1枚までです' : undefined}
                              onClick={() => updateQuantity(item.product_id, 1)}
                            >
                              <Plus className="h-3 w-3" />
                            </Button>
                            {isPsa10Product(item.product_id) && (
                              <span className="text-[10px] text-muted-foreground whitespace-nowrap">1枚まで</span>
                            )}
                            <span className="ml-auto text-sm font-medium">
                              {(item.unit_price * item.quantity).toLocaleString()}円
                            </span>
                          </div>
                        </div>
                      ))}
                      <Separator />
                      <div className="flex justify-between font-bold">
                        <span>合計</span>
                        <span>{totalAmount.toLocaleString()}円</span>
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>

        )}

        {/* Mobile floating cart bar (Step 0 only) */}
        {step === 0 && cart.length > 0 && (
          <div className="fixed bottom-0 left-0 right-0 md:hidden bg-primary text-primary-foreground shadow-lg z-50 px-5 py-4">
            <button
              type="button"
              className="w-full flex items-center justify-between"
              onClick={() => cartRef.current?.scrollIntoView({ behavior: 'smooth' })}
            >
              <div className="flex items-center gap-3">
                <ShoppingCart className="h-6 w-6" />
                <span className="text-base font-bold">{cart.length}件選択中</span>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-lg font-bold">{totalAmount.toLocaleString()}円</span>
                <span className="text-xs opacity-80">▼ 数量変更</span>
              </div>
            </button>
          </div>
        )}

        {/* Step 2: Customer Info */}
        {step === 1 && (
          <Card className="max-w-2xl mx-auto">
            <CardHeader>
              <CardTitle>お客様情報</CardTitle>
              <CardDescription>
                買取に必要なお客様情報をご入力ください
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {linePrefilled && (
                <div className="rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800">
                  <CheckCircle className="mr-1 inline h-4 w-4" />
                  LINE本人確認済みのため、お客様情報を自動入力しました。内容をご確認ください。
                </div>
              )}

              <div className="space-y-4">
                <h3 className="font-medium">基本情報</h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>お名前 <span className="text-destructive">*</span></Label>
                    <Input
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="山田 太郎"
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>LINE登録名 <span className="text-destructive">*</span></Label>
                    <Input
                      value={customerLineName}
                      onChange={(e) => setCustomerLineName(e.target.value)}
                      placeholder="LINE表示名"
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>生年月日 <span className="text-destructive">*</span></Label>
                    <div className="grid grid-cols-3 gap-2">
                      <Select value={birthYear} onValueChange={setBirthYear}>
                        <SelectTrigger><SelectValue placeholder="年" /></SelectTrigger>
                        <SelectContent>
                          {BIRTH_YEARS.map((y) => (
                            <SelectItem key={y} value={String(y)}>{y}年</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Select value={birthMonth} onValueChange={setBirthMonth}>
                        <SelectTrigger><SelectValue placeholder="月" /></SelectTrigger>
                        <SelectContent>
                          {BIRTH_MONTHS.map((m) => (
                            <SelectItem key={m} value={String(m)}>{m}月</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Select value={birthDay} onValueChange={setBirthDay}>
                        <SelectTrigger><SelectValue placeholder="日" /></SelectTrigger>
                        <SelectContent>
                          {birthDayOptions.map((d) => (
                            <SelectItem key={d} value={String(d)}>{d}日</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {customerBirthDate && customerBirthDate > todayJst && (
                      <p className="text-xs text-destructive">生年月日が未来の日付になっています</p>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label>職業 <span className="text-destructive">*</span></Label>
                    <Select
                      value={occupationSelectValue}
                      onValueChange={(v) => setCustomerOccupation(v === 'その他' ? '' : v)}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="選択してください" />
                      </SelectTrigger>
                      <SelectContent>
                        {OCCUPATIONS.map((o) => (
                          <SelectItem key={o} value={o}>{o}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {occupationSelectValue === 'その他' && (
                      <Input
                        value={customerOccupation}
                        onChange={(e) => setCustomerOccupation(e.target.value)}
                        placeholder="職業を入力してください"
                        required
                      />
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label>電話番号</Label>
                    <Input
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      inputMode="tel"
                      placeholder="090-1234-5678"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>郵便番号</Label>
                    <div className="flex gap-2">
                      <Input
                        value={customerPostalCode}
                        onChange={(e) => {
                          const v = e.target.value
                          setCustomerPostalCode(v)
                          // 7桁揃ったら自動で住所検索
                          if (v.replace(/[^0-9]/g, '').length === 7) lookupAddressByPostal(v)
                        }}
                        placeholder="1500041"
                        inputMode="numeric"
                        maxLength={8}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => lookupAddressByPostal(customerPostalCode)}
                        disabled={postalLookingUp || customerPostalCode.replace(/[^0-9]/g, '').length !== 7}
                      >
                        {postalLookingUp ? '検索中...' : '住所検索'}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">7桁を入力すると都道府県・住所が自動入力されます（番地以降は手入力）</p>
                  </div>
                  <div className="space-y-2">
                    <Label>都道府県 <span className="text-destructive">*</span></Label>
                    <Select
                      value={customerPrefecture}
                      onValueChange={setCustomerPrefecture}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="選択してください" />
                      </SelectTrigger>
                      <SelectContent>
                        {PREFECTURES.map((pref) => (
                          <SelectItem key={pref} value={pref}>{pref}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>住所 <span className="text-destructive">*</span></Label>
                    <Input
                      value={customerAddress}
                      onChange={(e) => setCustomerAddress(e.target.value)}
                      placeholder="渋谷区..."
                      required
                    />
                  </div>
                  <div className="space-y-3 sm:col-span-2">
                    <Label>適格請求書発行事業者ですか？ <span className="text-destructive">*</span></Label>
                    <div className="flex gap-4">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="invoice-issuer"
                          checked={customerNotInvoiceIssuer}
                          onChange={() => { setCustomerNotInvoiceIssuer(true); setInvoiceIssuerNumber('') }}
                          className="accent-primary"
                        />
                        <span>ない</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="invoice-issuer"
                          checked={!customerNotInvoiceIssuer}
                          onChange={() => setCustomerNotInvoiceIssuer(false)}
                          className="accent-primary"
                        />
                        <span>ある</span>
                      </label>
                    </div>
                    {!customerNotInvoiceIssuer && (
                      <div className="space-y-2">
                        <Label>事業者番号</Label>
                        <Input
                          value={invoiceIssuerNumber}
                          onChange={(e) => setInvoiceIssuerNumber(e.target.value)}
                          placeholder="T1234567890123"
                          maxLength={14}
                        />
                        <p className="text-xs text-muted-foreground">T + 13桁の数字で入力してください</p>
                      </div>
                    )}
                  </div>
                </div>

              </div>

              <Separator />

              <div className="space-y-4">
                <h3 className="font-medium">振込先口座情報 <span className="text-destructive">*</span></h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>銀行名 <span className="text-destructive">*</span></Label>
                    <Input
                      value={bankName}
                      onChange={(e) => setBankName(e.target.value)}
                      placeholder="三菱UFJ銀行"
                      required
                      list="bank-names"
                      autoComplete="off"
                    />
                    <datalist id="bank-names">
                      {BANK_NAMES.map((name) => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                  </div>
                  <div className="space-y-2">
                    <Label>支店名 <span className="text-destructive">*</span></Label>
                    <Input
                      value={bankBranch}
                      onChange={(e) => setBankBranch(e.target.value)}
                      placeholder="渋谷支店"
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>口座種別 <span className="text-destructive">*</span></Label>
                    <Select
                      value={bankAccountType}
                      onValueChange={(v) => setBankAccountType(v as '普通' | '当座')}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="普通">普通</SelectItem>
                        <SelectItem value="当座">当座</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>口座番号 <span className="text-destructive">*</span></Label>
                    <Input
                      value={bankAccountNumber}
                      onChange={(e) => setBankAccountNumber(e.target.value)}
                      placeholder="1234567"
                      maxLength={8}
                      required
                    />
                  </div>
                  <div className="space-y-2 sm:col-span-2">
                    <Label>口座名義（カタカナ） <span className="text-destructive">*</span></Label>
                    <Input
                      value={bankAccountHolder}
                      onChange={(e) => setBankAccountHolder(e.target.value)}
                      placeholder="ヤマダ タロウ"
                      required
                    />
                  </div>
                </div>
              </div>

            </CardContent>
          </Card>
        )}

        {/* Step 3: Confirmation */}
        {step === 2 && (
          <Card className="max-w-2xl mx-auto">
            <CardHeader>
              <CardTitle>申込内容の確認</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              <div>
                <h3 className="font-medium mb-3">買取商品</h3>
                <div className="space-y-2">
                  {cart.map((item) => (
                    <div key={item.product_id} className="flex justify-between text-sm">
                      <span>
                        {item.product_name}
                        <Badge variant="outline" className="ml-2">{item.category_name}</Badge>
                        <span className="text-muted-foreground ml-2">x{item.quantity}</span>
                      </span>
                      <span className="font-medium">
                        {(item.unit_price * item.quantity).toLocaleString()}円
                      </span>
                    </div>
                  ))}
                  <Separator />
                  <div className="flex justify-between font-bold text-lg">
                    <span>合計見積金額</span>
                    <span>{totalAmount.toLocaleString()}円</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    ※ 実際の買取金額は検品後に確定します
                  </p>
                  <p className="text-xs font-bold text-red-600">
                    ※ 買取お申し込み後のお客様都合によるキャンセル・返品はできません
                  </p>
                </div>
              </div>

              <Separator />

              <div>
                <h3 className="font-medium mb-3">宛先</h3>
                {(() => {
                  const selectedOffice = offices.find((o) => o.id === selectedOfficeId)
                  return selectedOffice ? (
                    <div className="text-sm space-y-1">
                      <p className="font-medium">買取スクエア</p>
                      <p className="text-muted-foreground">〒{selectedOffice.postal_code}</p>
                      <p className="text-muted-foreground">{selectedOffice.address}</p>
                      {selectedOffice.phone && (
                        <p className="text-muted-foreground">TEL: {selectedOffice.phone}</p>
                      )}
                    </div>
                  ) : null
                })()}
                {arQualityEnabled && cart.some(item => item.product_name.includes('AR')) && (
                  <p className="text-sm mt-2">買取種別: <span className="font-medium">{selectedBuybackType === 'ar_quality' ? '美品査定希望' : '最低保証'}</span></p>
                )}
                {shippedDate && (
                  <p className="text-sm mt-2">発送日: <span className="font-medium">{shippedDate}</span></p>
                )}
              </div>

              <Separator />

              <div>
                <h3 className="font-medium mb-3">お客様情報</h3>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">お名前</dt>
                  <dd>{customerName}</dd>
                  <dt className="text-muted-foreground">LINE登録名</dt>
                  <dd>{customerLineName}</dd>
                  <dt className="text-muted-foreground">生年月日</dt>
                  <dd>{customerBirthDate}</dd>
                  <dt className="text-muted-foreground">職業</dt>
                  <dd>{customerOccupation}</dd>
                  {customerPhone && (
                    <>
                      <dt className="text-muted-foreground">電話番号</dt>
                      <dd>{customerPhone}</dd>
                    </>
                  )}
                  {customerPrefecture && (
                    <>
                      <dt className="text-muted-foreground">都道府県</dt>
                      <dd>{customerPrefecture}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">住所</dt>
                  <dd>{customerAddress}</dd>
                  <dt className="text-muted-foreground">適格請求書発行事業者</dt>
                  <dd>
                    {customerNotInvoiceIssuer ? 'なし' : `あり (${invoiceIssuerNumber})`}
                  </dd>
                </dl>
              </div>

              <Separator />

              <div>
                <h3 className="font-medium mb-3">振込先口座</h3>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">銀行名</dt>
                  <dd>{bankName} {bankBranch}</dd>
                  <dt className="text-muted-foreground">口座</dt>
                  <dd>{bankAccountType} {bankAccountNumber}</dd>
                  <dt className="text-muted-foreground">名義</dt>
                  <dd>{bankAccountHolder}</dd>
                </dl>
              </div>

              {needsKyc && (
                <>
                  <Separator />
                  <div>
                    <h3 className="font-medium mb-3">本人確認</h3>
                    {kycStatus === 'checking' ? (
                      <p className="text-sm text-muted-foreground">確認状況を照会しています...</p>
                    ) : kycStatus === 'verified' ? (
                      <div className="rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800">
                        <CheckCircle className="mr-1 inline h-4 w-4" />
                        本人確認済みです。書類の撮影・同梱は不要です。
                      </div>
                    ) : kycStatus === 'submitted' ? (
                      <div className="rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800">
                        <CheckCircle className="mr-1 inline h-4 w-4" />
                        本人確認書類の撮影が完了しました。このまま申込を確定してください。
                      </div>
                    ) : (
                      <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3">
                        <p className="text-sm text-amber-800">
                          {kycStatus === 'recapture' ? '本人確認書類の再登録が必要です。新しく撮影してください。' : '本人確認書類を撮影してください。'}撮影できない場合は、下の「本人確認待ち」で仮受付できます。紙の書類で確認をご希望の場合は、必要書類を公式LINEでご確認ください。
                        </p>
                        <Button type="button" onClick={() => setShowKycDialog(true)} className="w-full">
                          本人確認書類を撮影する
                        </Button>
                      </div>
                    )}
                    {!kycDone && (
                      <label className="mt-3 flex items-start gap-2 rounded-md border border-amber-300 p-3 text-sm">
                        <input type="checkbox" checked={deferKyc} onChange={e => setDeferKyc(e.target.checked)} className="mt-1" />
                        <span>撮影できないため「本人確認待ち」で仮受付する。商品・申込内容は保存されます。本人確認の承認が完了するまで、振込・現金でのお支払いはできません。</span>
                      </label>
                    )}
                  </div>
                </>
              )}

            </CardContent>
          </Card>
        )}

        {/* Error display */}
        {submitError && (
          <div className="max-w-2xl mx-auto mt-4 p-4 bg-red-50 border border-red-300 rounded-lg text-red-800 text-sm">
            <p className="font-bold">エラーが発生しました:</p>
            <p className="mt-1">{submitError}</p>
          </div>
        )}

        {/* Navigation */}
        <div className="flex justify-between mt-8 max-w-2xl mx-auto">
          <Button
            variant="outline"
            onClick={() => setStep(step - 1)}
            disabled={step === 0}
          >
            <ArrowLeft className="h-4 w-4 mr-1" />
            戻る
          </Button>
          {step < 2 ? (
            <Button
              onClick={() => setStep(step + 1)}
              disabled={!canProceed()}
              size="lg"
            >
              次へ
              <ArrowRight className="h-4 w-4 ml-1" />
            </Button>
          ) : (
            <Button
              onClick={handleSubmit}
              disabled={loading || (needsKyc && !kycDone && !deferKyc)}
              size="lg"
              className="text-base px-8"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  送信中...
                </>
              ) : deferKyc && !kycDone ? (
                '本人確認待ちで仮受付する'
              ) : needsKyc && !kycDone ? (
                '本人確認の撮影後に確定できます'
              ) : (
                <>
                  <Send className="h-4 w-4 mr-2" />
                  申込を確定する
                </>
              )}
            </Button>
          )}
        </div>
      </div>

      {/* 本人確認（eKYC）撮影ダイアログ */}
      <Dialog open={showKycDialog} onOpenChange={setShowKycDialog}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>本人確認書類の撮影</DialogTitle>
            <DialogDescription>
              {customerName} 様の本人確認を行います
            </DialogDescription>
          </DialogHeader>
          {showKycDialog && (
            <KycFlow
              initialName={customerName}
              lineIdToken={liff?.idToken || undefined}
              onComplete={(id) => {
                setKycRequestId(id)
                setKycStatus('submitted')
                setKycName(customerName)
                setShowKycDialog(false)
                toast.success('本人確認書類の撮影が完了しました')
              }}
            />
          )}
          <Button type="button" variant="outline" onClick={() => { setShowKycDialog(false); setDeferKyc(true) }}>
            撮影できないため仮受付に切り替える
          </Button>
        </DialogContent>
      </Dialog>

      {/* 買取種別選択ダイアログ */}
      <Dialog open={showBuybackDialog} onOpenChange={setShowBuybackDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl">買取種別を選択してください</DialogTitle>
            <DialogDescription>
              AR商品がカートに含まれています。ご希望の買取種別をお選びください。
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-4">
            {([
              { value: 'minimum_guarantee' as const, label: '最低保証', description: '最低保証価格での買取' },
              { value: 'ar_quality' as const, label: '美品査定希望', description: '美品査定による買取（査定額が変動します）' },
            ]).map((option) => (
              <div
                key={option.value}
                className={`cursor-pointer rounded-lg border-2 p-5 transition-colors ${
                  selectedBuybackType === option.value
                    ? 'border-primary bg-primary/5'
                    : 'border-border hover:border-primary/50'
                }`}
                onClick={() => {
                  setSelectedBuybackType(option.value)
                  setShowBuybackDialog(false)
                }}
              >
                <div className="flex items-center gap-3">
                  <div className={`h-5 w-5 rounded-full border-2 flex items-center justify-center ${
                    selectedBuybackType === option.value ? 'border-primary' : 'border-muted-foreground'
                  }`}>
                    {selectedBuybackType === option.value && (
                      <div className="h-3 w-3 rounded-full bg-primary" />
                    )}
                  </div>
                  <div>
                    <span className="font-bold text-lg">{option.label}</span>
                    <p className="text-sm text-muted-foreground mt-0.5">{option.description}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Footer />
    </div>
  )
}
