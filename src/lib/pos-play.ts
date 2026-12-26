import { z } from 'zod'

export const tables = Array.from({ length: 6 }, (_, i) => [2 * i + 1, 2 * i + 2])
export const capacity = tables.length * 2
export const seatLabel = (n: number) => String(Math.ceil(n / 2)).padStart(2, '0') + (n % 2 ? 'A' : 'B')
export const ticket = (n: number) => 'P' + String(n).padStart(3, '0')

const positive = z.number().int().positive()
const count = positive.max(capacity)
const seats = z.array(count).min(1).max(capacity).refine(a => new Set(a).size === a.length)
const party = z.object({ no: positive, size: count, at: positive })
export const boardSchema = z.object({
  next: positive,
  waiting: z.array(party).max(60),
  active: z.array(party.extend({ seats, started: positive })).max(capacity),
}).refine(b => {
  const ids = [...b.active, ...b.waiting].map(p => p.no)
  const used = b.active.flatMap(p => p.seats)
  return ids.every(n => n < b.next) && new Set(ids).size === ids.length &&
    new Set(used).size === used.length && b.active.every(p => p.size === p.seats.length)
})
export type Board = z.infer<typeof boardSchema>
export type Snapshot = Board & { version: string | null; now: number }
export const emptyBoard = (): Board => ({ next: 1, active: [], waiting: [] })

export const command = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('wait'), size: count }),
  z.object({ kind: z.literal('start'), seats, no: positive.optional() }),
  z.object({ kind: z.literal('cancel'), no: positive }),
  z.object({ kind: z.literal('leave'), no: positive, seat: count.optional() }),
])
export type Command = z.infer<typeof command>

// 自動案内は２席とも空いている卓のみ。相席はスタッフが双方に確認して手動で選択。
export function suggestSeats(board: Board, size: number) {
  const occupied = new Set(board.active.flatMap(p => p.seats))
  const free = tables.filter(pair => pair.every(n => !occupied.has(n))).flat()
  return free.length >= size ? free.slice(0, size) : []
}

export function applyPlay(b: Board, c: Command, now: number): Board | null {
  const { next, waiting, active } = b
  switch (c.kind) {
    case 'wait':
      if (waiting.length >= 60) return null
      return { next: next + 1, active, waiting: [...waiting, { no: next, size: c.size, at: now }] }
    case 'cancel':
      if (!waiting.some(p => p.no === c.no)) return null
      return { next, active, waiting: waiting.filter(p => p.no !== c.no) }
    case 'start': {
      const p = c.no === undefined ? { no: next, size: c.seats.length, at: now } : waiting.find(w => w.no === c.no)
      if (!p || p.size !== c.seats.length || active.some(a => a.seats.some(n => c.seats.includes(n)))) return null
      return {
        next: c.no === undefined ? next + 1 : next,
        waiting: waiting.filter(w => w.no !== p.no),
        active: [...active, { ...p, started: now, seats: [...c.seats].sort((a, b) => a - b) }],
      }
    }
    case 'leave': {
      const p = active.find(a => a.no === c.no)
      if (!p || (c.seat !== undefined && !p.seats.includes(c.seat))) return null
      const remaining = p.seats.filter(n => c.seat !== undefined && c.seat !== n)
      return { next, waiting, active: active.map(a => a !== p ? a :
        { ...a, seats: remaining, size: remaining.length }).filter(a => a.size > 0) }
    }
  }
}
