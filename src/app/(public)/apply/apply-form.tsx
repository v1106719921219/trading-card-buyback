'use client'
import { LineIntakeTerms } from '@/components/public/line-intake-terms'
import { notice as chibaNotice, intakeConsent, type IntakeConsent } from '@/lib/square-line/estimate'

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
import { OFFICIAL_LINE_BASIC_ID } from '@/lib/constants'
import { beginLineIntake, submitLineIntake } from '@/actions/line-intake'
import { createOrder } from '@/actions/orders'
import { ItemEditor } from '@/components/public/line-revision'
import type {Item} from '@/lib/square-line/estimate'
import { getLinePrefillByIdToken } from '@/actions/customers'
import { checkKycForApply, getEkycRolloutEnabled } from '@/actions/kyc'
import { checkCorporateRegistration, getCorporateApplyEnabled, startCorporateRegistration, uploadBusinessCard, uploadCorporateRegistryFile } from '@/actions/corporate'
import { INVOICE_NUMBER_PATTERN } from '@/lib/validators/order'
import { shrinkImageForUpload } from '@/lib/shrink-image'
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
  // 直近の注文が法人申込だった場合の法人情報（自動入力用）
  corporate?: {
    corporate_name: string
    corporate_number: string | null
    corporate_prefecture: string
    corporate_address: string
    corporate_applicant_role: 'representative' | 'employee'
  } | null
}

const MAX_REGISTRY_FILES = 6
const MAX_BUSINESS_CARD_FILES = 2
const MAX_REGISTRY_FILE_BYTES = 10 * 1024 * 1024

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
  intake?: { start:boolean; token: string; code: string; before:Item[]; catalog:Item[] }
  arQualityEnabled?: boolean
  fromLine?: boolean
  initialCart?: CartItem[]
  prefillCustomer?: PrefillCustomer | null
  lineUserToken?: string | null
  defaultOfficeId?: string
  /** 持ち込み買取用リンクのトークン。あるときは商品を選ばずに申込できる（明細は来店後にスタッフが入力） */
  walkInToken?: string | null
  /** 持ち込み用リンクで開いたが期限切れだった */
  walkInExpired?: boolean
}

export function ApplyForm({ intake, quoteToken, initialCategories, initialProducts, initialSubcategories, initialOffices, priceDate, priceAt, priceLockedAt, priceLockExpired, showAll, arQualityEnabled, fromLine, initialCart, prefillCustomer, lineUserToken, defaultOfficeId, walkInToken, walkInExpired }: ApplyFormProps) {
  const walkIn = !!walkInToken
  const router = useRouter()
  const [step, setStep] = useState(intake ? 1 : 0)
  const [editingItems,setEditingItems]=useState(false)
  const [editedItems,setEditedItems]=useState<Item[]|null>(null)
  const [chatUrl,setChatUrl]=useState('')
  const [startError,setStartError]=useState('')
  function openChat(text:string){
    const url='https://line.me/R/oaMessage/'+encodeURIComponent(OFFICIAL_LINE_BASIC_ID)+'/?'+encodeURIComponent(text)
    setChatUrl(url)
    window.location.assign(url)
  }
  const [intakeDone, setIntakeDone] = useState(false)
  const [prefillReady, setPrefillReady] = useState(!intake)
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
  const [reviewRequired, setReviewRequired] = useState(false)
  const [reviewedDetails, setReviewedDetails] = useState<string | null>(null)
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
  async function lookupAddressByPostal(raw: string, target: 'customer' | 'corporate' = 'customer') {
    const zip = raw.replace(/[^0-9]/g, '')
    if (zip.length !== 7) return
    setPostalLookingUp(true)
    try {
      const res = await fetch(`https://zipcloud.ibsnet.co.jp/api/search?zipcode=${zip}`)
      const json = await res.json()
      const r = json?.results?.[0]
      if (r && target === 'corporate') {
        setCorporatePrefecture(r.address1 || '')
        setCorporateAddress(`${r.address2 || ''}${r.address3 || ''}`)
      } else if (r) {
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

  // --- 法人申込 ---
  // 申込者本人（代表者または従業員）の情報は上の「お客様情報」に入れ、本人確認（eKYC）も本人の身分証で今までどおり行う。
  // 法人の確認は登記簿（履歴事項全部証明書）の画像で行い、同じ法人の 2 回目以降はアップロードを省略できる。
  const [corporateEnabled, setCorporateEnabled] = useState(false)
  useEffect(() => { getCorporateApplyEnabled().then(setCorporateEnabled) }, [])
  const [applicantType, setApplicantType] = useState<'individual' | 'corporate'>(prefillCustomer?.corporate ? 'corporate' : 'individual')
  const [corporateRole, setCorporateRole] = useState<'representative' | 'employee'>(prefillCustomer?.corporate?.corporate_applicant_role ?? 'representative')
  const [corporateName, setCorporateName] = useState(prefillCustomer?.corporate?.corporate_name ?? '')
  const [corporateNumber, setCorporateNumber] = useState(prefillCustomer?.corporate?.corporate_number ?? '')
  const [corporatePostalCode, setCorporatePostalCode] = useState('')
  const [corporatePrefecture, setCorporatePrefecture] = useState(prefillCustomer?.corporate?.corporate_prefecture ?? '')
  const [corporateAddress, setCorporateAddress] = useState(prefillCustomer?.corporate?.corporate_address ?? '')
  // 法人申込では職業の代わりに役職（従業員は部署・役職）を聞き、台帳の職業として記録する
  const [corporatePosition, setCorporatePosition] = useState(prefillCustomer?.corporate ? prefillCustomer.customer_occupation ?? '' : '')
  const [sameAsCorporateAddress, setSameAsCorporateAddress] = useState(false)
  const [registryFiles, setRegistryFiles] = useState<File[]>([])
  // 従業員（担当者）の名刺。任意
  const [businessCardFiles, setBusinessCardFiles] = useState<File[]>([])
  // 同じ法人の登記簿が確認済み（2 回目以降）か。確認済みならアップロードは不要
  const [registryApproved, setRegistryApproved] = useState(false)
  // 確認済みでも、変更があるので新しい登記簿を出す場合
  const [registryResubmit, setRegistryResubmit] = useState(false)
  // 送信済みの登記簿の登録（申込の確定に失敗してやり直すとき、同じ内容なら送り直さない）
  const uploadedRegistry = useRef<{ key: string; id: string } | null>(null)

  const isCorporate = corporateEnabled && applicantType === 'corporate'
  const isEmployee = isCorporate && corporateRole === 'employee'
  const applicantLabel = isEmployee ? '担当者' : '代表者'
  const useCorporateAddress = isCorporate && !isEmployee && sameAsCorporateAddress
  const effectivePrefecture = useCorporateAddress ? corporatePrefecture : customerPrefecture
  const effectiveAddress = useCorporateAddress ? corporateAddress : customerAddress
  const effectiveOccupation = isCorporate ? corporatePosition : customerOccupation
  const needsRegistryUpload = isCorporate && (!registryApproved || registryResubmit)
  const invoiceNumberValid = INVOICE_NUMBER_PATTERN.test(invoiceIssuerNumber.trim())

  function addBusinessCardFiles(list: FileList | null) {
    if (!list) return
    const next = [...businessCardFiles]
    for (const file of Array.from(list)) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { toast.error('名刺は写真（JPEG・PNG）でアップロードしてください'); continue }
      if (file.size > MAX_REGISTRY_FILE_BYTES) { toast.error('写真は1枚10MB以下にしてください'); continue }
      if (next.length >= MAX_BUSINESS_CARD_FILES) { toast.error(`名刺の写真は${MAX_BUSINESS_CARD_FILES}枚までです`); break }
      next.push(file)
    }
    setBusinessCardFiles(next)
  }

  function addRegistryFiles(list: FileList | null) {
    if (!list) return
    const next = [...registryFiles]
    for (const file of Array.from(list)) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { toast.error('登記簿は写真（JPEG・PNG）でアップロードしてください'); continue }
      if (file.size > MAX_REGISTRY_FILE_BYTES) { toast.error('写真は1枚10MB以下にしてください'); continue }
      if (next.length >= MAX_REGISTRY_FILES) { toast.error(`登記簿の写真は${MAX_REGISTRY_FILES}枚までです`); break }
      next.push(file)
    }
    setRegistryFiles(next)
  }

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
        // 法人申込の入力（登記簿の写真は端末に保存しないので、復元後に選び直してもらう）
        if (d.applicantType === 'corporate' || d.applicantType === 'individual') setApplicantType(d.applicantType)
        if (d.corporateRole === 'representative' || d.corporateRole === 'employee') setCorporateRole(d.corporateRole)
        if (d.corporateName) setCorporateName(d.corporateName)
        if (d.corporateNumber) setCorporateNumber(d.corporateNumber)
        if (d.corporatePrefecture) setCorporatePrefecture(d.corporatePrefecture)
        if (d.corporateAddress) setCorporateAddress(d.corporateAddress)
        if (d.corporatePosition) setCorporatePosition(d.corporatePosition)
        if (typeof d.sameAsCorporateAddress === 'boolean') setSameAsCorporateAddress(d.sameAsCorporateAddress)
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
          applicantType, corporateRole, corporateName, corporateNumber, corporatePrefecture, corporateAddress, corporatePosition, sameAsCorporateAddress,
          // カート（価格は保存せず復元時に引き直す）・進行位置・発送先/発送日
          cartItems: cart.map((c) => ({ product_id: c.product_id, quantity: c.quantity })),
          step, selectedOfficeId, shippedDate,
          savedAt: Date.now(),
        }))
      } catch {}
    }, 500)
    return () => clearTimeout(t)
  }, [draftUserId, customerName, customerLineName, customerPhone, customerBirthDate, customerOccupation, customerPrefecture, customerAddress, customerPostalCode, customerNotInvoiceIssuer, invoiceIssuerNumber, bankName, bankBranch, bankAccountType, bankAccountNumber, bankAccountHolder, applicantType, corporateRole, corporateName, corporateNumber, corporatePrefecture, corporateAddress, corporatePosition, sameAsCorporateAddress, cart, step, selectedOfficeId, shippedDate])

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
    corporate?: PrefillCustomer['corporate']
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
    if (data.corporate) {
      setApplicantType('corporate')
      setCorporateRole(data.corporate.corporate_applicant_role)
      setCorporateName(data.corporate.corporate_name)
      setCorporateNumber(data.corporate.corporate_number || '')
      setCorporatePrefecture(data.corporate.corporate_prefecture)
      setCorporateAddress(data.corporate.corporate_address)
      setCorporatePosition(data.customer_occupation || '')
    }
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

  const currentDetails = JSON.stringify([applicantType, customerName, effectivePrefecture, effectiveAddress,
    bankName, bankBranch, bankAccountType, bankAccountNumber, bankAccountHolder])
  const needsReview = reviewRequired && reviewedDetails !== currentDetails

  function canProceed() {
    if (step === 0) return (walkIn || cart.length > 0) && !!selectedOfficeId
    if (step === 1) {
      return (
        customerName.trim() &&
        customerLineName.trim() &&
        customerBirthDate &&
        customerBirthDate <= todayJst &&
        effectiveOccupation.trim() &&
        effectivePrefecture &&
        effectiveAddress.trim() &&
        // 適格請求書発行事業者「はい」のときは登録番号（T + 13桁）が必須
        (customerNotInvoiceIssuer || invoiceNumberValid) &&
        (!isCorporate || (
          corporateName.trim() &&
          corporatePrefecture &&
          corporateAddress.trim() &&
          (!corporateNumber.trim() || /^[0-9]{13}$/.test(corporateNumber.trim())) &&
          (!needsRegistryUpload || registryFiles.length > 0)
        )) &&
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
    let live=true
    initLiff().then(async (state) => {
      if(!live)return
      setLiff(state)
      // idTokenのsub（LINE本人ID）を取り出し、一時保存を本人単位にするためのキーにする
      if (state.idToken) {
        try {
          const payload = state.idToken.split('.')[1]
          const sub = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).sub
          if (sub && !intake) setDraftUserId(String(sub))
        } catch {}
      }
      // LINE連携済み＋eKYC済みの本人なら、過去情報を安全に自動入力
      if (state.inLiff && state.idToken) {
        if(intake?.start){
          const result=await beginLineIntake(intake.token,state.idToken).catch(()=>({error:'登録情報を確認できませんでした。',lineText:undefined}))
          if(!live)return
          if(result.error){setStartError(result.error);return}
          if(result.lineText){openChat(result.lineText);return}
        }
        const data = await getLinePrefillByIdToken(state.idToken).catch(()=>null)
        if (data && !('bank_account_number' in data)) {
          // Identity-only transfer: preserve the draft and keep the customer form open.
          setCustomerName(current=>current || data.customer_name || '')
        } else if (data) {
          if ('reviewRequired' in data && data.reviewRequired) {
            setReviewRequired(true)
            // A restored draft may have opened the final step before LINE authentication.
            setStep(current => Math.min(current, 1))
          }
          fillCustomerFields(data)
          setLinePrefilled(true)
        }
      }
      setPrefillReady(true)
    })
    return ()=>{live=false}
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

  // 法人申込: 同じ LINE 本人・同じ法人名・同じ住所の登記簿が確認済みなら、今回のアップロードを省略できる
  useEffect(() => {
    const token = liff?.idToken
    if (!isCorporate || !token || !corporateName.trim() || !corporatePrefecture || !corporateAddress.trim()) {
      setRegistryApproved(false)
      return
    }
    let cancelled = false
    const t = setTimeout(() => {
      checkCorporateRegistration(token, { corporate_name: corporateName, corporate_prefecture: corporatePrefecture, corporate_address: corporateAddress })
        .then((approved) => { if (!cancelled) setRegistryApproved(approved) })
        .catch(() => { if (!cancelled) setRegistryApproved(false) })
    }, 600)
    return () => { cancelled = true; clearTimeout(t) }
  }, [isCorporate, liff?.idToken, corporateName, corporatePrefecture, corporateAddress])
  useEffect(() => { if (!registryApproved) setRegistryResubmit(false) }, [registryApproved])

  // 本人確認方法はフォームでは選ばせず、撮影(eKYC)の中で選ぶ。展開フラグONなら常にeKYC必須
  const needsKyc = !!intake || ekycRollout
  const [deferKyc, setDeferKyc] = useState(false)
  const kycDone = (kycStatus === 'verified' || kycStatus === 'submitted') && (!intake || kycName===customerName)
  const intakeReady=!!(intake && prefillReady && canProceed())

  const recapturePromptedName = useRef<string | null>(null)
  useEffect(() => {
    if ((step !== 2 && !intakeReady) || !needsKyc || showKycDialog) return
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
  }, [step, intakeReady, needsKyc, liff?.idToken, customerName, showKycDialog, kycRequestId, kycName])

  const confirmationLabel = intake?.start ? '同意してLINEを開く' : intake ? '同意して申し込む' : '申込を確定する'
  async function handleSubmit(consent: IntakeConsent | false) {
    if (submittingRef.current || needsReview) return
    submittingRef.current = true
    setLoading(true)
    setSubmitError(null)

    try {
      // 法人申込: 先に登記簿の写真を送り、その登録IDを申込に付ける（確認済みの 2 回目以降は送らない）
      let registrationId: string | undefined
      if (isCorporate && needsRegistryUpload) {
        const fail = (message: string) => {
          setLoading(false)
          submittingRef.current = false
          setSubmitError(message)
          toast.error(message)
        }
        if (registryFiles.length === 0) return fail('登記簿（履歴事項全部証明書）の写真をアップロードしてください')
        const key = JSON.stringify([corporateName, corporateNumber, corporatePrefecture, corporateAddress, registryFiles.map((f) => [f.name, f.size, f.lastModified])])
        if (uploadedRegistry.current?.key === key) {
          registrationId = uploadedRegistry.current.id
        } else {
          const started = await startCorporateRegistration({
            corporate_name: corporateName, corporate_number: corporateNumber.trim(),
            corporate_prefecture: corporatePrefecture, corporate_address: corporateAddress,
            line_id_token: liff?.inLiff ? liff.idToken || undefined : undefined,
          })
          if ('error' in started) return fail(started.error ?? '登記簿の登録を開始できませんでした')
          for (const file of registryFiles) {
            const body = new FormData()
            body.set('registration_id', started.id)
            body.set('file', await shrinkImageForUpload(file), 'registry.jpg')
            const uploaded = await uploadCorporateRegistryFile(body)
            if (uploaded.error) return fail(uploaded.error)
          }
          uploadedRegistry.current = { key, id: started.id }
          registrationId = started.id
        }
      }

      const register: (data:Parameters<typeof createOrder>[0])=>Promise<{error?:string; lineText?:string; order_number?:string; office_id?:string}> =
        intake ? data=>submitLineIntake(intake.token,data,consent,!!editedItems) : createOrder
      const result = await register({
        quote_token: quoteToken,
        // 持ち込みは商品なしで送る（下書きから復元されたカートがあっても送らない）
        items: walkIn ? [] : cart.map(({ product_id, product_name, unit_price, quantity }) => ({
          product_id,
          product_name,
          unit_price,
          quantity,
        })),
        walk_in_token: walkInToken || undefined,
        customer: {
          customer_name: customerName,
          customer_line_name: customerLineName,
          customer_phone: customerPhone || '',
          customer_birth_date: customerBirthDate,
          customer_occupation: effectiveOccupation,
          customer_prefecture: effectivePrefecture as typeof PREFECTURES[number],
          customer_address: effectiveAddress,
          customer_not_invoice_issuer: customerNotInvoiceIssuer,
          invoice_issuer_number: customerNotInvoiceIssuer ? '' : invoiceIssuerNumber.trim(),
          bank_name: bankName,
          bank_branch: bankBranch,
          bank_account_type: bankAccountType,
          bank_account_number: bankAccountNumber,
          bank_account_holder: bankAccountHolder,
        },
        corporate: isCorporate ? {
          corporate_name: corporateName,
          corporate_number: corporateNumber.trim(),
          corporate_prefecture: corporatePrefecture as typeof PREFECTURES[number],
          corporate_address: corporateAddress,
          applicant_role: corporateRole,
          registration_id: registrationId,
        } : undefined,
        office_id: selectedOfficeId,
        shipped_date: walkIn ? undefined : shippedDate || undefined,
        price_date: priceDate || undefined,
        buyback_type: !intake && !walkIn && cart.some(item => item.product_name.includes('AR')) ? (arQualityEnabled ? selectedBuybackType : 'minimum_guarantee') : undefined,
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

      if (intake) {
        if(result.lineText){openChat(result.lineText);return}
        setIntakeDone(true)
        window.scrollTo(0,0)
        return
      }
      // 名刺（任意）。申込は確定済みなので、送れなくても申込はそのまま完了にする
      if (isEmployee && businessCardFiles.length > 0) {
        let cardFailed = false
        for (const file of businessCardFiles) {
          try {
            const body = new FormData()
            body.set('order_number', result.order_number ?? '')
            if (liff?.inLiff && liff.idToken) body.set('line_id_token', liff.idToken)
            body.set('file', await shrinkImageForUpload(file), 'card.jpg')
            const uploaded = await uploadBusinessCard(body)
            if (uploaded.error) cardFailed = true
          } catch {
            cardFailed = true
          }
        }
        if (cardFailed) toast.warning('お申し込みは完了しましたが、名刺の写真を送信できませんでした。必要な場合は公式LINEからお送りください')
      }

      // 申込完了したら一時保存を消す
      try { if (draftUserId) localStorage.removeItem(draftKey(draftUserId)) } catch {}
      router.push(`/apply/complete?order_number=${result.order_number}&office_id=${result.office_id}${walkIn ? '&walkin=1' : ''}`)
    } catch (e) {
      setLoading(false)
      submittingRef.current = false
      const msg = e instanceof Error ? e.message : '不明なエラー'
      setSubmitError(msg)
      toast.error(msg)
    }
  }

  if(intake && chatUrl)return <main className="mx-auto max-w-lg space-y-4 p-6">
    <h1 className="text-xl font-bold">LINEで送信してください</h1>
    <p>トークに入力された内容を変えずに「送信」を押すと、お申し込みが完了します。スタッフの承認後に発送先をお知らせします。</p>
    <a href={chatUrl} className="block rounded-lg bg-emerald-700 p-3 text-center font-bold text-white">公式LINEを開く</a>
  </main>
  if(intake && startError)return <main className="mx-auto max-w-lg space-y-4 p-6">
    <p role="alert">{startError}</p>
    <button className="underline" onClick={()=>window.location.reload()}>再読み込み</button>
  </main>
  if(intake && editingItems)return <main className="mx-auto max-w-xl p-4">
    <ItemEditor before={editedItems??intake.before} catalog={intake.catalog} busy={false} label="この明細で申込画面に戻る"
      cancel={()=>setEditingItems(false)} save={next=>{
        setEditedItems(next)
        setCart(next.map(i=>({product_id:i.id,product_name:i.name,quantity:i.qty,unit_price:i.price,category_name:i.sub||i.category})))
        setEditingItems(false)
        window.scrollTo(0,0)
      }}/>
  </main>
  if (intake && intakeDone) return <main className="mx-auto max-w-lg px-5 py-10">
    <CheckCircle className="mb-4 h-10 w-10 text-emerald-700" />
    <h1 className="text-xl font-bold">お申し込みを受け付けました</h1>
    <p className="mt-3 font-bold">申込番号 {intake.code}　承認待ち</p>
    <p className="mt-3">この画面を閉じて、公式LINEの案内をお待ちください。再度のお申し込みは不要です。</p>
    <p className="mt-4 rounded-lg bg-orange-50 p-4 font-bold text-orange-900">発送先の案内が届くまで、商品を発送しないでください。</p>
  </main>
  if (intake && !prefillReady) return <main className="p-6 text-center" role="status">LINEの登録情報を確認しています…</main>
  if (intake && !liff?.idToken) return <main className="mx-auto max-w-lg p-6">スマートフォンのLINEアプリで開いてください。<a className="block py-3 font-bold underline" href={'https://liff.line.me/2011335597-TeRNC7Jm?from=line&ks_start='+encodeURIComponent(intake.token)}>LINEで開く</a></main>
  return (
    <div className="min-h-screen bg-muted/50">
      <Header />

      {/* Steps indicator */}
      <div className="max-w-4xl mx-auto px-4 py-6">
        <div className="flex items-center justify-center gap-2 sm:gap-4 mb-4">
          {!intake && STEPS.map((s0, i) => {
            const s = walkIn && i === 0 ? { ...s0, label: '持ち込み先' } : s0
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
        {walkInExpired && (
          <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            お持ち込み用リンクの有効期限が切れています。お手数ですが、公式LINEで新しいリンクをお受け取りください。
          </div>
        )}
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

        {intake && <div className="mx-auto mb-5 max-w-2xl rounded-lg border bg-white p-4">
          <button className="mb-3 w-full rounded-lg border border-orange-300 p-3 text-sm font-bold text-orange-900" disabled={loading}
            onClick={()=>{setEditingItems(true);window.scrollTo(0,0)}}>商品・数量を変更する</button>
          <p className="font-bold">申込番号 {intake.code}　{cart.length}種類・計{cart.reduce((n,i)=>n+i.quantity,0)}点　{totalAmount.toLocaleString()}円</p>
          <p className="mt-1 text-sm">商品と数量は入力済みです。申込後、スタッフが承認したらLINEで発送先をご案内します。</p>
          {step===1&&<details className="mt-2 text-sm"><summary className="cursor-pointer font-bold">商品明細を見る</summary>
            {cart.map(i=><p key={i.product_id} className="mt-2 border-t pt-2">{i.product_name}<br/>{i.unit_price.toLocaleString()}円 × {i.quantity}点 ＝ {(i.unit_price*i.quantity).toLocaleString()}円</p>)}</details>}
        </div>}
        {/* セクションヘッダー */}
        <div className="text-center mb-8">
          <h2 className="text-xl font-bold">
            {step === 0 && (walkIn ? 'お持ち込み先を選択してください' : '商品を選択してください')}
            {step === 1 && (intake && customerLoaded ? '登録情報をご確認ください' : 'お客様情報を入力してください')}
            {step === 2 && '申込内容をご確認ください'}
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            {step === 0 && (walkIn ? '商品の入力は不要です。ご来店時にスタッフが確認します' : '買取を希望する商品を選んでカートに追加してください')}
            {step === 1 && '買取に必要なお客様情報をご入力ください'}
            {step === 2 && `内容に問題がなければ「${confirmationLabel}」を押してください`}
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
                    {walkIn ? 'お持ち込み先' : officeLocked ? '発送先' : '発送先の選択'}
                  </CardTitle>
                  <CardDescription>
                    {walkIn
                      ? '商品をお持ち込みいただく事務所を選択してください'
                      : officeLocked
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
                            <p className="font-medium">{office.address?.trimStart().startsWith('千葉県') ? '千葉' : office.address.match(/^.+?[都道府県]/)?.[0] ?? office.name}</p>
                            {!walkIn && office.id===selectedOfficeId && office.address?.trimStart().startsWith('千葉県') && <p role="note" className="mt-2 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm font-bold text-red-800">{chibaNotice}</p>}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>

              {/* 買取種別（AR商品がカートにある場合、選択済みの種別を表示） */}
              {!walkIn && arQualityEnabled && cart.some(item => item.product_name.includes('AR')) && (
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

              {walkIn && (
                <Card className="border-primary/30 bg-primary/5">
                  <CardContent className="pt-6 space-y-2 text-sm">
                    <p className="font-bold text-base">お持ち込み買取のお申し込みです</p>
                    <p>商品の入力は不要です。お持ち込みいただいた商品をスタッフが確認し、買取内容を登録します。</p>
                    <p>次の画面で、お客様情報とお振込先の口座をご入力ください。</p>
                  </CardContent>
                </Card>
              )}

              {!walkIn && (<>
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
              </>)}
            </div>

            {/* Cart sidebar */}
            <div ref={cartRef} className={walkIn ? 'hidden' : undefined}>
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
        {step === 0 && !walkIn && cart.length > 0 && (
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
                  {reviewRequired
                    ? 'キャンセル済みの申込情報を自動入力しました。住所や振込先に変更があれば、ここで修正してください。'
                    : 'LINE本人確認済みのため、お客様情報を自動入力しました。内容をご確認ください。'}
                </div>
              )}

              {corporateEnabled && (
                <div className="space-y-3">
                  <h3 className="font-medium">お申し込みの区分 <span className="text-destructive">*</span></h3>
                  <div className="grid grid-cols-2 gap-3">
                    <label className={`block cursor-pointer rounded-lg border-2 px-3.5 py-3 ${applicantType === 'individual' ? 'border-primary bg-primary/5' : 'border-border'}`}>
                      <input type="radio" name="applicant-type" className="sr-only" checked={applicantType === 'individual'} onChange={() => setApplicantType('individual')} />
                      <span className="block font-semibold">個人</span>
                      <span className="block text-xs text-muted-foreground">個人名義の口座へお振込み</span>
                    </label>
                    <label className={`block cursor-pointer rounded-lg border-2 px-3.5 py-3 ${applicantType === 'corporate' ? 'border-primary bg-primary/5' : 'border-border'}`}>
                      <input type="radio" name="applicant-type" className="sr-only" checked={applicantType === 'corporate'} onChange={() => setApplicantType('corporate')} />
                      <span className="block font-semibold">法人</span>
                      <span className="block text-xs text-muted-foreground">法人名義の口座へお振込み</span>
                    </label>
                  </div>
                </div>
              )}

              {isCorporate && (
                <>
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    <p className="font-semibold">法人でのお申し込みについて</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5">
                      <li>代表者の方、または従業員（担当者）の方がお申し込みいただけます。</li>
                      <li>本人確認は、お申し込みされるご本人の身分証で行います。</li>
                      <li>お振込み先は、法人名義の口座に限ります。</li>
                      <li>登記簿（履歴事項全部証明書）の写真のアップロードが必要です。</li>
                    </ul>
                  </div>

                  <div className="space-y-3">
                    <h3 className="font-medium">お申し込みされる方 <span className="text-destructive">*</span></h3>
                    <div className="grid grid-cols-2 gap-3">
                    <label className={`block cursor-pointer rounded-lg border-2 px-3.5 py-3 ${corporateRole === 'representative' ? 'border-primary bg-primary/5' : 'border-border'}`}>
                      <input type="radio" name="corporate-role" className="sr-only" checked={corporateRole === 'representative'} onChange={() => setCorporateRole('representative')} />
                      <span className="block font-semibold">代表者</span>
                      <span className="block text-xs text-muted-foreground">登記されている代表者ご本人</span>
                    </label>
                    <label className={`block cursor-pointer rounded-lg border-2 px-3.5 py-3 ${corporateRole === 'employee' ? 'border-primary bg-primary/5' : 'border-border'}`}>
                      <input type="radio" name="corporate-role" className="sr-only" checked={corporateRole === 'employee'} onChange={() => setCorporateRole('employee')} />
                      <span className="block font-semibold">従業員（担当者）</span>
                      <span className="block text-xs text-muted-foreground">法人に所属する担当の方</span>
                    </label>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <h3 className="font-medium">法人情報</h3>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2 sm:col-span-2">
                        <Label>法人名 <span className="text-destructive">*</span></Label>
                        <Input value={corporateName} onChange={(e) => setCorporateName(e.target.value)} placeholder="株式会社山田商事" maxLength={200} />
                        <p className="text-xs text-muted-foreground">登記されている正式な名称でご入力ください</p>
                      </div>
                      <div className="space-y-2">
                        <Label>法人番号</Label>
                        <Input value={corporateNumber} onChange={(e) => setCorporateNumber(e.target.value)} placeholder="1234567890123" inputMode="numeric" maxLength={13} />
                        {corporateNumber.trim() && !/^[0-9]{13}$/.test(corporateNumber.trim())
                          ? <p className="text-xs text-destructive">法人番号は13桁の数字で入力してください</p>
                          : <p className="text-xs text-muted-foreground">13桁の数字（分かる場合のみ）</p>}
                      </div>
                      <div className="space-y-2">
                        <Label>法人の郵便番号</Label>
                        <div className="flex gap-2">
                          <Input
                            value={corporatePostalCode}
                            onChange={(e) => {
                              const v = e.target.value
                              setCorporatePostalCode(v)
                              if (v.replace(/[^0-9]/g, '').length === 7) lookupAddressByPostal(v, 'corporate')
                            }}
                            placeholder="1500041"
                            inputMode="numeric"
                            maxLength={8}
                          />
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => lookupAddressByPostal(corporatePostalCode, 'corporate')}
                            disabled={postalLookingUp || corporatePostalCode.replace(/[^0-9]/g, '').length !== 7}
                          >
                            {postalLookingUp ? '検索中...' : '住所検索'}
                          </Button>
                        </div>
                      </div>
                      <div className="space-y-2">
                        <Label>法人の都道府県 <span className="text-destructive">*</span></Label>
                        <Select value={corporatePrefecture} onValueChange={setCorporatePrefecture}>
                          <SelectTrigger><SelectValue placeholder="選択してください" /></SelectTrigger>
                          <SelectContent>
                            {PREFECTURES.map((pref) => (
                              <SelectItem key={pref} value={pref}>{pref}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2">
                        <Label>法人の住所 <span className="text-destructive">*</span></Label>
                        <Input value={corporateAddress} onChange={(e) => setCorporateAddress(e.target.value)} placeholder="渋谷区..." maxLength={500} />
                        <p className="text-xs text-muted-foreground">登記されている住所をご入力ください</p>
                      </div>
                      <div className="space-y-2 sm:col-span-2">
                        <Label>登記簿（履歴事項全部証明書） <span className="text-destructive">*</span></Label>
                        {registryApproved && (
                          <div className="rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800">
                            <p><CheckCircle className="mr-1 inline h-4 w-4" />前回のお申し込みで確認済みのため、今回のアップロードは不要です。</p>
                            <label className="mt-2 flex items-start gap-2">
                              <input type="checkbox" className="mt-1" checked={registryResubmit} onChange={(e) => setRegistryResubmit(e.target.checked)} />
                              <span>法人名・住所・代表者に変更があるため、新しい登記簿を提出する</span>
                            </label>
                          </div>
                        )}
                        {needsRegistryUpload && (
                          <>
                            <Input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              multiple
                              onChange={(e) => { addRegistryFiles(e.target.files); e.target.value = '' }}
                            />
                            {registryFiles.length > 0 && (
                              <ul className="space-y-1 text-sm">
                                {registryFiles.map((file, i) => (
                                  <li key={`${file.name}-${file.lastModified}-${i}`} className="flex items-center justify-between gap-2 rounded-md border px-3 py-1.5">
                                    <span className="min-w-0 truncate">{i + 1}枚目: {file.name}</span>
                                    <Button type="button" variant="ghost" size="sm" onClick={() => setRegistryFiles(registryFiles.filter((_, j) => j !== i))}>
                                      <Trash2 className="h-4 w-4" />
                                      <span className="sr-only">この写真を外す</span>
                                    </Button>
                                  </li>
                                ))}
                              </ul>
                            )}
                            <p className="text-xs text-muted-foreground">
                              全ページの写真をアップロードしてください（{MAX_REGISTRY_FILES}枚まで・PDFは不可）。2回目以降のお申し込みでは省略できます
                            </p>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <Separator />
                </>
              )}

              <div className="space-y-4">
                <h3 className="font-medium">{isCorporate ? (isEmployee ? '担当者（お申し込みされる方）の情報' : '代表者の情報') : '基本情報'}</h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>{isCorporate ? `${applicantLabel}のお名前` : 'お名前'} <span className="text-destructive">*</span></Label>
                    <Input
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="山田 太郎"
                      required
                    />
                    {isCorporate && <p className="text-xs text-muted-foreground">身分証と同じお名前でご入力ください</p>}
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
                  {isCorporate ? (
                  <>
                  <div className="space-y-2">
                    <Label>{isEmployee ? '部署・役職' : '役職'} <span className="text-destructive">*</span></Label>
                    <Input
                      value={corporatePosition}
                      onChange={(e) => setCorporatePosition(e.target.value)}
                      placeholder={isEmployee ? '営業部 主任' : '代表取締役'}
                      maxLength={100}
                    />
                  </div>
                  {!intake && isEmployee && (
                  <div className="space-y-2 sm:col-span-2">
                    <Label>名刺の写真 <span className="text-xs font-normal text-muted-foreground">（任意）</span></Label>
                    <Input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      multiple
                      onChange={(e) => { addBusinessCardFiles(e.target.files); e.target.value = '' }}
                    />
                    {businessCardFiles.length > 0 && (
                      <ul className="space-y-1 text-sm">
                        {businessCardFiles.map((file, i) => (
                          <li key={`${file.name}-${file.lastModified}-${i}`} className="flex items-center justify-between gap-2 rounded-md border px-3 py-1.5">
                            <span className="min-w-0 truncate">{i + 1}枚目: {file.name}</span>
                            <Button type="button" variant="ghost" size="sm" onClick={() => setBusinessCardFiles(businessCardFiles.filter((_, j) => j !== i))}>
                              <Trash2 className="h-4 w-4" />
                              <span className="sr-only">この写真を外す</span>
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="text-xs text-muted-foreground">
                      法人にお勤めであることの確認に使います。お持ちの方はアップロードしてください（{MAX_BUSINESS_CARD_FILES}枚まで。表・裏）
                    </p>
                  </div>
                  )}
                  </>
                  ) : (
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
                  )}
                  <div className="space-y-2">
                    <Label>電話番号</Label>
                    <Input
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      inputMode="tel"
                      placeholder="090-1234-5678"
                    />
                  </div>
                  {isCorporate && !isEmployee && (
                    <label className="flex items-center gap-2 text-sm sm:col-span-2">
                      <input type="checkbox" checked={sameAsCorporateAddress} onChange={(e) => setSameAsCorporateAddress(e.target.checked)} />
                      <span>代表者の住所は法人の住所と同じ</span>
                    </label>
                  )}
                  {!useCorporateAddress && (<>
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
                    <Label>{isCorporate ? `${applicantLabel}の都道府県` : '都道府県'} <span className="text-destructive">*</span></Label>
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
                    <Label>{isCorporate ? `${applicantLabel}の住所` : '住所'} <span className="text-destructive">*</span></Label>
                    <Input
                      value={customerAddress}
                      onChange={(e) => setCustomerAddress(e.target.value)}
                      placeholder="渋谷区..."
                      required
                    />
                    {isCorporate && <p className="text-xs text-muted-foreground">身分証に記載の住所をご入力ください</p>}
                  </div>
                  </>)}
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
                        <span>いいえ</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="invoice-issuer"
                          checked={!customerNotInvoiceIssuer}
                          onChange={() => setCustomerNotInvoiceIssuer(false)}
                          className="accent-primary"
                        />
                        <span>はい</span>
                      </label>
                    </div>
                    {!customerNotInvoiceIssuer && (
                      <div className="space-y-2">
                        <Label>登録番号（T番号） <span className="text-destructive">*</span></Label>
                        <Input
                          value={invoiceIssuerNumber}
                          onChange={(e) => setInvoiceIssuerNumber(e.target.value.toUpperCase())}
                          placeholder="T1234567890123"
                          maxLength={14}
                          aria-invalid={!invoiceNumberValid}
                        />
                        <p className="text-xs text-muted-foreground">T + 13桁の数字で入力してください</p>
                        {!invoiceNumberValid && (
                          <p className="text-xs text-destructive">
                            {invoiceIssuerNumber.trim() ? '形式が違います（T + 13桁の数字）' : '「はい」の場合は登録番号の入力が必要です'}
                          </p>
                        )}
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
                      placeholder={isCorporate ? 'カ）ヤマダシヨウジ' : 'ヤマダ タロウ'}
                      required
                    />
                    {isCorporate && <p className="text-xs text-muted-foreground">法人名義の口座に限ります。{applicantLabel}個人の口座にはお振込みできません</p>}
                  </div>
                </div>
              </div>

              {reviewRequired && (
                <label className="flex cursor-pointer items-start gap-3 rounded-lg bg-orange-50 p-4 text-sm font-medium">
                  <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-emerald-700"
                    checked={!needsReview} disabled={!canProceed()}
                    onChange={event=>setReviewedDetails(event.target.checked ? currentDetails : null)} />
                  住所と振込先を確認しました
                </label>
              )}
            </CardContent>
          </Card>
        )}

        {/* Step 3: Confirmation */}
        {(step === 2 || !!intake) && (
          <Card className="max-w-2xl mx-auto">
            {!intake && <CardHeader>
              <CardTitle>申込内容の確認</CardTitle>
            </CardHeader>}
            <CardContent className="space-y-6">
              {!intake && <>
              <div>
                <h3 className="font-medium mb-3">買取商品</h3>
                {walkIn ? (
                <div className="space-y-2 text-sm">
                  <p>お持ち込みいただいた商品を、スタッフが確認して登録します。</p>
                  <p className="text-xs text-muted-foreground">※ 買取金額は、商品の確認後に確定します</p>
                </div>
                ) : (
                <div className="space-y-2">
                  {cart.map((item) => (
                    <div key={item.product_id} className="flex justify-between text-sm">
                      <span>
                        {item.product_name}
                        <Badge variant="outline" className="ml-2">{item.category_name}</Badge>
                        <span className="text-muted-foreground ml-2">{item.unit_price.toLocaleString()}円 × {item.quantity}点</span>
                      </span>
                      <span className="font-medium">
                        {(item.unit_price * item.quantity).toLocaleString()}円
                      </span>
                    </div>
                  ))}
                  <Separator />
                  <div className="flex justify-between font-bold text-lg">
                    <span>買取予定額</span>
                    <span>{totalAmount.toLocaleString()}円</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    ※ 実際の買取金額は検品後に確定します
                  </p>
                  <p className="text-xs font-bold text-red-600">
                    ※ 買取お申し込み後のお客様都合によるキャンセル・返品はできません
                  </p>
                </div>
                )}
              </div>

              <Separator />

              <div>
                <h3 className="font-medium mb-3">{walkIn ? 'お持ち込み先' : '宛先'}</h3>
                {intake ? <div className="space-y-3 text-sm">
                  <p>発送先は承認後にLINEでお知らせします。案内が届くまで発送しないでください。</p>
                </div> : (() => {
                  const selectedOffice = offices.find((o) => o.id === selectedOfficeId)
                  return selectedOffice ? (
                    <div className="text-sm space-y-1">
                      <p className="font-medium">買取スクエア</p>
                      {!walkIn && selectedOffice.address?.trimStart().startsWith('千葉県') && <p role="note" className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm font-bold text-red-800">{chibaNotice}</p>}
                      <p className="text-muted-foreground">〒{selectedOffice.postal_code}</p>
                      <p className="text-muted-foreground">{selectedOffice.address}</p>
                      {selectedOffice.phone && (
                        <p className="text-muted-foreground">TEL: {selectedOffice.phone}</p>
                      )}
                    </div>
                  ) : null
                })()}
                {!walkIn && arQualityEnabled && cart.some(item => item.product_name.includes('AR')) && (
                  <p className="text-sm mt-2">買取種別: <span className="font-medium">{selectedBuybackType === 'ar_quality' ? '美品査定希望' : '最低保証'}</span></p>
                )}
                {!walkIn && shippedDate && (
                  <p className="text-sm mt-2">発送日: <span className="font-medium">{shippedDate}</span></p>
                )}
              </div>

              <Separator />

              {isCorporate && (
                <>
                  <div>
                    <h3 className="font-medium mb-3">法人情報</h3>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                      <dt className="text-muted-foreground">法人名</dt>
                      <dd>{corporateName}</dd>
                      {corporateNumber.trim() && (
                        <>
                          <dt className="text-muted-foreground">法人番号</dt>
                          <dd>{corporateNumber.trim()}</dd>
                        </>
                      )}
                      <dt className="text-muted-foreground">法人の住所</dt>
                      <dd>{corporatePrefecture}{corporateAddress}</dd>
                      <dt className="text-muted-foreground">お申し込みされる方</dt>
                      <dd>{isEmployee ? '従業員（担当者）' : '代表者'}</dd>
                      {isEmployee && businessCardFiles.length > 0 && (
                        <>
                          <dt className="text-muted-foreground">名刺</dt>
                          <dd>写真 {businessCardFiles.length} 枚（申込の確定時に送信します）</dd>
                        </>
                      )}
                      <dt className="text-muted-foreground">登記簿</dt>
                      <dd>
                        {!needsRegistryUpload ? '前回のお申し込みで確認済み（今回は不要）'
                          : registryFiles.length > 0 ? `写真 ${registryFiles.length} 枚（申込の確定時に送信します）`
                          : <span className="text-destructive">写真がまだ選ばれていません。前の画面に戻ってアップロードしてください</span>}
                      </dd>
                    </dl>
                  </div>
                  <Separator />
                </>
              )}

              <div>
                <h3 className="font-medium mb-3">{isCorporate ? `お客様情報（${applicantLabel}）` : 'お客様情報'}</h3>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">お名前</dt>
                  <dd>{customerName}</dd>
                  <dt className="text-muted-foreground">LINE登録名</dt>
                  <dd>{customerLineName}</dd>
                  <dt className="text-muted-foreground">生年月日</dt>
                  <dd>{customerBirthDate}</dd>
                  <dt className="text-muted-foreground">{isCorporate ? (isEmployee ? '部署・役職' : '役職') : '職業'}</dt>
                  <dd>{effectiveOccupation}</dd>
                  {customerPhone && (
                    <>
                      <dt className="text-muted-foreground">電話番号</dt>
                      <dd>{customerPhone}</dd>
                    </>
                  )}
                  {effectivePrefecture && (
                    <>
                      <dt className="text-muted-foreground">都道府県</dt>
                      <dd>{effectivePrefecture}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">住所</dt>
                  <dd>{effectiveAddress}</dd>
                  <dt className="text-muted-foreground">適格請求書発行事業者</dt>
                  <dd>
                    {customerNotInvoiceIssuer ? 'いいえ' : `はい (${invoiceIssuerNumber})`}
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

              </>}
              {needsKyc && (
                <>
                  {!intake && <Separator />}
                  <div>
                    <h3 className="font-medium mb-3">本人確認</h3>
                    {intake && !intakeReady ? <p className="text-sm text-muted-foreground">上のお客様情報と振込先をすべて入力すると、本人確認に進めます。</p> : kycStatus === 'checking' ? (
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
                          {kycStatus === 'recapture' ? '本人確認書類の再登録が必要です。新しく撮影してください。' : '本人確認書類を撮影してください。'}{intake ? '撮影できない場合は公式LINEでご相談ください。' : '撮影できない場合は、下の「本人確認待ち」で仮受付できます。紙の書類で確認をご希望の場合は、必要書類を公式LINEでご確認ください。'}
                        </p>
                        <Button type="button" onClick={() => setShowKycDialog(true)} className="w-full">
                          本人確認書類を撮影する
                        </Button>
                      </div>
                    )}
                    {!intake && !kycDone && (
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

        {intake && <div className="mx-auto mt-5 max-w-2xl space-y-3">
          <LineIntakeTerms corporate={isCorporate} viaLine={intake.start} />
          {intake.start && <p className="text-sm">トークで「送信」を押すと申込完了です。承認後、LINEで発送先をご案内します。</p>}
        </div>}
        {/* Navigation */}
        <div className="flex justify-between mt-8 max-w-2xl mx-auto">
          {!intake && <Button
            variant="outline"
            onClick={() => setStep(step - 1)}
            disabled={loading || step === 0}
          >
            <ArrowLeft className="h-4 w-4 mr-1" />
            戻る
          </Button>}
          {!intake && step < 2 ? (
            <Button
              onClick={() => {setStep(step + 1);if(intake)window.scrollTo(0,0)}}
              disabled={!canProceed() || (step === 1 && needsReview)}
              size="lg"
            >
              次へ
              <ArrowRight className="h-4 w-4 ml-1" />
            </Button>
          ) : (
            <Button
              onClick={()=>handleSubmit(intake ? intakeConsent[isCorporate ? 'corporate' : 'individual'] : false)}
              disabled={loading || needsReview || (!!intake && !intakeReady) || (needsKyc && !kycDone && !deferKyc) || (needsRegistryUpload && registryFiles.length === 0) || (!customerNotInvoiceIssuer && !invoiceNumberValid)}
              size="lg"
              className={intake?"w-full bg-emerald-700 py-6 text-base hover:bg-emerald-800":"text-base px-3 sm:px-8"}
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  送信中...
                </>
              ) : intake && !intakeReady ? '必要な情報を入力してください' : needsReview ? '住所と振込先をご確認ください' : deferKyc && !kycDone ? (
                '本人確認待ちで仮受付する'
              ) : needsKyc && !kycDone ? (
                '本人確認の撮影後に確定できます'
              ) : (
                <>
                  <Send className="h-4 w-4 mr-2" />
                  {confirmationLabel}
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
