import { newId } from '../core/crypto.ts'
import { SCHEMA } from './schema.ts'
import { checkEntry, Duplicate, type Journal, type Store, type Table, type Tx } from './types.ts'

export type Sql = (text: string, params?: unknown[]) => Promise<any[]>
/** The smallest useful driver: node-postgres on a server, PGlite in tests. Both return bigint for int8. */
export interface Driver {
  q: Sql
  tx<T>(work: (q: Sql) => Promise<T>): Promise<T>
  script(sql: string): Promise<void>
}

export async function postgresStore(db: Driver, o: { migrate: boolean }): Promise<Store> {
  if (o.migrate) await db.script(SCHEMA)
  // Column names come from the code, but they are still checked: this is the one place that puts names into SQL.
  const name = (s: string) => { if (!/^[a-z_0-9]+$/.test(s)) throw new Error(`Bad column ${s}`); return s }
  const param = (v: unknown) => (v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v)
  const clean = ({ seq: _, ...row }: any) => row

  const reader = (q: Sql) => ({
    async get(t: Table, id: string) {
      const [r] = await q(`select * from ${name(t)} where id = $1`, [id])
      return r && clean(r)
    },
    async find(t: Table, where: object, o: any = {}) {
      const p: unknown[] = [], cond: string[] = []
      const eq = ([k, v]: [string, unknown]) => { p.push(param(v)); return `${name(k)} is not distinct from $${p.length}` }
      cond.push(...Object.entries(where).map(eq))
      if (o.without) cond.push(`not (${Object.entries(o.without).map(eq).join(' and ')})`)
      if (o.since) { p.push(o.since); cond.push(`created_at >= $${p.length}`) }
      const sql = `select * from ${name(t)} ${cond.length ? 'where ' + cond.join(' and ') : ''} order by seq ${o.oldest ? '' : 'desc'} ${o.limit ? `limit ${Number(o.limit)}` : ''}`
      return (await q(sql, p)).map(clean)
    },
    async balance(account: string, currency: string) {
      const [r] = await q('select amount from balances where account = $1 and currency = $2', [account, currency])
      return r?.amount ?? 0n
    },
    async balances(prefix: string) {
      return q('select account, currency, amount from balances where starts_with(account, $1) order by account collate "C", currency', [prefix])
    },
    async journal(o: { ref?: string; limit?: number }) {
      const heads = await q(`select * from journal ${o.ref ? 'where ref = $1' : ''} order by seq desc limit ${Number(o.limit ?? 100)}`, o.ref ? [o.ref] : [])
      const lines = heads.length ? await q('select * from entries where journal_id = any($1)', [heads.map(h => h.id)]) : []
      return heads.map(h => ({ ...clean(h), lines: lines.filter(l => l.journal_id === h.id).map(({ account, currency, amount }) => ({ account, currency, amount })) }))
    },
  })
  const writer = (q: Sql) => ({
    ...reader(q),
    async lock(t: Table, id: string) {
      const [r] = await q(`select * from ${name(t)} where id = $1 for update`, [id])
      return r && clean(r)
    },
    async insert(t: Table, row: object) {
      const cols = Object.keys(row).map(name)
      await q(`insert into ${name(t)} (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row).map(param))
    },
    async update(t: Table, id: string, change: object) {
      const cols = Object.keys(change).map(name)
      const out = await q(`update ${name(t)} set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} where id = $1 returning id`, [id, ...Object.values(change).map(param)])
      if (!out.length) throw new Error(`${t} ${id} does not exist`)
    },
    async remove(t: Table, id: string) { await q(`delete from ${name(t)} where id = $1`, [id]) },
    async post(e: Omit<Journal, 'id'>) {
      checkEntry(e.lines)
      const id = newId()
      await q('insert into journal (id, at, kind, ref, memo) values ($1, $2, $3, $4, $5)', [id, e.at, e.kind, e.ref, e.memo])
      // Always in the same order, so that two transactions never wait for each other's balances.
      const lines = [...e.lines].sort((a, b) => (a.account + a.currency < b.account + b.currency ? -1 : 1))
      for (const l of lines) await q('insert into entries values ($1, $2, $3, $4)', [id, l.account, l.currency, l.amount])
    },
  })
  return {
    ...reader(db.q),
    async tx(work: (t: Tx) => Promise<any>) {
      for (let attempt = 1; ; attempt++) {
        try {
          return await db.tx(q => work(writer(q) as unknown as Tx))
        } catch (e: any) {
          if (e?.code === '23505') throw new Duplicate(e.constraint ?? 'duplicate')
          // Deadlock: PostgreSQL cancelled this one so that the other could finish. Nothing was saved, so it is safe to repeat.
          if (e?.code !== '40P01' || attempt === 5) throw e
        }
      }
    },
  } as unknown as Store
}
