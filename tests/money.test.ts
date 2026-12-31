import { describe, expect, it } from 'vitest'
import { customerRates } from '../src/app.ts'
import { moveDispute, openDispute } from '../src/services/disputes.ts'
import { bookMissing, closeDay, safeguarding } from '../src/services/finance.ts'
import { bankMessage, dispatchTransfers, exchange, sendTransfer } from '../src/services/money.ts'
import { checkPin } from '../src/services/customers.ts'
import { freshDriver, COFFEE, PIN, STORES, world } from './world.ts'
import { postgresStore } from '../src/store/postgres.ts'

const HANNA = { name: 'Hanna Weber', iban: 'DE89 3704 0044 0532 0130 00', pin: PIN }
let n = 0
const request_id = () => `request-${++n}`

describe.each(STORES)('money on %s', kind => {
  it('books a deposit once, and refuses one for nobody', async () => {
    const w = await world(kind), c = await w.customer()
    const m = { type: 'deposit', id: 'SEPA-1', currency: 'EUR', to: c.iban, amount: '1200.00', sender: 'Employer' }
    await Promise.all([bankMessage(w.app, m), bankMessage(w.app, m), bankMessage(w.app, m)])
    expect((await w.money(c.id)).eur).toBe(120_000n)
    await expect(bankMessage(w.app, { ...m, id: 'SEPA-2', to: 'LT00' })).rejects.toMatchObject({ status: 404 })
    await w.invariants(c.id)
  })

  it('converts at the rate the customer has seen, once', async () => {
    const w = await world(kind), c = await w.customer('Marta Petrauskaite', { eur: '100.00' })
    const { buy } = await customerRates(w.app), b = { from: 'EUR', amount: '50.00', rate: buy.toString(), request_id: 'convert-0001' }
    await Promise.all([exchange(w.app, c.id, b), exchange(w.app, c.id, b)])
    expect(await w.money(c.id)).toMatchObject({ eur: 5000n, usdc: 5000n * 10_000_000_000n / buy })
    w.rate.value = 930_000n
    await expect(exchange(w.app, c.id, { ...b, request_id: 'convert-0002' })).rejects.toMatchObject({ code: 'rate_moved' })
    await w.invariants(c.id)
  })

  it('moves money inside the bank at once, in both directions at the same time', async () => {
    const w = await world(kind), a = await w.customer('Anna First', { eur: '100.00' }), b = await w.customer('Boris Second', { eur: '100.00' })
    await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2
      ? sendTransfer(w.app, a.id, { name: b.name, iban: b.iban, pin: PIN, amount: '10.00', request_id: request_id() })
      : sendTransfer(w.app, b.id, { name: a.name, iban: a.iban, pin: PIN, amount: '20.00', request_id: request_id() }))))
    expect([(await w.money(a.id)).eur, (await w.money(b.id)).eur]).toEqual([13_000n, 7000n])
    await w.invariants(a.id, b.id)
  })

  it('sends a transfer once although the answer of the bank is lost', async () => {
    const w = await world(kind), c = await w.customer('Marta Petrauskaite', { eur: '100.00' })
    const x = await sendTransfer(w.app, c.id, { ...HANNA, amount: '40.00', request_id: request_id() })
    w.bank.outage = 'answer_lost'
    await Promise.all([dispatchTransfers(w.app), dispatchTransfers(w.app)])
    expect((await w.store.get('transfers', x.id))).toMatchObject({ status: 'sending', attempts: 1 })
    w.pass(60_000)
    await dispatchTransfers(w.app)
    w.bank.outage = 'none'
    w.pass(60_000)
    await dispatchTransfers(w.app)
    expect((await w.store.get('transfers', x.id))!.status).toBe('completed')
    expect(w.bank.sent.size).toBe(1)
    await bankMessage(w.app, { type: 'transfer_returned', id: x.id, reason: 'Account closed' })
    await bankMessage(w.app, { type: 'transfer_returned', id: x.id, reason: 'Account closed' })
    expect((await w.money(c.id)).eur).toBe(10_000n)
    await w.invariants(c.id)
  })

  it('sends again when the bank has certainly not received it, and gives money back on a refusal', async () => {
    const w = await world(kind), c = await w.customer('Marta Petrauskaite', { eur: '100.00' })
    await sendTransfer(w.app, c.id, { ...HANNA, amount: '40.00', request_id: request_id() })
    w.bank.outage = 'request_lost'
    await dispatchTransfers(w.app)
    w.bank.outage = 'none'
    w.pass(60_000)
    await dispatchTransfers(w.app)
    expect([...w.bank.sent.values()]).toEqual([4000n])
    w.bank.refuse.add('DE89370400440532013000')
    await sendTransfer(w.app, c.id, { ...HANNA, amount: '10.00', request_id: request_id() })
    await dispatchTransfers(w.app)
    expect((await w.money(c.id)).eur).toBe(6000n)
    await w.invariants(c.id)
  })

  it('credits a dispute at once, keeps it after a win and takes it back after a loss', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '100.00' })
    await w.network.pay(token, COFFEE, 1000n)
    await w.network.pay(token, COFFEE, 2000n)
    const [second, first] = await w.store.find('operations', { customer_id: id, type: 'card' })
    const reason = 'The goods never came'
    await expect(openDispute(w.app, id, { operation: first.id, reason })).rejects.toMatchObject({ code: 'not_final' })
    await w.network.night()
    await openDispute(w.app, id, { operation: first.id, reason })
    await openDispute(w.app, id, { operation: second.id, reason })
    await expect(openDispute(w.app, id, { operation: first.id, reason })).rejects.toMatchObject({ code: 'exists' })
    const [d2, d1] = await w.store.find('disputes', {})
    await expect(moveDispute(w.app, w.staff.support, d1.id, 'sent', 'ok')).rejects.toMatchObject({ status: 403 })
    for (const d of [d1, d2]) await moveDispute(w.app, w.staff.compliance, d.id, 'sent', 'Looks right')
    expect((await w.money(id)).eur).toBe(10_000n)
    await moveDispute(w.app, w.staff.compliance, d1.id, 'won', 'The shop did not answer')
    await moveDispute(w.app, w.staff.compliance, d2.id, 'lost', 'The shop proved the delivery')
    await expect(moveDispute(w.app, w.staff.compliance, d1.id, 'lost', 'again')).rejects.toMatchObject({ status: 409 })
    expect((await w.money(id)).eur).toBe(8000n)
    await w.invariants(id)
  })

  it('closes the day: pays the network, sells USDC, keeps customer money apart to the cent', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '100.00', usdc: '500' })
    const own = { at: w.app.now(), kind: 'capital', ref: '', memo: '' }
    await w.store.tx(t => t.post({ ...own, lines: [{ account: 'bank:operating', currency: 'EUR', amount: -1_000_000n }, { account: 'equity', currency: 'EUR', amount: 1_000_000n }] }))
    await w.network.pay(token, COFFEE, 3000n)
    await w.network.pay(token, COFFEE, 20_000n)
    await w.network.night()
    const { ok, report } = await closeDay(w.app, w.staff.finance)
    expect(ok).toBe(true)
    expect(report).toMatchObject({ matched: 2, paid: 23_000n, owed: 7000n, kept: 7000n })
    expect(report.fx.income).toBeGreaterThan(0n)
    const s = await safeguarding(w.store)
    expect(s.USDC.kept).toBe(s.USDC.owed)
    expect(await w.store.balance('card:settlement', 'EUR')).toBe(0n)
    expect((await closeDay(w.app, w.staff.finance)).report).toMatchObject({ matched: 0, paid: 0n, moved: 0n })
    await w.invariants(id)
  })

  it('finds a payment whose message was lost', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '100.00' })
    await w.network.pay(token, COFFEE, 3000n)
    w.network.loseNext = true
    await w.network.night()
    const { ok, report } = await closeDay(w.app, w.staff.finance)
    expect([ok, report.missing.length]).toEqual([false, 1])
    const [close] = await w.store.find('closes', {})
    await expect(bookMissing(w.app, w.staff.support, close.id, report.missing[0].id)).rejects.toMatchObject({ status: 403 })
    await bookMissing(w.app, w.staff.finance, close.id, report.missing[0].id)
    await expect(bookMissing(w.app, w.staff.finance, close.id, report.missing[0].id)).rejects.toMatchObject({ code: 'booked' })
    expect(await w.money(id)).toMatchObject({ eur: 7000n, heldEur: 0n })
    expect(await w.store.balance('card:settlement', 'EUR')).toBe(0n)
    expect((await w.store.get('closes', close.id))!.ok).toBe(true)
    expect((await closeDay(w.app, w.staff.finance)).ok).toBe(true)
    await w.invariants(id)
  })

  it('locks payments after five wrong PINs, also when they arrive together', async () => {
    const w = await world(kind), c = await w.customer()
    const out = await Promise.allSettled(Array.from({ length: 12 }, () => checkPin(w.app, c.id, '000000')))
    expect(out.filter(o => (o as PromiseRejectedResult).reason.code === 'wrong_pin')).toHaveLength(5)
    await expect(checkPin(w.app, c.id, PIN)).rejects.toMatchObject({ code: 'pin_locked' })
    w.pass(16 * 60_000)
    await checkPin(w.app, c.id, PIN)
  })
})

it('shows the name check before money leaves', async () => {
  const w = await world(), c = await w.customer('Marta Petrauskaite', { eur: '100.00' })
  const b = { ...HANNA, amount: '10.00', request_id: request_id() }
  await expect(sendTransfer(w.app, c.id, { ...b, name: 'H. Weber' })).rejects.toMatchObject({ code: 'name' })
  await expect(sendTransfer(w.app, c.id, { ...b, name: 'Someone Else', accept_name: 'close' })).rejects.toMatchObject({ code: 'name' })
  await expect(sendTransfer(w.app, c.id, { ...b, amount: '100.01' })).rejects.toMatchObject({ code: 'not_enough' })
  await expect(sendTransfer(w.app, c.id, { ...b, iban: 'DE89 3704 0044 0532 0130 01' })).rejects.toMatchObject({ status: 400 })
  expect(await sendTransfer(w.app, c.id, { ...b, name: 'Someone Else', accept_name: 'no_match' })).toMatchObject({ name_match: 'no_match' })
})

it('keeps the most important rules in the database itself', async () => {
  const db = await freshDriver(), store = await postgresStore(db, { migrate: true })
  await postgresStore(db, { migrate: true })
  const id = crypto.randomUUID(), at = new Date()
  await expect(db.tx(async q => {
    await q('insert into journal (id, at, kind, ref, memo) values ($1, $2, $3, $3, $3)', [id, at, 'x'])
    await q('insert into entries values ($1, $2, $3, $4)', [id, 'equity', 'EUR', 5n])
  })).rejects.toThrow(/add up to zero/)
  const lines = (amount: bigint) => [{ account: 'customer:x:held', currency: 'EUR' as const, amount }, { account: 'equity', currency: 'EUR' as const, amount: -amount }]
  await store.tx(t => t.post({ at, kind: 'x', ref: '', memo: '', lines: lines(5n) }))
  await expect(store.tx(t => t.post({ at, kind: 'x', ref: '', memo: '', lines: lines(-6n) }))).rejects.toThrow(/hold_not_negative/)
  for (const sql of ['update entries set amount = 1', 'delete from entries', 'truncate entries', 'delete from journal', 'update audit set note = $$x$$']) {
    if (sql.includes('audit')) await store.tx(t => t.insert('audit', { id: crypto.randomUUID(), at, actor: 'a', action: 'b', subject: 'c', note: '' }))
    await expect(db.q(sql)).rejects.toThrow(/append-only/)
  }
  expect(await store.balance('equity', 'EUR')).toBe(-5n)
})
