'use client'

import { useImperativeHandle, useRef, useState, type ComponentProps } from 'react'
import { flushSync } from 'react-dom'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'

/** 型番の先頭ゼロを保ち、数字キーボードから英字・商品名・記号にも切り替えられる。 */
export function ModelInput({ numericFirst, ref, ...props }: ComponentProps<typeof Input> & { numericFirst: boolean }) {
  const field = useRef<HTMLInputElement>(null)
  const [text, setText] = useState(false)
  useImperativeHandle(ref, () => field.current!, [])

  function switchKeyboard() {
    const input = field.current
    if (!input) return
    const { selectionStart, selectionEnd } = input
    // iPad はフォーカス中に inputMode だけ変えてもキーボードが変わらないことがある。
    input.blur()
    flushSync(() => setText(!text))
    input.focus({ preventScroll: true })
    input.setSelectionRange(selectionStart, selectionEnd)
  }

  if (!numericFirst) return <Input ref={field} {...props} />
  return (
    <div className="flex w-full min-w-0 items-end gap-2">
      <Input {...props} ref={field} type="text" inputMode={text ? 'text' : 'numeric'}
        autoComplete="off" autoCapitalize="off" spellCheck={false} className={props.className + ' md:text-base'} />
      <Button type="button" variant="outline" disabled={props.disabled} className="h-11 px-3" onClick={switchKeyboard}>
        {text ? '数字に切替' : '文字・記号'}
      </Button>
    </div>
  )
}
