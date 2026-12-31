import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { need, type App } from './app.ts'
import { verifyMessage } from './core/crypto.ts'
import { AppError, invalid, notFound } from './core/errors.ts'
import { formatAmount, parseAmount } from './core/money.ts'
import * as cards from './services/cards.ts'
import * as customers from './services/customers.ts'
import * as disputes from './services/disputes.ts'
import * as finance from './services/finance.ts'
import * as money from './services/money.ts'
import * as network from './services/network.ts'
import type { Customer, Staff } from './store/types.ts'

type Env = { Variables: { token: string; customer: Customer; staff: Staff } }
const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/
const SECRET = new Set(['password_hash', 'pin_hash', 'pin_failures', 'pin_locked_until'])

/**
 * Amounts leave as strings of the smallest unit ("380" is 3.80 EUR), because a JSON number loses digits in many languages.
 * Secrets are removed here once, not in every handler.
 */
export const toJson = (v: unknown) => JSON.stringify(v, (k, x) => (SECRET.has(k) ? undefined : typeof x === 'bigint' ? x.toString() : x))

/** The whole HTTP interface. It is a plain `Request -> Response` function, so the browser demo runs it without a server. */
export function createApi(app: App): Hono<Env> {
  const api = new Hono<Env>()
  const json = (c: Context, v: unknown, status = 200) => c.body(toJson(v), status as 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  const body = async (c: Context): Promise<any> => {
    const b = await c.req.json().catch(() => null)
    if (!b || typeof b !== 'object') throw invalid('Send a JSON object')
    return b
  }
  const done = (c: Context) => json(c, { ok: true })
  const id = (c: Context) => { const v = c.req.param('id') ?? ''; if (!UUID.test(v)) throw notFound('Item'); return v }

  api.use(bodyLimit({ maxSize: 64 * 1024, onError: () => { throw new AppError(413, 'too_large', 'The request is too large') } }))
  api.onError((e, c) => {
    if (e instanceof AppError) return json(c, { error: e.code, message: e.message }, e.status)
    console.error(e)
    return json(c, { error: 'internal', message: 'Something went wrong on our side. Your money is safe. Try again in a minute.' }, 500)
  })
  api.notFound(c => json(c, { error: 'not_found', message: 'No such address' }, 404))
  api.get('/health', async c => { await app.store.get('sessions', 'health'); return done(c) })

  // ---- partners: every message is signed ----
  const signed = async (c: Context, key: string) => {
    const text = await c.req.text()
    if (!await verifyMessage(key, text, c.req.header('signature'), app.now())) throw new AppError(401, 'signature', 'Wrong signature')
    try { return JSON.parse(text) } catch { throw invalid('Send a JSON object') }
  }
  const cents = (v: unknown) => { try { return parseAmount(v, 'EUR') } catch (e) { throw invalid((e as Error).message) } }
  api.post('/network', async c => json(c, await network.receive(app, network.readMessage(await signed(c, app.keys.network), cents))))
  api.post('/bank', async c => { await money.bankMessage(app, await signed(c, app.keys.bank)); return done(c) })

  // ---- people ----
  api.post('/signup', async c => {
    const customer = await customers.signUp(app, await body(c))
    return json(c, { token: await customers.openSession(app, 'customer', customer.id), status: customer.status }, 201)
  })
  api.post('/login', async c => { const b = await body(c); return json(c, await customers.signIn(app, b.staff === true ? 'staff' : 'customer', b.email, b.password)) })

  api.use(async (c, next) => {
    const token = /^Bearer (\w+)$/.exec(c.req.header('authorization') ?? '')?.[1]
    if (!token) throw new AppError(401, 'signed_out', 'Sign in first')
    const who = await customers.whoIs(app, token)
    c.set('token', token)
    if (who.customer) c.set('customer', who.customer)
    if (who.staff) c.set('staff', who.staff)
    await next()
  })
  api.post('/logout', async c => { await customers.signOut(app, c.var.token); return done(c) })

  api.use('/me/*', async (c, next) => { if (!c.var.customer) throw notFound('Page'); await next() })
  api.get('/me/overview', async c => json(c, await money.overview(app, c.var.customer)))
  api.get('/me/journal/:id', async c => {
    const op = await app.store.get('operations', id(c))
    if (!op || op.customer_id !== c.var.customer.id) throw notFound('Payment')
    const a = op.type === 'card' && UUID.test(op.ref) ? await app.store.get('authorizations', op.ref) : undefined
    return json(c, { operation: op, authorization: a ?? null, clearings: await app.store.find('clearings', { operation_id: op.id }, { oldest: true }) })
  })
  api.get('/me/statement', async c => {
    const ops = await app.store.find('operations', { customer_id: c.var.customer.id }, { oldest: true })
    const cell = (s: string) => `"${(/^[=+\-@\t]/.test(s) ? "'" : '') + s.replaceAll('"', '""')}"`
    const rows = ops.map(o => [o.created_at.toISOString(), o.type, o.status, cell(o.title), formatAmount(o.amount, o.currency), o.currency, cell(o.note)].join(','))
    return c.body(['date,type,status,description,amount,currency,note', ...rows].join('\r\n'), 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store' })
  })
  api.post('/me/card', async c => { await cards.issueCard(app, c.var.customer.id); return done(c) })
  api.post('/me/cards/:id', async c => { await cards.changeCard(app, c.var.customer.id, id(c), await body(c)); return done(c) })
  api.post('/me/exchange', async c => json(c, await money.exchange(app, customers.active(c.var.customer).id, await body(c))))
  api.post('/me/payee', async c => { const b = await body(c); const { iban, match } = await money.checkPayee(app, b.name, b.iban); return json(c, { iban, match }) })
  api.post('/me/transfers', async c => json(c, await money.sendTransfer(app, customers.active(c.var.customer).id, await body(c))))
  api.post('/me/disputes', async c => { await disputes.openDispute(app, c.var.customer.id, await body(c)); return done(c) })

  // ---- staff ----
  api.use('/staff/*', async (c, next) => { if (!c.var.staff) throw notFound('Page'); await next() })
  api.get('/staff/me', c => json(c, { name: c.var.staff.name, role: c.var.staff.role }))
  api.get('/staff/customers', async c => json(c, await app.store.find('customers', {}, { limit: 200 })))
  api.get('/staff/customers/:id', async c => {
    const customer = await app.store.get('customers', id(c))
    if (!customer) throw notFound('Customer')
    return json(c, { customer, balances: await app.store.balances(`customer:${customer.id}:`), operations: await app.store.find('operations', { customer_id: customer.id }, { limit: 50 }), audit: await app.store.find('audit', { subject: customer.id }, { limit: 50 }) })
  })
  api.post('/staff/customers/:id/status', async c => { const b = await body(c); await customers.setStatus(app, c.var.staff, id(c), b.status, b.note); return done(c) })
  api.get('/staff/authorizations', async c => json(c, await app.store.find('authorizations', {}, { limit: 50 })))
  api.get('/staff/authorizations/:id', async c => {
    const a = await app.store.get('authorizations', id(c))
    if (!a) throw notFound('Payment')
    return json(c, { ...a, customer: a.customer_id && (await app.store.get('customers', a.customer_id))!.name, journal: await app.store.journal({ ref: a.id }) })
  })
  api.get('/staff/disputes', async c => {
    const list = await app.store.find('disputes', {}, { limit: 100 })
    return json(c, await Promise.all(list.map(async d => ({ ...d, customer: (await app.store.get('customers', d.customer_id))!.name, merchant: (await app.store.get('operations', d.operation_id))!.title }))))
  })
  api.post('/staff/disputes/:id/status', async c => { const b = await body(c); await disputes.moveDispute(app, c.var.staff, id(c), b.status, b.note); return done(c) })
  api.get('/staff/books', async c => { need(c.var.staff, 'finance', 'compliance'); return json(c, await finance.books(app)) })
  api.post('/staff/close', async c => json(c, await finance.closeDay(app, c.var.staff)))
  api.post('/staff/closes/:id/book', async c => { await finance.bookMissing(app, c.var.staff, id(c), (await body(c)).item); return done(c) })
  api.get('/staff/audit', async c => json(c, await app.store.find('audit', {}, { limit: 100 })))
  return api
}
