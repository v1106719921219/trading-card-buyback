'use client'

// LIFF（LINEの中で開くリンク）のクライアント側ヘルパー
// LINEアプリ内で開かれた場合、本人のIDトークンを取得して申込に添付する

export interface LiffState {
  ready: boolean
  inLiff: boolean // LINEアプリ内で開かれているか
  idToken: string | null // サーバー検証用（本人のLINEユーザーIDが入っている）
  displayName: string | null
}

let cachedPromise: Promise<LiffState> | null = null

/**
 * @param liffId 省略時は通販の既定チャンネル（env）。店舗テナントなど別チャンネルの LIFF を使うときは呼び出し側から渡す。
 * 異なる liffId で呼ばれたらキャッシュを作り直す（同一チャンネルの再呼び出しだけキャッシュを使う）。
 */
let cachedLiffId: string | undefined
export function initLiff(liffId?: string): Promise<LiffState> {
  if (cachedPromise && cachedLiffId === liffId) return cachedPromise
  cachedLiffId = liffId

  cachedPromise = (async () => {
    const empty: LiffState = { ready: true, inLiff: false, idToken: null, displayName: null }
    const resolvedLiffId = liffId || process.env.NEXT_PUBLIC_LIFF_ID
    if (!resolvedLiffId || typeof window === 'undefined') return empty

    try {
      const liff = (await import('@line/liff')).default
      await liff.init({ liffId: resolvedLiffId })

      // LINEアプリ内で開かれていない（＝普通のブラウザ）場合は紐付けしない
      if (!liff.isInClient()) return empty

      // LINEアプリ内ではliff.initが認証（初回の許可含む）を自動処理するので、
      // 追加のliff.login()は呼ばない（呼ぶと許可が二重になり最初の画面に戻ってしまう）
      const idToken = liff.getIDToken()

      // displayNameはどの画面でも未使用のため、getProfile()の往復待ちを省略して初期化を高速化
      return { ready: true, inLiff: true, idToken, displayName: null }
    } catch (err) {
      console.error('[LIFF] 初期化エラー:', err)
      return empty
    }
  })()

  return cachedPromise
}

/**
 * URLを外部ブラウザ（Chrome/Safari）で開く。
 *
 * LINEアプリ内ブラウザはPDFを表示も保存もできず、ダウンロードが途中で止まってしまう。
 * URLに openExternalBrowser=1 を付ける方法はトーク画面のリンクをタップした時しか
 * 効かないため、LIFFの中からは liff.openWindow({ external: true }) を使う。
 */
export async function openExternalUrl(url: string): Promise<void> {
  try {
    const liff = (await import('@line/liff')).default
    if (liff.isInClient()) {
      liff.openWindow({ url, external: true })
      return
    }
  } catch (err) {
    console.error('[LIFF] 外部ブラウザで開けませんでした:', err)
  }
  // 通常のブラウザ（LINE外）はそのまま遷移させる
  window.location.href = url
}
