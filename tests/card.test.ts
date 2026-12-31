import { describe, expect, it } from 'vitest'
import { changeCard } from '../src/services/cards.ts'
import { setStatus } from '../src/services/customers.ts'
import { expireHolds, receive } from '../src/services/network.ts'
import { COFFEE, PIN, STORES, world } from './world.ts'

const DAY = 86_400_000
describe.each(STORES)('card on %s', kind => {
  it('holds the money, then takes it', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '100.00' })
    const p = await w.network.pay(token, COFFEE, 380n)
    expect(p).toMatchObject({ approved: true, code: '00' })
    expect(await w.money(id)).toMatchObject({ eur: 9620n, heldEur: 380n })
    await w.network.night()
    expect(await w.money(id)).toMatchObject({ eur: 9620n, heldEur: 0n })
    expect(await w.store.balance('card:settlement', 'EUR')).toBe(380n)
    await w.invariants(id)
  })

  it('pays with USDC at a rate that is fixed when the card is used', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '1.00', usdc: '100' })
    await w.network.pay(token, COFFEE, 920n)
    const { heldUsdc } = await w.money(id)
    expect(heldUsdc).toBe(10_050_252n) // 9.20 EUR at 0.9154, rounded up
    w.rate.value = 700_000n
    await w.network.night()
    expect(await w.money(id)).toEqual({ eur: 100n, usdc: 100_000_000n - heldUsdc, heldEur: 0n, heldUsdc: 0n })
    await w.invariants(id)
  })

  it('answers a repeated message in the same way and books it once', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '10.00' })
    const m = { type: 'authorization', id: 'A1', card: token, amount: 600n, ...COFFEE, merchant_amount: '6.00 EUR' } as const
    const answers = await Promise.all(Array.from({ length: 5 }, () => receive(w.app, m)))
    expect(new Set(answers.map(a => a.code))).toEqual(new Set(['00']))
    expect(await w.money(id)).toMatchObject({ eur: 400n, heldEur: 600n })
    const c = { type: 'clearing', id: 'C1', kind: 'purchase', authorization: 'A1', card: token, amount: 600n, merchant: 'x', mcc: '5814', country: 'LT', final: true } as const
    await Promise.all([receive(w.app, c), receive(w.app, c), receive(w.app, c)])
    expect(await w.money(id)).toMatchObject({ eur: 400n, heldEur: 0n })
    await w.invariants(id)
  })

  it('does not let two purchases at the same moment spend the same money', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '10.00' })
    const out = await Promise.all(Array.from({ length: 8 }, () => w.network.pay(token, COFFEE, 400n)))
    expect(out.filter(p => p.approved)).toHaveLength(2)
    expect(out.find(p => !p.approved)).toMatchObject({ code: '51' })
    await w.invariants(id)
  })

  it('takes less than the hold at a fuel pump and more at a restaurant', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '200.00' })
    await w.network.pay(token, { ...COFFEE, merchant: 'Fuel', mcc: '5542' }, 12_000n, { charge: 6340n })
    await w.network.pay(token, { ...COFFEE, merchant: 'Dinner', mcc: '5812' }, 5000n, { charge: 5750n })
    expect(await w.money(id)).toMatchObject({ eur: 3000n, heldEur: 17_000n })
    await w.network.night()
    expect(await w.money(id)).toMatchObject({ eur: 20_000n - 6340n - 5750n, heldEur: 0n })
    await w.invariants(id)
  })

  it('handles a parcel that ships in parts, then a cancelled rest', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ usdc: '200' })
    const p = await w.network.pay(token, { ...COFFEE, channel: 'online' }, 10_000n)
    const part = { type: 'clearing', kind: 'purchase', authorization: p.id, card: token, merchant: 'Shop', mcc: '5311', country: 'LT', final: false } as const
    await receive(w.app, { ...part, id: 'P1', amount: 3000n })
    await receive(w.app, { ...part, id: 'P2', amount: 2500n })
    expect((await w.auth(p.id))).toMatchObject({ status: 'open', held_eur: 4500n, cleared: 5500n })
    await w.invariants(id)
    await receive(w.app, { type: 'reversal', id: p.id, amount: 5500n })
    expect((await w.auth(p.id))).toMatchObject({ status: 'closed', held: 0n, amount: 5500n })
    await w.invariants(id)
  })

  it('adds a hotel night, and keeps the first hold when the second is refused', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '300.00' })
    const p = await w.network.pay(token, { ...COFFEE, merchant: 'Hotel', mcc: '7011' }, 10_000n)
    expect(await w.network.increment(p.id, 20_000n)).toMatchObject({ approved: true })
    expect(await w.network.increment(p.id, 20_000n)).toMatchObject({ approved: true })
    expect(await w.money(id)).toMatchObject({ eur: 10_000n, heldEur: 20_000n })
    expect(await w.network.increment(p.id, 40_000n)).toMatchObject({ approved: false, code: '51' })
    expect(await w.money(id)).toMatchObject({ heldEur: 20_000n })
    await w.invariants(id)
  })

  it('refuses a purchase whose cancellation arrived first', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '10.00' })
    await receive(w.app, { type: 'reversal', id: 'LATE', amount: 0n })
    await receive(w.app, { type: 'reversal', id: 'LATE', amount: 0n })
    const r = await receive(w.app, { type: 'authorization', id: 'LATE', card: token, amount: 500n, ...COFFEE, merchant_amount: '' })
    expect(r).toMatchObject({ approved: false, reason: 'Cancelled before it arrived' })
    expect(await w.money(id)).toMatchObject({ eur: 1000n, heldEur: 0n })
  })

  it('gives an unused hold back after a week, and still pays a shop that comes later', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '10.00' })
    const p = await w.network.pay(token, COFFEE, 900n)
    w.pass(6 * DAY)
    expect(await expireHolds(w.app)).toBe(0)
    w.pass(2 * DAY)
    expect(await expireHolds(w.app)).toBe(1)
    expect(await w.money(id)).toMatchObject({ eur: 1000n, heldEur: 0n })
    await w.network.pay(token, COFFEE, 800n)
    await w.network.night()
    expect(await w.money(id)).toMatchObject({ eur: -700n, heldEur: 0n })
    expect((await w.auth(p.id)).status).toBe('expired')
    await w.invariants(id)
  })

  it('accepts what the network decided while the bank was down', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ eur: '30.00' })
    w.network.down = true
    expect(await w.network.pay(token, COFFEE, 4000n)).toMatchObject({ approved: true })
    expect(await w.network.pay(token, COFFEE, 6000n)).toMatchObject({ approved: false, code: '91' })
    expect(await w.money(id)).toMatchObject({ eur: 3000n })
    w.network.down = false
    await w.network.deliverAdvices()
    expect(await w.money(id)).toMatchObject({ eur: -1000n, heldEur: 4000n })
    const ops = await w.store.find('operations', { customer_id: id, type: 'card' })
    expect(ops.map(o => o.status)).toEqual(['declined', 'pending'])
    await w.network.night()
    await w.invariants(id)
  })

  it('puts the part above the hold into euros when USDC is not enough', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ usdc: '10' })
    await w.network.pay(token, COFFEE, 900n, { charge: 1000n })
    await w.network.night()
    expect(await w.money(id)).toMatchObject({ eur: -100n, heldUsdc: 0n })
    await w.invariants(id)
  })

  it('books a refund in euros', async () => {
    const w = await world(kind), { id, token } = await w.withCard({ usdc: '50' })
    const p = await w.network.pay(token, COFFEE, 2000n)
    await w.network.night()
    await w.network.refund(p.id)
    expect(await w.money(id)).toMatchObject({ eur: 2000n })
    await w.invariants(id)
  })
})

describe('card rules', () => {
  it.each([
    ['frozen card', { status: 'frozen' }, {}, 500n, '62'],
    ['lost card', { status: 'lost' }, {}, 500n, '41'],
    ['online payments off', { online: false }, { channel: 'online' }, 500n, '57'],
    ['cash machines off', { atm: false }, { channel: 'atm' }, 500n, '57'],
    ['abroad off', { abroad: false }, { country: 'US' }, 500n, '57'],
    ['gambling is off from the start', { online: true }, { mcc: '7995' }, 500n, '57'],
    ['limit per payment', { payment_limit: '4.99' }, {}, 500n, '61'],
    ['limit per day', { daily_limit: '4.99' }, {}, 500n, '61'],
    ['no money', { funding: 'EUR' }, {}, 90_000n, '51'],
  ] as const)('refuses: %s', async (_name, change, shop, amount, code) => {
    const w = await world(), { id, card, token } = await w.withCard({ eur: '100.00' })
    await changeCard(w.app, id, card.id, { ...change, pin: PIN })
    const r = await w.network.pay(token, { ...COFFEE, ...shop }, amount)
    expect(r).toMatchObject({ approved: false, code })
    expect(await w.money(id)).toMatchObject({ eur: 10_000n, heldEur: 0n })
  })
  it('counts the last 24 hours, not the calendar day, and gives back what was cancelled', async () => {
    const w = await world(), { id, card, token } = await w.withCard({ eur: '500.00' })
    await changeCard(w.app, id, card.id, { daily_limit: '100.00' })
    const a = await w.network.pay(token, COFFEE, 6000n)
    expect((await w.network.pay(token, COFFEE, 6000n)).code).toBe('61')
    await w.network.cancel(a.id)
    expect((await w.network.pay(token, COFFEE, 6000n)).approved).toBe(true)
    w.pass(20 * 3600_000)
    expect((await w.network.pay(token, COFFEE, 6000n)).code).toBe('61')
    w.pass(5 * 3600_000)
    expect((await w.network.pay(token, COFFEE, 6000n)).approved).toBe(true)
  })
  it('refuses an unknown card, an expired card and a frozen customer', async () => {
    const w = await world(), { id, token } = await w.withCard({ eur: '50.00' })
    expect((await w.network.pay('nobody', COFFEE, 100n)).code).toBe('14')
    await setStatus(w.app, w.staff.support, id, 'frozen', 'Customer called')
    expect((await w.network.pay(token, COFFEE, 100n)).code).toBe('62')
    await setStatus(w.app, w.staff.compliance, id, 'active', 'Checked')
    w.pass(5 * 366 * DAY)
    expect((await w.network.pay(token, COFFEE, 100n)).code).toBe('54')
  })
  it('makes a card stricter without a PIN, and looser only with one', async () => {
    const w = await world(), { id, card } = await w.withCard()
    await changeCard(w.app, id, card.id, { status: 'frozen', payment_limit: '10.00' })
    await expect(changeCard(w.app, id, card.id, { status: 'active' })).rejects.toMatchObject({ code: 'wrong_pin' })
    await expect(changeCard(w.app, id, card.id, { payment_limit: '20.00' })).rejects.toMatchObject({ code: 'wrong_pin' })
    await expect(changeCard(w.app, id, card.id, { gambling: true })).rejects.toMatchObject({ code: 'wrong_pin' })
    await changeCard(w.app, id, card.id, { status: 'active', payment_limit: '20.00', pin: PIN })
    const { c } = await w.withCard({}, 'Other Person')
    await expect(changeCard(w.app, c.id, card.id, { status: 'frozen' })).rejects.toMatchObject({ status: 404 })
  })
})
