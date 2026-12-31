import { Hono } from 'hono'
import { createApi } from './api.ts'
import { acc, line, type App } from './app.ts'
import { newId, signMessage } from './core/crypto.ts'
import { AppError, notFound } from './core/errors.ts'
import { formatAmount, parseAmount, type Currency } from './core/money.ts'
import { simulatedBank, simulatedIdentity, simulatedNetwork, simulatedProcessor, simulatedRates, type Outage, type Shop } from './partners/simulated.ts'
import { expireHolds } from './services/network.ts'
import type { Store } from './store/types.ts'

/** `hold` is what the shop asks for, `charge` is what it takes at night. */
export const SHOPS: Record<string, Shop & { label: string; hold: bigint; charge?: bigint; merchant_amount?: string; hint: string }> = {
  coffee: { label: 'Coffee', merchant: 'Early Coffee', mcc: '5814', country: 'LT', channel: 'chip', hold: 3_80n, hint: 'An ordinary payment' },
  market: { label: 'Groceries', merchant: 'Corner Market', mcc: '5411', country: 'LT', channel: 'chip', hold: 46_25n, hint: 'An ordinary payment' },
  fuel: { label: 'Fuel pump', merchant: 'Northway Fuel', mcc: '5542', country: 'LT', channel: 'chip', hold: 120_00n, charge: 63_40n, hint: 'Holds 120.00, takes 63.40' },
  dinner: { label: 'Restaurant', merchant: 'Green Fork', mcc: '5812', country: 'LT', channel: 'chip', hold: 48_00n, charge: 55_20n, hint: 'A tip is added later' },
  hotel: { label: 'Hotel', merchant: 'Hotel Amber', mcc: '7011', country: 'LV', channel: 'chip', hold: 110_00n, hint: 'You can add a night' },
  shoes: { label: 'Online shop, USD', merchant: 'Harbor Shoes', mcc: '5661', country: 'US', channel: 'online', hold: 82_40n, merchant_amount: '95.00 USD', hint: 'From another country' },
  cash: { label: 'Cash machine', merchant: 'ATM Vilnius 14', mcc: '6011', country: 'LT', channel: 'atm', hold: 100_00n, hint: 'Never approved without the bank' },
  casino: { label: 'Online casino', merchant: 'Lucky Reef', mcc: '7995', country: 'MT', channel: 'online', hold: 25_00n, hint: 'Blocked from the start' },
}
/** Payees that exist outside the bank, for the name check. */
export const PAYEES = { LT737300010012345678: 'Vilnius Energy', DE89370400440532013000: 'Hanna Weber' }

/**
 * The world around the bank: shops, a card network, a partner bank and a clock.
 * For demonstrations only. It answers without a login, so never switch it on next to real data.
 */
export function createSimulator(store: Store, keys: App['keys'], o: { hashRounds?: number } = {}) {
  let offset = 0
  const now = () => new Date(Date.now() + offset)
  const bank = simulatedBank(PAYEES), processor = simulatedProcessor()
  const network = simulatedNetwork({ key: keys.network, now, call: async (path, init) => api.request(path, init) })
  const app: App = { store, now, bank, network, processor, identity: simulatedIdentity, rates: simulatedRates(now), keys, ...o }
  const api = createApi(app)

  const fromBank = async (message: object) => {
    const body = JSON.stringify(message)
    const res = await api.request('/bank', { method: 'POST', body, headers: { Signature: await signMessage(keys.bank, body, now()) } })
    if (!res.ok) throw new AppError(409, 'bank', (await res.json()).message)
  }
  const sim = {
    app, api, network, bank, now,
    skip(ms: number) { offset += ms },
    deposit: (customer: { iban: string; usdc_address: string }, currency: Currency, amount: string, sender: string) =>
      fromBank({ type: 'deposit', id: newId(), currency, amount, sender, to: currency === 'EUR' ? customer.iban : customer.usdc_address }),
    /** The company's own money: to pay the network before customers' money arrives, and USDC to sell to customers. */
    async capital() {
      const lines = (account: string, currency: Currency, amount: bigint) => [line(account, currency, -amount), line(acc.equity, currency, amount)]
      await store.tx(t => t.post({ at: now(), kind: 'capital', ref: '', memo: 'Own funds of the company', lines: [...lines(acc.operating, 'EUR', 50_000_00n), ...lines(acc.custody, 'USDC', 20_000_000_000n)] }))
    },
    async night() {
      offset += 86_400_000
      await network.night()
      await expireHolds(app)
    },
    http: new Hono(),
  }

  const http = sim.http
  const read = (c: any) => c.req.json().catch(() => ({})) as Promise<any>
  http.onError((e, c) => c.json({ error: 'simulator', message: e.message }, e instanceof AppError ? e.status as 409 : 500))
  const purchase = (id: string) => { const p = network.purchases.find(x => x.id === id); if (!p) throw notFound('Purchase'); return p }
  http.get('/', async c => {
    const file = await network.settlementFile(), has = (id: string) => file.some(f => f.id === id || (f.authorization === id && !f.id.endsWith('-refund')))
    return c.json({
      today: now().toISOString(), network_down: network.down, lose_next: network.loseNext, bank: bank.outage,
      shops: Object.entries(SHOPS).map(([id, s]) => ({ id, label: s.label, hint: s.hint, price: formatAmount(s.hold, 'EUR') })),
      purchases: network.purchases.slice(-6).reverse().map(p => ({
        id: p.id, merchant: p.merchant, mcc: p.mcc, hold: formatAmount(p.hold, 'EUR'),
        state: !p.approved || p.charge === null ? 'closed' : has(`${p.id}-refund`) ? 'refunded' : has(p.id) ? 'taken' : 'held',
      })),
    })
  })
  http.post('/pay', async c => {
    const b = await read(c), s = SHOPS[b.shop]
    if (!s) throw notFound('Shop')
    const { label: _, hint: __, hold, charge, merchant_amount, ...shop } = s
    const p = await network.pay(`card_${b.card}`, shop, hold, { ...(charge ? { charge } : {}), ...(merchant_amount ? { merchant_amount } : {}) })
    return c.json({ approved: p.approved, code: p.code, reason: p.reason })
  })
  http.post('/increment', async c => { const p = purchase((await read(c)).id); return c.json(await network.increment(p.id, p.hold * 2n)) })
  http.post('/cancel', async c => { await network.cancel(purchase((await read(c)).id).id); return c.json({ ok: true }) })
  http.post('/refund', async c => {
    const p = purchase((await read(c)).id)
    if (!(await network.settlementFile()).some(f => f.authorization === p.id)) throw new AppError(409, 'early', 'The shop has not taken this money yet. Cancel the payment, or wait for the night.')
    if ((await network.settlementFile()).some(f => f.id === `${p.id}-refund`)) throw new AppError(409, 'done', 'Already refunded')
    await network.refund(p.id)
    return c.json({ ok: true })
  })
  http.post('/night', async c => { await sim.night(); return c.json({ ok: true }) })
  http.post('/settings', async c => {
    const b = await read(c)
    if (typeof b.network_down === 'boolean') { network.down = b.network_down; await network.deliverAdvices() }
    if (typeof b.lose_next === 'boolean') network.loseNext = b.lose_next
    if (['none', 'answer_lost', 'request_lost'].includes(b.bank)) bank.outage = b.bank as Outage
    return c.json({ ok: true })
  })
  http.post('/deposit', async c => {
    const b = await read(c), [to] = await store.find('customers', { iban: String(b.iban) }), currency: Currency = b.currency === 'USDC' ? 'USDC' : 'EUR'
    if (!to) throw notFound('Customer')
    parseAmount(b.amount, currency)
    await sim.deposit(to, currency, b.amount, currency === 'EUR' ? 'Northwind Studio, salary' : '0x51a0…77c2')
    return c.json({ ok: true })
  })
  /** In real life the number is shown in a frame of the card processor and never passes through this service. */
  http.get('/card/:id', c => c.json({ number: processor.number(`card_${c.req.param('id')}`), cvc: '123' }))
  return sim
}
export type Simulator = ReturnType<typeof createSimulator>
