import { acc, audit, customerRates, line, need, post, type App } from '../app.ts'
import { newId } from '../core/crypto.ts'
import { conflict, invalid, notFound } from '../core/errors.ts'
import { centsFor, type Currency } from '../core/money.ts'
import type { SettlementItem } from '../partners/types.ts'
import type { Reader, Staff } from '../store/types.ts'
import { receive } from './network.ts'

/** What customers can ask for today, against what is kept apart for them. A customer's debt does not reduce what others are owed. */
export async function safeguarding(r: Reader): Promise<Record<Currency, { owed: bigint; kept: bigint }>> {
  const rows = await r.balances('customer:')
  const owed = (c: Currency) => rows.reduce((s, l) => s + (l.currency === c && l.amount > 0n ? l.amount : 0n), 0n)
  return {
    EUR: { owed: owed('EUR') + await r.balance(acc.outgoing, 'EUR'), kept: -await r.balance(acc.safeguarding, 'EUR') },
    USDC: { owed: owed('USDC'), kept: -await r.balance(acc.custody, 'USDC') },
  }
}

export interface CloseReport {
  matched: number; paid: bigint
  /** In the file of the network, but not in our books: usually a lost message. */
  missing: (SettlementItem & { booked?: boolean })[]
  different: { id: string; merchant: string; ours: bigint; theirs: bigint }[]
  /** In our books, but not in the file yet. Compared again tomorrow. */
  waiting: { id: string; merchant: string; amount: bigint }[]
  fx: { usdc: bigint; eur: bigint; income: bigint }
  moved: bigint; owed: bigint; kept: bigint
}

/**
 * The end of the day: compare every card payment with the file of the network, pay the network, sell the USDC that customers
 * have spent, and move money so that customer funds are kept apart to the cent.
 */
export async function closeDay(app: App, by: Staff | 'system'): Promise<{ ok: boolean; report: CloseReport }> {
  if (by !== 'system') need(by, 'finance')
  const file = await app.network.settlementFile(), { mid } = await customerRates(app)
  const signed = (x: { kind: string; amount: bigint }) => (x.kind === 'refund' ? -x.amount : x.amount)
  return app.store.tx(async t => {
    const ours = await t.find('clearings', { settled: false }, { oldest: true })
    const report: CloseReport = { matched: 0, paid: 0n, missing: [], different: [], waiting: [], fx: { usdc: 0n, eur: 0n, income: 0n }, moved: 0n, owed: 0n, kept: 0n }
    const paidBefore = new Set((await t.find('closes', {})).flatMap(c => (c.report as any).ids as string[]))
    const ids: string[] = []
    for (const x of file) {
      if (paidBefore.has(x.id) || ids.includes(x.id)) continue
      ids.push(x.id)
      report.paid += signed(x)
      const own = ours.find(o => o.network_id === x.id)
      if (!own) report.missing.push(x)
      else if (signed(own) !== signed(x)) report.different.push({ id: x.id, merchant: x.merchant, ours: signed(own), theirs: signed(x) })
      else report.matched++
      if (own) await t.update('clearings', own.id, { settled: true })
    }
    report.waiting = ours.filter(o => !ids.includes(o.network_id)).map(o => ({ id: o.network_id, merchant: o.merchant, amount: signed(o) }))

    const id = newId()
    await post(t, app, 'settlement', id, 'Payment to the card network', [line(acc.settlement, 'EUR', -report.paid), line(acc.operating, 'EUR', report.paid)])

    // Conversions and card payments leave us with USDC to sell, or to buy. What is left in euros after that is our margin.
    const usdc = await t.balance(acc.fx, 'USDC')
    const eur = usdc >= 0n ? centsFor(usdc, mid) : -(centsFor(-usdc, mid) + 1n)
    const income = await t.balance(acc.fx, 'EUR') + eur
    report.fx = { usdc, eur, income }
    await post(t, app, 'fx', id, 'Position closed at the market rate', [
      line(acc.fx, 'USDC', -usdc), line(acc.custody, 'USDC', usdc), line(acc.operating, 'EUR', -eur), line(acc.fx, 'EUR', eur - income), line(acc.fxIncome, 'EUR', income),
    ])

    const before = (await safeguarding(t)).EUR
    report.moved = before.owed - before.kept
    await post(t, app, 'safeguarding', id, report.moved > 0n ? 'Added to customer funds' : 'Taken out of customer funds', [line(acc.safeguarding, 'EUR', -report.moved), line(acc.operating, 'EUR', report.moved)])
    const after = await safeguarding(t)
    report.owed = after.EUR.owed
    report.kept = after.EUR.kept
    const ok = !report.missing.length && !report.different.length && after.USDC.kept >= after.USDC.owed
    await t.insert('closes', { id, at: app.now(), ok, report: plain({ ...report, ids }) })
    await audit(t, app, by === 'system' ? 'system' : by.name, 'day closed', id, ok ? 'No differences' : `${report.missing.length + report.different.length} to look at`)
    return { ok, report }
  })
}
/** Reports are kept as JSON, where amounts are strings of the smallest unit. */
const plain = (v: object) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)))

/** Books a payment that is in the network's file but never reached us. */
export async function bookMissing(app: App, staff: Staff, closeId: string, itemId: unknown): Promise<void> {
  need(staff, 'finance')
  const close = await app.store.get('closes', closeId), report = close?.report as any
  const item = report?.missing.find((x: any) => x.id === itemId)
  if (!item) throw notFound('Difference')
  if (item.booked) throw conflict('booked', 'Already booked')
  if (!/^\d+$/.test(item.amount)) throw invalid('Bad amount in the report')
  await receive(app, { type: 'clearing', final: true, ...item, amount: BigInt(item.amount) })
  await app.store.tx(async t => {
    const [own] = await t.find('clearings', { network_id: item.id })
    await t.update('clearings', own.id, { settled: true })
    const missing = report.missing.map((x: any) => (x.id === itemId ? { ...x, booked: true } : x))
    await t.update('closes', closeId, { report: { ...report, missing }, ok: !report.different.length && missing.every((x: any) => x.booked) })
    await audit(t, app, staff.name, 'missing payment booked', own.customer_id!, item.merchant)
  })
}

export async function books(app: App) {
  const rows = await app.store.balances('')
  const total = (c: Currency) => rows.reduce((s, l) => s + (l.currency === c ? l.amount : 0n), 0n)
  const group = new Map<string, { account: string; currency: Currency; amount: bigint }>()
  for (const l of rows) {
    const account = l.account.replace(/^customer:.*:/, 'customers:'), k = account + l.currency
    group.set(k, { account, currency: l.currency, amount: (group.get(k)?.amount ?? 0n) + l.amount })
  }
  return {
    accounts: [...group.values()], total: { EUR: total('EUR'), USDC: total('USDC') }, safeguarding: await safeguarding(app.store),
    journal: await app.store.journal({ limit: 40 }), closes: await app.store.find('closes', {}, { limit: 10 }),

    position: await app.store.balance(acc.fx, 'USDC'),
  }
}
