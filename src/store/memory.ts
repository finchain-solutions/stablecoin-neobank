import { newId } from '../core/crypto.ts'
import { checkEntry, Duplicate, UNIQUE, type Journal, type Line, type Store, type Table, type Tx } from './types.ts'

/** Transactions run one after another and undo themselves on an error, so the services cannot tell this from a database. */
export function memoryStore(): Store {
  const tables = new Map<string, Map<string, any>>(), balances = new Map<string, bigint>(), journal: Journal[] = []
  const rows = (t: Table) => tables.get(t) ?? tables.set(t, new Map()).get(t)!
  const copy = <T>(v: T): T => structuredClone(v)
  let queue: Promise<unknown> = Promise.resolve()

  const read = {
    async get(t: Table, id: string) { return copy(rows(t).get(id)) },
    async find(t: Table, where: object, o: any = {}) {
      const eq = (r: any, w: object) => Object.entries(w).every(([k, v]) => r[k] === v)
      let out = [...rows(t).values()].filter(r => eq(r, where) && !(o.without && eq(r, o.without)) && !(o.since && r.created_at < o.since))
      if (!o.oldest) out.reverse()
      if (o.limit) out = out.slice(0, o.limit)
      return copy(out)
    },
    async balance(account: string, currency: string) { return balances.get(`${account}|${currency}`) ?? 0n },
    async balances(prefix: string) {
      return [...balances].map(([k, amount]) => { const [account, currency] = k.split('|'); return { account, currency, amount } as Line })
        .filter(l => l.account.startsWith(prefix)).sort((a, b) => (a.account + a.currency < b.account + b.currency ? -1 : 1))
    },
    async journal(o: { ref?: string; limit?: number }) {
      return copy(journal.filter(j => !o.ref || j.ref === o.ref).reverse().slice(0, o.limit ?? 100))
    },
  }
  function writer(undo: (() => void)[]): Tx {
    const unique = (t: Table, row: any) => {
      for (const cols of (UNIQUE[t] ?? []) as string[][]) for (const r of rows(t).values()) {
        if (r.id !== row.id && cols.every(c => r[c] === row[c])) throw new Duplicate(`${t}: ${cols.join(', ')}`)
      }
    }
    return {
      ...read,
      lock: read.get,
      async insert(t: Table, row: any) {
        if (rows(t).has(row.id)) throw new Duplicate(`${t}: id`)
        unique(t, row)
        rows(t).set(row.id, copy(row))
        undo.push(() => rows(t).delete(row.id))
      },
      async update(t: Table, id: string, change: object) {
        const before = rows(t).get(id)
        if (!before) throw new Error(`${t} ${id} does not exist`)
        const after = { ...before, ...copy(change) }
        unique(t, after)
        rows(t).set(id, after)
        undo.push(() => rows(t).set(id, before))
      },
      async remove(t: 'sessions', id: string) {
        const before = rows(t).get(id)
        rows(t).delete(id)
        if (before) undo.push(() => rows(t).set(id, before))
      },
      async post(entry: Omit<Journal, 'id'>) {
        checkEntry(entry.lines)
        journal.push(copy({ ...entry, id: newId() }))
        undo.push(() => journal.pop())
        for (const l of entry.lines) {
          const k = `${l.account}|${l.currency}`, before = balances.get(k)
          balances.set(k, (before ?? 0n) + l.amount)
          undo.push(() => (before === undefined ? balances.delete(k) : balances.set(k, before)))
        }
      },
    } as unknown as Tx
  }
  return {
    ...read,
    tx(work: (t: Tx) => Promise<any>) {
      const run = queue.then(async () => {
        const undo: (() => void)[] = []
        try { return await work(writer(undo)) } catch (e) { while (undo.length) undo.pop()!(); throw e }
      })
      queue = run.catch(() => {})
      return run
    },
  } as unknown as Store
}
