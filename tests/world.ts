import { createApi } from '../src/api.ts'
import { acc, type App } from '../src/app.ts'
import { hashSecret, newId, signMessage } from '../src/core/crypto.ts'
import { simulatedBank, simulatedIdentity, simulatedNetwork, simulatedProcessor, type Shop } from '../src/partners/simulated.ts'
import { issueCard } from '../src/services/cards.ts'
import { signUp } from '../src/services/customers.ts'
import { bankMessage } from '../src/services/money.ts'
import { memoryStore } from '../src/store/memory.ts'
import { postgresStore, type Driver } from '../src/store/postgres.ts'
import type { Staff, Store } from '../src/store/types.ts'
import { expect } from 'vitest'

export const STORES = ['memory', 'postgres'] as const
export const PIN = '274913'
export const COFFEE: Shop = { merchant: 'Early Coffee', mcc: '5814', country: 'LT', channel: 'chip' }

/** `postgres` is PGlite, or a real server when TEST_DATABASE_URL is set (used in CI). */
export async function freshDriver(): Promise<Driver> {
  const url = process.env.TEST_DATABASE_URL
  if (url) {
    const { pgDriver } = await import('../src/server/pg.ts')
    const admin = pgDriver(url), name = `t_${crypto.randomUUID().replaceAll('-', '')}`
    await admin.script(`create database ${name}`)
    await admin.close()
    const target = new URL(url)
    target.pathname = `/${name}`
    return pgDriver(target.href)
  }
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create({ parsers: { 20: (v: string) => BigInt(v) } })
  return {
    q: async (text, params) => (await pg.query(text, params)).rows as never,
    tx: work => pg.transaction(t => work(async (text, params) => (await t.query(text, params)).rows as never)) as never,
    script: async sql => { await pg.exec(sql) },
  }
}
const freshStore = async (kind: typeof STORES[number]): Promise<Store> => (kind === 'memory' ? memoryStore() : postgresStore(await freshDriver(), { migrate: true }))

export async function world(kind: typeof STORES[number] = 'memory') {
  let time = Date.parse('2027-03-01T09:00:00Z')
  const now = () => new Date(time), store = await freshStore(kind)
  const rate = { value: 920_000n }, bank = simulatedBank({ DE89370400440532013000: 'Hanna Weber' }), processor = simulatedProcessor()
  const keys = { network: 'network-key', bank: 'bank-key' }
  const network = simulatedNetwork({ call: async (path, init) => api.request(path, init), key: keys.network, now })
  const app: App = { store, now, bank, network, processor, identity: simulatedIdentity, rates: { mid: async () => rate.value }, keys, hashRounds: 10 }
  const api = createApi(app)
  const staff = {} as Record<Staff['role'], Staff>
  for (const role of ['support', 'compliance', 'finance'] as const) {
    staff[role] = { id: newId(), email: `${role}@bank.test`, name: role, role, password_hash: await hashSecret('staff password', 10) }
    await store.tx(t => t.insert('staff', staff[role]))
  }
  let deposits = 0
  const w = {
    app, api, store, bank, network, processor, staff, rate,
    pass: (ms: number) => { time += ms },
    async customer(name = 'Marta Petrauskaite', o: { eur?: string; usdc?: string } = {}) {
      const c = await signUp(app, { name, email: `${name.replace(/\W/g, '.')}@mail.test`, password: 'long enough password', pin: PIN, birth_date: '1991-04-12', country: 'LT' })
      if (o.eur) await bankMessage(app, { type: 'deposit', id: `D${++deposits}`, currency: 'EUR', to: c.iban, amount: o.eur, sender: 'Employer' })
      if (o.usdc) await bankMessage(app, { type: 'deposit', id: `D${++deposits}`, currency: 'USDC', to: c.usdc_address, amount: o.usdc, sender: '0xabc' })
      return c
    },
    async withCard(o: { eur?: string; usdc?: string } = {}, name?: string) {
      const c = await w.customer(name, o), card = await issueCard(app, c.id)
      return { c, card, id: c.id, token: card.token }
    },
    async money(id: string) {
      const b = (a: string, c: 'EUR' | 'USDC') => store.balance(a, c)
      return { eur: await b(acc.available(id), 'EUR'), usdc: await b(acc.available(id), 'USDC'), heldEur: await b(acc.held(id), 'EUR'), heldUsdc: await b(acc.held(id), 'USDC') }
    },
    auth: async (id: string) => (await store.find('authorizations', { network_id: id }))[0],
    /** What must be true after anything at all. */
    async invariants(...customers: string[]) {
      const all = await store.balances('')
      for (const cur of ['EUR', 'USDC'] as const) expect(all.reduce((s, l) => s + (l.currency === cur ? l.amount : 0n), 0n), `ledger ${cur}`).toBe(0n)
      for (const id of customers) {
        const m = await w.money(id), open = await store.find('authorizations', { customer_id: id, status: 'open' }), ops = await store.find('operations', { customer_id: id })
        const held = (c: string) => open.reduce((s, a) => s + (a.source === c ? a.held : 0n), 0n)
        const history = (c: string) => ops.reduce((s, o) => s + (o.currency === c && ['pending', 'completed'].includes(o.status) ? o.amount : 0n), 0n)
        expect(m.heldEur, 'EUR on hold').toBe(held('EUR'))
        expect(m.heldUsdc, 'USDC on hold').toBe(held('USDC'))
        expect(m.eur, 'EUR history adds up to the balance').toBe(history('EUR'))
        expect(m.usdc, 'USDC history adds up to the balance').toBe(history('USDC'))
      }
    },
    async post(path: string, body: unknown, token = '') {
      const res = await api.request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } })
      return { status: res.status, body: await res.json() as any }
    },
    async signed(path: string, body: object, key: string, at = now()) {
      const text = JSON.stringify(body)
      return api.request(path, { method: 'POST', body: text, headers: { Signature: await signMessage(key, text, at) } })
    },
  }
  return w
}
