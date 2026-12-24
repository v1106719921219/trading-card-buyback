'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { Monitor } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { connectDisplay, connectTopic, createInvite, linkCode } from '@/lib/pos-display-link'
import { matchesSignature, type DisplayBill } from '@/lib/pos-display'

const key = 'lobby.pos.display.v1'
type Panel = { bill: DisplayBill; accept?: (png:string) => void }
type Bridge = {
  linked: boolean
  online: boolean
  enabled: boolean
  link: (secret:string) => void
  retry: () => void
  present: (panel:Panel) => () => void
}
const Context = createContext<Bridge | null>(null)

export function DisplayBridge({ children, enabled }: {children:React.ReactNode; enabled:boolean}) {
  const [secret,setSecret] = useState('')
  const [online, setOnline] = useState(false)
  const panel = useRef<Panel | null>(null)
  const channel = useRef<ReturnType<typeof connectDisplay> | null>(null)
  const view = useRef('')
  const retry = useCallback(() => {
    setOnline(false)
    channel.current?.retry()
  }, [])
  const link = useCallback((next:string) => {
    if (!next) void channel.current?.send({kind:'unlink'})
    if (next) localStorage.setItem(key,next)
    else localStorage.removeItem(key)
    setSecret(next)
    setOnline(false)
  },[])
  useEffect(() => {
    function read() { setSecret(localStorage.getItem(key) || '') }
    const timer = setTimeout(read,0)
    window.addEventListener('storage',read)
    return () => { clearTimeout(timer); window.removeEventListener('storage',read) }
  },[])
  const publish = useCallback(() => {
    if (view.current && !document.hidden) void channel.current?.send({kind:'show',view:view.current,bill:panel.current?.bill ?? null})
  },[])
  const present = useCallback((next:Panel) => {
    panel.current = next
    publish()
    return () => {
      if (panel.current === next) {
        panel.current=null
        // 金額更新で次のパネルがすぐ入る場合は、途中で待機画面に戻さない。
        queueMicrotask(() => { if (!panel.current) publish() })
      }
    }
  },[publish])
  useEffect(() => {
    if (!secret || !enabled) return
    let last = 0
    const connection = connectDisplay(secret, msg => {
      if (document.hidden) return
      if (msg.kind === 'ready' && msg.view) {
        last = Date.now()
        view.current = msg.view
        setOnline(true)
        publish()
      }
      const active = panel.current
      if (msg.kind === 'signature' && active?.accept && Date.now()-last < 12000 &&
          matchesSignature(msg,view.current,active.bill)) {
        const accept = active.accept
        active.accept = undefined
        accept(msg.png)
      }
    })
    channel.current=connection
    function blank() {
      if (view.current) void connection.send({kind:'show',view:view.current,bill:null})
      view.current=''
      last=0
      setOnline(false)
    }
    function visibility() {
      if (document.hidden) blank()
      else connection.retry()
    }
    const timer=setInterval(() => { if (last && Date.now()-last > 12000) blank() },1500)
    document.addEventListener('visibilitychange',visibility)
    window.addEventListener('pagehide',blank)
    return () => {
      document.removeEventListener('visibilitychange',visibility)
      window.removeEventListener('pagehide',blank)
      clearInterval(timer)
      blank()
      channel.current=null
      setTimeout(() => connection.close(),250)
    }
  },[secret,enabled,publish])
  const value=useMemo(() => ({ linked:!!secret, online, enabled, link, retry, present }),[secret,online,enabled,link,retry,present])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useDisplay(bill:DisplayBill | null, accept?: (png:string)=>void) {
  const bridge=useContext(Context)
  const present=bridge?.present
  const payload=JSON.stringify(bill)
  useEffect(() => {
    if (present && payload !== 'null') return present({bill:JSON.parse(payload),accept})
  },[present,payload,accept])
  return bridge?.enabled && bridge.linked ? (bridge.online ? 'online' : 'offline') : null
}

export function DisplayStatus({status}:{status:ReturnType<typeof useDisplay>}) {
  if (!status) return null
  return <span className={'inline-flex items-center gap-1 text-xs font-medium ' + (status==='online'?'text-emerald-700':'text-amber-700')}>
    <Monitor className="size-4"/>{status==='online'?'お客様用iPad 接続中':'お客様用iPad 未接続'}
  </span>
}

export function DisplaySetup() {
  const bridge=useContext(Context)
  const [invite,setInvite]=useState<Awaited<ReturnType<typeof createInvite>> | null>(null)
  const [offer,setOffer]=useState<{secret:string;code:string} | null>(null)
  const [error,setError]=useState('')
  const [generating,setGenerating]=useState(false)
  const [checking,setChecking]=useState(false)
  const [testing,setTesting]=useState(false)
  const connected = !!bridge?.online
  useDisplay(connected && testing ? {
    mode:'sale', total:1000, lines:[{name:'表示テスト（取引なし）', price:1000, qty:1}],
  } : null)
  useEffect(() => {
    if (!checking) return
    const timer = setTimeout(() => setChecking(false), connected ? 0 : 10000)
    return () => clearTimeout(timer)
  }, [checking,connected])
  useEffect(() => {
    if (!testing) return
    const timer = setTimeout(() => setTesting(false), connected ? 10000 : 0)
    return () => clearTimeout(timer)
  }, [testing,connected])
  useEffect(() => {
    if (!invite) return
    let done=false
    const topic=connectTopic('pair-'+invite.id,async data => {
      if (done || data.length!==344) return
      try {
        const secret=await invite.unwrap(data)
        const {code}=await linkCode(secret)
        if (!done) setOffer(old => old ?? {secret,code})
      } catch { /* Ignore unrelated packets. */ }
    })
    const timer=setTimeout(() => {
      setInvite(null); setOffer(null); setError('接続用QRの有効時間が切れました。もう一度表示してください。')
    },120000)
    return () => { done=true; clearTimeout(timer); topic.close() }
  },[invite])
  if (!bridge) return null
  const reset=() => { setInvite(null); setOffer(null); setError('') }
  return <section className="space-y-3 rounded-2xl border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 font-bold"><Monitor className="size-5"/>お客様用iPad（サブモニター）</h2>
      <DisplayStatus status={bridge.enabled && bridge.linked ? bridge.online ? 'online' : 'offline' : null}/>
    </div>
    {!bridge.enabled ? <p>下の「客向けの金額表示」で「iPad の客向け画面」を選択し、保存してください。</p> :
      <p className="text-sm">販売の合計・おつりと買取の提示額を表示します。署名画面で「お客様用iPadで署名」を押すと、そちらでサインできます。</p>}
    {bridge.linked && <div className="flex flex-wrap items-center gap-3 text-sm">
      {connected ? <Button variant="outline" onClick={() => setTesting(!testing)}>
        {testing ? '表示テストを終了' : '1,000円をテスト表示（10秒・取引なし）'}
      </Button> : bridge.enabled && <>
        <p role="status" className="w-full">{checking ? 'お客様用iPadの応答を待っています。両方の画面を開いたままにしてください。' :
          'お客様用iPadで画面を開き「再接続」を押してください。初回の接続が時間切れのときは、下のボタンで新しいQRを表示してください。'}</p>
        <Button disabled={checking} onClick={() => {setChecking(true); bridge.retry()}}>再接続</Button>
        <Button variant="outline" disabled={generating || checking} onClick={async () => {
          reset(); setGenerating(true)
          try {
            const next = await createInvite()
            bridge.link('')
            setInvite(next)
          } catch { setError('QRを作成できません。ブラウザを更新してください。') }
          finally { setGenerating(false) }
        }}>接続を解除して新しいQRを表示</Button>
      </>}
      <Button variant="outline" onClick={() => { reset(); setTesting(false); setChecking(false); bridge.link('') }}>このレジとの接続を解除</Button>
    </div>}
    {bridge.enabled && !bridge.linked && !invite && <Button className="h-12" disabled={generating} onClick={async () => {
      reset(); setGenerating(true)
      try { setInvite(await createInvite()) } catch { setError('QRを作成できません。ブラウザを更新してください。') }
      finally { setGenerating(false) }
    }}>接続用QRを表示</Button>}
    {invite && <div className="flex flex-wrap items-center gap-5 rounded-xl bg-muted/50 p-4">
      {!offer && <QRCodeSVG value={location.origin + '/display#' + invite.fragment} size={248} marginSize={4}/>}
      <div className="max-w-md space-y-3 text-sm">
        {offer ? <>
          <p>お客様用iPadと同じ番号であることを確認してください。</p>
          <strong className="block text-4xl tracking-widest">{offer.code}</strong>
          <Button className="h-12" onClick={() => { setChecking(true); bridge.link(offer.secret); reset() }}>番号が一致・接続する</Button>
        </> : <p>スタッフ用POSにログインしていないお客様用iPadのカメラで読み取り、Safariで開いてください。QRは2分間有効です。</p>}
        <Button variant="outline" onClick={reset}>中止</Button>
      </div>
    </div>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>
}
