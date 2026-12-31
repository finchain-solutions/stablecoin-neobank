import { acc, customerRates, line, post, show, type App } from '../app.ts'
import { newId } from '../core/crypto.ts'
import { AppError, conflict, invalid, notFound } from '../core/errors.ts'
import { compareNames, readIban, type NameMatch } from '../core/iban.ts'
import { centsFor, isCurrency, parseAmount, usdcFor, type Currency } from '../core/money.ts'
import { Duplicate, type Customer, type Operation, type Transfer, type Tx } from '../store/types.ts'
import { active, checkPin } from './customers.ts'

export function readAmount(v: unknown, c: Currency): bigint {
  let amount: bigint
  try { amount = parseAmount(v, c) } catch (e) { throw invalid((e as Error).message) }
  if (amount <= 0n) throw invalid('The amount must be above zero')
  return amount
}
const operation = (app: App, customer_id: string, o: Pick<Operation, 'type' | 'status' | 'title' | 'currency' | 'amount' | 'eur' | 'note' | 'ref'>): Operation =>
  ({ id: newId(), customer_id, ...o, created_at: app.now(), updated_at: app.now() })

async function mustHave(t: Tx, customer: string, currency: Currency, amount: bigint): Promise<void> {
  const has = await t.balance(acc.available(customer), currency)
  if (has < amount) throw new AppError(409, 'not_enough', `Not enough money. Available: ${show(has > 0n ? has : 0n, currency)}`)
}

// ---- conversion ----

/** The customer agrees to a rate, so the rate comes back with the request. If it has moved since, nothing happens. */
export async function exchange(app: App, customerId: string, b: { from?: unknown; amount?: unknown; rate?: unknown; request_id?: unknown }): Promise<Operation> {
  if (!isCurrency(b.from)) throw invalid('Choose EUR or USDC')
  const from = b.from, to = from === 'EUR' ? 'USDC' : 'EUR', give = readAmount(b.amount, from), requestId = readRequestId(b.request_id)
  const rates = await customerRates(app), rate = from === 'EUR' ? rates.buy : rates.sell
  if (b.rate !== rate.toString()) throw conflict('rate_moved', 'The rate has just changed. Look at the new amount and confirm again.')
  const get = from === 'EUR' ? usdcFor(give, rate) : centsFor(give, rate)
  if (get <= 0n) throw invalid('The amount is too small to convert')
  // The operation takes its identifier from the request, so a second click cannot convert twice.
  const ref = `exchange:${customerId}:${requestId}`
  return app.store.tx(async t => {
    active(await t.lock('customers', customerId))
    const [done] = await t.find('operations', { customer_id: customerId, ref, currency: from })
    if (done) return done
    await mustHave(t, customerId, from, give)
    await post(t, app, 'exchange', ref, `${show(give, from)} → ${show(get, to)}`, [
      line(acc.available(customerId), from, -give), line(acc.fx, from, give), line(acc.fx, to, -get), line(acc.available(customerId), to, get),
    ])
    const eur = from === 'EUR' ? give : get, title = `${from} to ${to}`
    const out = operation(app, customerId, { type: 'exchange', status: 'completed', title, currency: from, amount: -give, eur: -eur, note: '', ref })
    await t.insert('operations', out)
    await t.insert('operations', operation(app, customerId, { type: 'exchange', status: 'completed', title, currency: to, amount: get, eur, note: '', ref }))
    return out
  })
}
function readRequestId(v: unknown): string {
  if (typeof v !== 'string' || !/^[\w-]{8,64}$/.test(v)) throw invalid('Send a unique request_id, so that a repeated request cannot pay twice')
  return v
}

// ---- transfers ----

export async function checkPayee(app: App, name: unknown, ibanText: unknown): Promise<{ iban: string; match: NameMatch; own: Customer | null }> {
  const iban = readIban(ibanText)
  if (!iban) throw invalid('Check the IBAN: there is a typo in it, or the country is not supported')
  if (typeof name !== 'string' || !name.trim() || name.length > 140) throw invalid('Write the name of the person or company')
  const own = (await app.store.find('customers', { iban }))[0] ?? null
  // A bank that does not answer is not a match. The payer sees the difference.
  const match = own ? compareNames(name, own.name) : await app.bank.checkName(iban, name).catch(() => 'unavailable' as const)
  return { iban, match, own }
}

export async function sendTransfer(app: App, customerId: string, b: { name?: unknown; iban?: unknown; amount?: unknown; reference?: unknown; pin?: unknown; request_id?: unknown; accept_name?: unknown }): Promise<Transfer> {
  const requestId = readRequestId(b.request_id), amount = readAmount(b.amount, 'EUR')
  const same = async () => (await app.store.find('transfers', { customer_id: customerId, request_id: requestId }))[0]
  const known = await same()
  if (known) return known
  const payee = await checkPayee(app, b.name, b.iban)
  if (payee.own?.id === customerId) throw invalid('This is your own account')
  if (payee.match !== 'match' && b.accept_name !== payee.match) throw conflict('name', 'Look at the result of the name check first')
  await checkPin(app, customerId, b.pin)

  const name = String(b.name).trim(), reference = String(b.reference ?? '').trim().slice(0, 140)
  try {
    return await app.store.tx(async t => {
      const inside = payee.own?.status === 'active' ? payee.own : null
      if (payee.own && !inside) throw conflict('payee', 'This account cannot receive money now')
      // Two people who pay each other at the same moment must lock in the same order.
      for (const id of [customerId, ...(inside ? [inside.id] : [])].sort()) await t.lock('customers', id)
      const c = active(await t.get('customers', customerId))
      await mustHave(t, c.id, 'EUR', amount)
      const op = operation(app, c.id, { type: 'transfer', status: inside ? 'completed' : 'pending', title: name, currency: 'EUR', amount: -amount, eur: -amount, note: reference, ref: '' })
      const row: Transfer = {
        id: newId(), customer_id: c.id, request_id: requestId, operation_id: op.id, to_name: name, to_iban: payee.iban, amount, reference, name_match: payee.match,
        status: inside ? 'completed' : 'sending', attempts: 0, next_try_at: app.now(), created_at: app.now(),
      }
      await t.insert('operations', { ...op, ref: row.id })
      await t.insert('transfers', row)
      if (inside) {
        await post(t, app, 'transfer inside', row.id, `${c.name} → ${inside.name}`, [line(acc.available(c.id), 'EUR', -amount), line(acc.available(inside.id), 'EUR', amount)])
        await t.insert('operations', operation(app, inside.id, { type: 'deposit', status: 'completed', title: c.name, currency: 'EUR', amount, eur: amount, note: reference, ref: row.id }))
      } else await post(t, app, 'transfer', row.id, `to ${name}`, [line(acc.available(c.id), 'EUR', -amount), line(acc.outgoing, 'EUR', amount)])
      return row
    })
  } catch (e) {
    const other = e instanceof Duplicate && await same()
    if (other) return other
    throw e
  }
}

const PAUSES = [5, 15, 60, 300, 900]
/**
 * Sends waiting transfers. The attempt is written down before the request leaves. If there was an attempt already,
 * the bank is asked first: silence after a request does not mean that the money has not gone.
 */
export async function dispatchTransfers(app: App): Promise<void> {
  const due = (await app.store.find('transfers', { status: 'sending' }, { oldest: true })).filter(x => x.next_try_at <= app.now())
  for (const { id } of due) {
    const mine = await app.store.tx(async t => {
      const x = await t.lock('transfers', id)
      if (!x || x.status !== 'sending' || x.next_try_at > app.now()) return null
      await t.update('transfers', id, { attempts: x.attempts + 1, next_try_at: new Date(+app.now() + PAUSES[Math.min(x.attempts, PAUSES.length - 1)] * 1000) })
      return x
    })
    if (!mine) continue
    try {
      let result = mine.attempts ? await app.bank.find(id) : 'unknown'
      if (result === 'unknown') result = await app.bank.send({ id, name: mine.to_name, iban: mine.to_iban, amount: mine.amount, reference: mine.reference })
      await finishTransfer(app, id, result === 'accepted' ? 'completed' : 'failed', result === 'accepted' ? '' : 'The bank refused this transfer')
    } catch { /* No answer. The next run asks what happened. */ }
  }
}

async function finishTransfer(app: App, id: string, to: 'completed' | 'failed' | 'returned', note: string): Promise<void> {
  await app.store.tx(async t => {
    const seen = await t.get('transfers', id)
    if (!seen) throw notFound('Transfer')
    await t.lock('customers', seen.customer_id)
    const x = (await t.lock('transfers', id))!
    if (x.status !== (to === 'returned' ? 'completed' : 'sending')) return
    const back = line(acc.available(x.customer_id), 'EUR', x.amount)
    await post(t, app, `transfer ${to}`, id, x.to_name, to === 'completed' ? [line(acc.outgoing, 'EUR', -x.amount), line(acc.safeguarding, 'EUR', x.amount)]
      : to === 'failed' ? [line(acc.outgoing, 'EUR', -x.amount), back] : [line(acc.safeguarding, 'EUR', -x.amount), back])
    await t.update('transfers', id, { status: to })
    await t.update('operations', x.operation_id, { status: to === 'completed' ? 'completed' : 'returned', updated_at: app.now(), ...(note ? { note } : {}) })
  })
}

// ---- messages from the partner bank ----

export async function bankMessage(app: App, b: any): Promise<void> {
  if (b?.type === 'transfer_returned') {
    if (typeof b.id !== 'string' || !/^[0-9a-f-]{36}$/.test(b.id)) throw notFound('Transfer')
    return finishTransfer(app, b.id, 'returned', String(b.reason || 'Returned by the bank of the payee').slice(0, 200))
  }
  if (b?.type !== 'deposit' || !isCurrency(b.currency) || typeof b.id !== 'string' || !b.id) throw invalid('Unknown message')
  const amount = readAmount(b.amount, b.currency), currency = b.currency
  const [c] = await app.store.find('customers', currency === 'EUR' ? { iban: String(b.to) } : { usdc_address: String(b.to).toLowerCase() })
  // Answered with an error on purpose: the bank must see that nobody has taken this money.
  if (!c || c.status === 'refused') throw notFound('Account')
  const sender = String(b.sender ?? '').slice(0, 140) || 'Unknown sender'
  const eur = currency === 'EUR' ? amount : centsFor(amount, (await customerRates(app)).sell)
  try {
    await app.store.tx(async t => {
      await t.lock('customers', c.id)
      const id = newId()
      await t.insert('deposits', { id, external_id: b.id, customer_id: c.id, currency, amount, sender, created_at: app.now() })
      await post(t, app, 'deposit', id, sender, [line(currency === 'EUR' ? acc.safeguarding : acc.custody, currency, -amount), line(acc.available(c.id), currency, amount)])
      await t.insert('operations', operation(app, c.id, { type: 'deposit', status: 'completed', title: sender, currency, amount, eur, note: String(b.reference ?? '').slice(0, 140), ref: id }))
    })
  } catch (e) { if (!(e instanceof Duplicate)) throw e }
}

// ---- what the customer sees ----

export async function overview(app: App, c: Customer) {
  const [rates, operations, cards, disputes] = await Promise.all([
    customerRates(app), app.store.find('operations', { customer_id: c.id }, { limit: 100 }), app.store.find('cards', { customer_id: c.id }), app.store.find('disputes', { customer_id: c.id }),
  ])
  const balance = async (currency: Currency) => ({ available: await app.store.balance(acc.available(c.id), currency), held: await app.store.balance(acc.held(c.id), currency) })
  const { token: _, ...card } = cards.find(x => x.status !== 'lost') ?? { token: '' }
  return {
    name: c.name, status: c.status, iban: c.iban, usdc_address: c.usdc_address, eur: await balance('EUR'), usdc: await balance('USDC'),
    rates: { buy: rates.buy.toString(), sell: rates.sell.toString() }, card: 'id' in card ? card : null, operations, disputes,
  }
}
