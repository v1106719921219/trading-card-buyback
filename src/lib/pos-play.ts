import { z } from 'zod'

// 既存の席IDは維持。左（壁側）と右（通路側）の各列で、AとBが向かい合う。
export const desks = ['入口側', '中央', '店内奥'].map((label, i) => ({
  label, pairs: [[4*i + 1, 4*i + 2], [4*i + 3, 4*i + 4]],
}))
// 入口から見た順で、複数の卓にまたがる場合も席番号を卓ごとに案内する。
export function assignedDesks(seats: number[]) {
  return desks.map(({ label, pairs }) => ({
    label, seats: pairs.flat().filter(n => seats.includes(n)),
  })).filter(d => d.seats.length)
}

export const capacity = desks.length * 4
export const seatLabel = (n: number) => String(Math.ceil(n / 2)).padStart(2, '0') + (n % 2 ? 'A' : 'B')
export const ticket = (n: number) => 'P' + String(n).padStart(3, '0')

const positive = z.number().int().positive()
const count = positive.max(capacity)
export const seats = z.array(count).min(1).max(capacity).refine(a => new Set(a).size === a.length)
const party = z.object({ no: positive, size: count, at: positive, representative: z.uuid().optional() })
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
export type Snapshot = Board & { version: string | null; now: number; names?: Record<number, string> }
export const emptyBoard = (): Board => ({ next: 1, active: [], waiting: [] })

export const command = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('wait'), size: count }),
  z.object({ kind: z.literal('start'), seats, invite: z.uuid().optional(), no: positive.optional() }),
  z.object({ kind: z.literal('cancel'), no: positive }),
  z.object({ kind: z.literal('leave'), no: positive, seat: count.optional() }),
])
export type Command = z.infer<typeof command>

// 対面の2席が両方空いた組を案内。3人以上は4席とも空いた卓を優先する。
function availablePairs(board: Board) {
  const occupied = new Set(board.active.flatMap(p => p.seats))
  return desks.map(d => d.pairs.filter(pair => pair.every(n => !occupied.has(n))))
}

export function suggestSeats(board: Board, size: number) {
  const groups = availablePairs(board)
  if (size >= 3) groups.sort((a, b) => b.length - a.length)
  const free = groups.flat(2)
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

export type PlayView = {
  available: number
  ahead: number
  own: { kind: 'active'; no: number; seats: number[] } | { kind: 'waiting'; no: number; size: number } | null
}

// 他の組の受付番号・顧客ID・氏名はお客様の端末に送らない。
export function playView(board: Board, customer?: string): PlayView {
  const active = customer && board.active.find(p => p.representative === customer)
  const index = customer ? board.waiting.findIndex(p => p.representative === customer) : -1
  const wait = board.waiting[index]
  return {
    available: availablePairs(board).flat(2).length,
    ahead: index < 0 ? board.waiting.length : index,
    own: active ? { kind: 'active', no: active.no, seats: active.seats }
      : wait ? { kind: 'waiting', no: wait.no, size: wait.size } : null,
  }
}

// 先頭がスタッフの手動受付の場合は、未認証のまま案内したり順番を飛ばしたりしない。
export function seatWaiting(board: Board, now: number): Board {
  let next = board
  while (next.waiting[0]?.representative) {
    const first = next.waiting[0]
    const free = suggestSeats(next, first.size)
    if (!free.length) break
    const started = applyPlay(next, { kind: 'start', seats: free, no: first.no }, now)
    if (!started) break
    next = started
  }
  return next
}

export function joinPlay(board: Board, size: number, customer: string, now: number): Board | null {
  if (playView(board, customer).own) return board
  const queued = applyPlay(board, { kind: 'wait', size }, now)
  if (!queued) return null
  queued.waiting[queued.waiting.length - 1].representative = customer
  return seatWaiting(queued, now)
}
