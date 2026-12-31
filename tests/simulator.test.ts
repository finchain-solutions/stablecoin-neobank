import { expect, it } from 'vitest'
import { signUp } from '../src/services/customers.ts'
import { issueCard } from '../src/services/cards.ts'
import { bookMissing, closeDay } from '../src/services/finance.ts'
import { createSimulator, PAYEES, SHOPS } from '../src/simulator.ts'
import { readIban } from '../src/core/iban.ts'
import { memoryStore } from '../src/store/memory.ts'

const FINANCE = { id: 'f', email: 'f@bank.test', name: 'Finance', role: 'finance', password_hash: '' } as const
const start = async () => {
  const store = memoryStore(), sim = createSimulator(store, { network: 'n', bank: 'b' }, { hashRounds: 10 })
  await sim.capital()
  const c = await signUp(sim.app, { name: 'Marta Petrauskaite', email: 'm@mail.test', password: 'long enough password', pin: '274913', birth_date: '1991-04-12', country: 'LT' })
  await sim.deposit(c, 'EUR', '1000.00', 'Employer')
  const card = await issueCard(sim.app, c.id)
  const post = async (path: string, body: object = {}) => { const r = await sim.http.request(path, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any } }
  return { store, sim, c, card, post, world: async () => (await sim.http.request('/')).json() as Promise<any>, pay: (shop: string) => post('/pay', { shop, card: card.id }) }
}

it('the invented payees have valid account numbers', () => {
  for (const iban of Object.keys(PAYEES)) expect(readIban(iban)).toBe(iban)
})
it('every shop gets the answer that its hint promises', async () => {
  const s = await start(), answers: Record<string, boolean> = {}
  for (const shop of Object.keys(SHOPS)) answers[shop] = (await s.pay(shop)).body.approved
  expect(answers).toEqual({ coffee: true, market: true, fuel: true, dinner: true, hotel: true, shoes: true, cash: true, casino: false })
})
it('a shop can cancel before the night and refund after it, once', async () => {
  const s = await start()
  await s.pay('coffee')
  const { id } = (await s.world()).purchases[0]
  expect((await s.post('/refund', { id })).status).toBe(409)
  await s.post('/night')
  expect((await s.world()).purchases[0].state).toBe('taken')
  expect((await s.post('/refund', { id })).status).toBe(200)
  expect((await s.post('/refund', { id })).status).toBe(409)
  expect((await s.world()).purchases[0].state).toBe('refunded')
  expect(await s.store.balance(`customer:${s.c.id}:available`, 'EUR')).toBe(1000_00n)
})
it('a lost message is found at the end of the day and booked', async () => {
  const s = await start()
  await s.pay('fuel')
  await s.post('/settings', { lose_next: true })
  await s.post('/night')
  await closeDay(s.sim.app, FINANCE)
  const [close] = await s.store.find('closes', {})
  expect(close.ok).toBe(false)
  const [missing] = (close.report as any).missing
  expect(missing).toMatchObject({ merchant: 'Northway Fuel' })
  await bookMissing(s.sim.app, FINANCE, close.id, missing.id)
  expect((await closeDay(s.sim.app, FINANCE)).ok).toBe(true)
  expect(await s.store.balance(`customer:${s.c.id}:available`, 'EUR')).toBe(1000_00n - 63_40n)
})
