import { createClient } from '@supabase/supabase-js'
import type { ScreenMessage } from './pos-display'

// Only a temporary public wrapping key goes into the setup QR. The display generates
// the shared key locally. Realtime receives ciphertext, never bill or signature data.
const rsa = { name: 'RSA-OAEP', hash: 'SHA-256' }
const encoder = new TextEncoder()
const decoder = new TextDecoder()
function encode(bytes: Uint8Array) {
  let binary = ''
  for (let i=0; i<bytes.length; i+=16384) binary += String.fromCharCode(...bytes.subarray(i, i+16384))
  return btoa(binary)
}
function decode(data: string) {
  return Uint8Array.from(atob(data), c => c.charCodeAt(0))
}

export async function createInvite() {
  const key = await crypto.subtle.generateKey({ ...rsa, modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]) }, false, ['encrypt','decrypt'])
  const pub = await crypto.subtle.exportKey('jwk', key.publicKey)
  const id = crypto.randomUUID()
  return {
    id, fragment: id + '.' + pub.n,
    async unwrap(data: string) {
      const bytes = new Uint8Array(await crypto.subtle.decrypt(rsa, key.privateKey, decode(data)))
      if (bytes.length !== 32) throw Error('key')
      return encode(bytes)
    },
  }
}

export async function joinInvite(fragment: string) {
  const [id, n] = fragment.split('.')
  if (!/^[0-9a-f-]{36}$/.test(id) || !/^[A-Za-z0-9_-]{342}$/.test(n)) throw Error('invite')
  const key = await crypto.subtle.importKey('jwk', { kty:'RSA', e:'AQAB', n }, rsa, false, ['encrypt'])
  const secret = crypto.getRandomValues(new Uint8Array(32))
  return { id, secret: encode(secret), wrapped: encode(new Uint8Array(await crypto.subtle.encrypt(rsa,key,secret))) }
}

export async function linkCode(secret: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',decode(secret)))
  const topic = Array.from(bytes.slice(0,20), b => b.toString(16).padStart(2,'0')).join('')
  const code = String(new DataView(bytes.buffer).getUint32(20) % 1000000).padStart(6,'0')
  return { topic, code }
}

export async function displayCipher(secret: string) {
  const key = await crypto.subtle.importKey('raw',decode(secret),'AES-GCM',false,['encrypt','decrypt'])
  const source = crypto.randomUUID()
  const seen = new Map<string,number>()
  let seq = 0
  return {
    async seal(msg: ScreenMessage) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const plain = encoder.encode(JSON.stringify({ source, seq: ++seq, msg }))
      const encrypted = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, key, plain)
      return encode(iv) + encode(new Uint8Array(encrypted))
    },
    async open(input: string): Promise<ScreenMessage | null> {
      try {
        if (typeof input !== 'string' || input.length > 1000000) return null
        const iv = decode(input.slice(0,16))
        const data = await crypto.subtle.decrypt({ name:'AES-GCM', iv }, key, decode(input.slice(16)))
        const packet = JSON.parse(decoder.decode(data))
        if (!packet?.msg || packet.source === source || !Number.isSafeInteger(packet.seq) ||
          packet.seq <= (seen.get(packet.source) ?? 0)) return null
        seen.set(packet.source, packet.seq)
        return packet.msg
      } catch { return null }
    },
  }
}

export function connectTopic(topic: string, onData: (data:string) => void, onReady?: () => void) {
  // 招待の切断中に同じソケットを再利用すると、次の購読が開始されない場合がある。
  // 接続ごとに独立した匿名クライアントを使い、POSのログインセッションには触れない。
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    accessToken: async () => key,
  })
  const channel = client.channel('lobby-screen-' + topic, { config:{ broadcast:{ ack:true } } })
  let closed = false
  channel.on('broadcast',{event:'packet'}, ({payload}) => {
    if (!closed && typeof payload?.data === 'string') onData(payload.data)
  }).subscribe(status => {
    if (!closed && status === 'SUBSCRIBED') onReady?.()
  })
  return {
    async send(data: string) {
      if (closed || channel.state !== 'joined') return false
      try { return await channel.send({ type:'broadcast', event:'packet', payload:{data} }) === 'ok' }
      catch { return false }
    },
    close() { closed = true; void client.removeChannel(channel) },
  }
}

export function connectDisplay(secret: string, onMessage: (m: ScreenMessage) => void, onReady?: () => void) {
  let closed = false
  let link: ReturnType<typeof connectTopic> | undefined
  let generation = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let misses = 0
  const cipher = displayCipher(secret)
  const identity = linkCode(secret)
  // 購読成功だけでは相手側の接続を確認できない。暗号化された応答が届くまで再試行する。
  function watch() {
    clearTimeout(retry)
    const delay = [12000, 20000, 40000, 120000][Math.min(misses, 3)]
    retry = setTimeout(() => {
      if (closed) return
      if (document.hidden) { watch(); return }
      misses++
      reopen()
    }, delay)
  }
  function reopen() {
    if (closed) return
    const current = ++generation
    link?.close()
    link = undefined
    watch()
    void Promise.all([identity,cipher]).then(([{topic},box]) => {
      if (closed || current !== generation) return
      link = connectTopic(topic, async data => {
        const message = await box.open(data)
        if (closed || current !== generation || !message) return
        misses = 0
        watch()
        onMessage(message)
      }, () => {
        if (!closed && current === generation) onReady?.()
      })
    }).catch(() => {})
  }
  reopen()
  return {
    async send(message: ScreenMessage) {
      try {
        const data = await (await cipher).seal(message)
        return await link?.send(data) ?? false
      } catch { return false }
    },
    retry() { misses = 0; reopen() },
    close() {
      if (closed) return
      closed = true
      clearTimeout(retry)
      link?.close()
    },
  }
}
