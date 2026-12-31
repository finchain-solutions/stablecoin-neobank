import { hashSecret, newId } from '../src/core/crypto.ts'
import { createSimulator, SHOPS } from '../src/simulator.ts'
import { issueCard } from '../src/services/cards.ts'
import { openSession, signUp } from '../src/services/customers.ts'
import { closeDay } from '../src/services/finance.ts'
import { dispatchTransfers } from '../src/services/money.ts'
import { memoryStore } from '../src/store/memory.ts'
import type { Customer, Staff } from '../src/store/types.ts'
import { DEMO_PIN, setToken, useInPage, type Who } from './backend.ts'

export interface Demo { role(r: Staff['role']): Promise<void>; customer(): Promise<void> }

/** The same services and the same HTTP interface as on a server. Only the storage is memory instead of PostgreSQL. */
export async function startDemo(): Promise<Demo> {
  const store = memoryStore(), sim = createSimulator(store, { network: newId(), bank: newId() }, { hashRounds: 1000 }), { app } = sim
  sim.skip(-6 * 86_400_000)
  await sim.capital()
  const staff = {} as Record<Staff['role'], Staff>
  for (const [role, name] of [['support', 'Ieva Support'], ['compliance', 'Jonas Compliance'], ['finance', 'Rasa Finance']] as const) {
    staff[role] = { id: newId(), email: `${role}@bank.example`, name, role, password_hash: await hashSecret(newId(), 1000) }
    await store.tx(t => t.insert('staff', staff[role]))
  }
  const person = (name: string, birth_date: string, country: string) => signUp(app, { name, email: `${name.split(' ')[0].toLowerCase()}@mail.example`, password: newId(), pin: DEMO_PIN, birth_date, country })
  const marta = await person('Marta Petrauskaite', '1991-04-12', 'LT')
  const tomas = await person('Tomas Vaitkus', '1986-09-30', 'LT')
  await sim.deposit(tomas, 'EUR', '2300.00', 'Client invoice 114')
  await person('Elena Blurova', '1998-02-03', 'EE')

  await sim.deposit(marta, 'EUR', '240.00', 'Northwind Studio, invoice 88')
  await sim.deposit(marta, 'USDC', '640', '0x51a0…77c2')
  const card = await issueCard(app, marta.id)
  const buy = async (shop: string) => { const { label: _, hint: __, hold, charge, merchant_amount, ...s } = SHOPS[shop]; await network.pay(card.token, s, hold, { ...(charge ? { charge } : {}), ...(merchant_amount ? { merchant_amount } : {}) }) }
  const { network } = sim
  for (const shops of [['market', 'coffee'], ['fuel'], ['coffee', 'casino'], ['shoes'], ['dinner'], ['market']]) {
    for (const s of shops) { sim.skip(20 * 60_000); await buy(s) }
    sim.skip(-shops.length * 20 * 60_000)
    await sim.night()
    await closeDay(app, 'system')
  }

  let who: Customer = marta, role: Staff['role'] = 'finance'
  const enter = (w: Who) => (w === 'staff' ? openSession(app, 'staff', staff[role].id) : openSession(app, 'customer', who.id))
  useInPage(async (path, init) => {
    if (path.startsWith('/simulator')) return sim.http.request(path.slice('/simulator'.length) || '/', init)
    const res = await sim.api.request(path, init)
    // After "Open an account" the demo has to know who holds the phone now.
    if (path === '/signup' && res.ok) who = (await store.find('customers', {}, { limit: 1 }))[0]
    return res
  }, enter)
  setToken('customer', await enter('customer'))
  setToken('staff', await enter('staff'))
  const job = async () => { await dispatchTransfers(app).catch(console.error); setTimeout(job, 1000) }
  void job()
  return {
    role: async r => { role = r; setToken('staff', await enter('staff')) },
    customer: async () => { who = marta; setToken('customer', await enter('customer')) },
  }
}
