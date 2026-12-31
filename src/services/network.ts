import { acc, customerRates, line, post, show, type App } from '../app.ts'
import { newId } from '../core/crypto.ts'
import { invalid } from '../core/errors.ts'
import { formatAmount, max, min, share, usdcToPay, type Currency, type Rate } from '../core/money.ts'
import type { SettlementItem } from '../partners/types.ts'
import { Duplicate, type Authorization, type Card, type Channel, type Check, type Customer, type Operation, type Tx } from '../store/types.ts'

/**
 * Messages of a card network, already in the billing currency (EUR cents).
 * They can be late, repeated or out of order, so each one carries either its own id or a new total, never "add this much".
 */
export type NetworkMessage =
  | ({ type: 'authorization' } & Purchase)
  /** The network answered for us while we were down, and now tells what it decided. This cannot be refused any more. */
  | ({ type: 'advice'; approved: boolean } & Purchase)
  /** A hotel adds a night. `amount` is the new total. */
  | { type: 'increment'; id: string; amount: bigint }
  /** The merchant takes less, or nothing. `amount` is the new total. */
  | { type: 'reversal'; id: string; amount: bigint }
  | ({ type: 'clearing'; final: boolean } & SettlementItem)
export interface Purchase {
  id: string; card: string; amount: bigint; merchant: string; mcc: string; country: string; channel: Channel; merchant_amount: string
}
export interface Answer { approved: boolean; code: string; reason: string }

const DAY = 86_400_000
const GAMBLING = '7995', HOTELS = '7011'
/** Our answer in the words of the network (ISO 8583, field 39). */
const answer = (a: Authorization): Answer => ({ approved: a.code === '00', code: a.code, reason: a.reason })

export async function receive(app: App, m: NetworkMessage): Promise<Answer> {
  const started = performance.now()
  const rates = await customerRates(app)
  const again = async (id: string) => (await app.store.find('authorizations', { network_id: id }))[0]
  switch (m.type) {
    case 'authorization': case 'advice': {
      const known = await again(m.id)
      if (known) return answer(known)
      try {
        return answer(await app.store.tx(t => decide(t, app, m, rates.sell, started)))
      } catch (e) {
        // The same message arrived twice at the same moment. The other copy has decided; repeat its answer.
        const other = e instanceof Duplicate && await again(m.id)
        if (other) return answer(other)
        throw e
      }
    }
    case 'increment': return app.store.tx(t => increment(t, app, m, rates.sell))
    case 'reversal': await reversal(app, m); break
    case 'clearing': await clearing(app, m, rates.sell); break
    default: throw invalid('Unknown message type')
  }
  return { approved: true, code: '00', reason: 'Received' }
}

/** Every rule is evaluated even after the first refusal, so that support can tell the customer everything at once. */
async function rules(t: Tx, app: App, card: Card, c: Customer, p: Purchase, amount: bigint, extra: bigint): Promise<(Check & { code: string })[]> {
  const day = await t.find('authorizations', { card_id: card.id }, { since: new Date(+app.now() - DAY), without: { status: 'declined' } })
  const spent = day.reduce((s, a) => s + (a.status === 'open' || a.status === 'closed' ? a.amount : 0n), 0n)
  const eur = (v: bigint) => show(v, 'EUR'), onOff = (on: boolean) => (on ? 'allowed' : 'switched off')
  return [
    { rule: 'Card is active', ok: card.status === 'active', detail: card.status, code: card.status === 'lost' ? '41' : '62' },
    { rule: 'Card has not expired', ok: card.expires >= app.now().toISOString().slice(0, 7), detail: card.expires, code: '54' },
    { rule: 'Customer is active', ok: c.status === 'active', detail: c.status, code: '62' },
    ...(p.channel === 'online' ? [{ rule: 'Online payments', ok: card.online, detail: onOff(card.online), code: '57' }] : []),
    ...(p.channel === 'atm' ? [{ rule: 'Cash machines', ok: card.atm, detail: onOff(card.atm), code: '57' }] : []),
    ...(p.country !== c.country ? [{ rule: 'Payments abroad', ok: card.abroad, detail: `${onOff(card.abroad)}, ${p.country}`, code: '57' }] : []),
    ...(p.mcc === GAMBLING ? [{ rule: 'Gambling', ok: card.gambling, detail: onOff(card.gambling), code: '57' }] : []),
    { rule: 'Limit per payment', ok: amount <= card.payment_limit, detail: `${eur(amount)} of ${eur(card.payment_limit)}`, code: '61' },
    { rule: 'Limit per 24 hours', ok: spent + extra <= card.daily_limit, detail: `${eur(spent + extra)} of ${eur(card.daily_limit)}`, code: '61' },
  ]
}

/** One purchase takes one kind of money. Mixing two would make refunds and statements impossible to explain. */
async function pickSource(t: Tx, card: Card, customer: string, amount: bigint, rate: Rate): Promise<{ source: Currency; hold: bigint; enough: boolean; detail: string }> {
  const usdc = usdcToPay(amount, rate)
  const eurHas = await t.balance(acc.available(customer), 'EUR'), usdcHas = await t.balance(acc.available(customer), 'USDC')
  const eur = { source: 'EUR' as const, hold: amount, enough: eurHas >= amount, detail: `${show(amount, 'EUR')} of ${show(max(eurHas, 0n), 'EUR')}` }
  const coin = { source: 'USDC' as const, hold: usdc, enough: usdcHas >= usdc, detail: `${show(usdc, 'USDC')} of ${show(max(usdcHas, 0n), 'USDC')}` }
  if (card.funding === 'EUR') return eur
  if (card.funding === 'USDC') return coin
  return eur.enough || !coin.enough ? eur : coin
}

async function decide(t: Tx, app: App, m: Extract<NetworkMessage, { type: 'authorization' | 'advice' }>, rate: Rate, started: number): Promise<Authorization> {
  if (m.amount <= 0n) throw invalid('The amount must be above zero')
  const found = (await t.find('cards', { token: m.card }))[0]
  const c = found && await t.lock('customers', found.customer_id)
  // Read again: while we waited for the lock, the customer may have frozen the card.
  const card = found && (await t.get('cards', found.id))!
  const row: Authorization = {
    id: newId(), network_id: m.id, card_id: card?.id ?? null, customer_id: c?.id ?? null, operation_id: null, merchant: m.merchant, mcc: m.mcc, country: m.country,
    channel: m.channel, merchant_amount: m.merchant_amount, status: 'declined', code: '14', reason: 'Unknown card', checks: [], stand_in: m.type === 'advice',
    amount: m.amount, held_eur: 0n, cleared: 0n, source: 'EUR', rate: null, held: 0n, decision_ms: 0, created_at: app.now(),
    expires_at: new Date(+app.now() + (m.mcc === HOTELS ? 30 : 7) * DAY),
  }
  if (card && c) {
    const money = await pickSource(t, card, c.id, m.amount, rate)
    const checks = [...await rules(t, app, card, c, m, m.amount, m.amount), { rule: 'Enough money', ok: money.enough, detail: money.detail, code: '51' }]
    const refused = checks.find(k => !k.ok)
    row.checks = checks.map(({ code: _, ...k }) => k)
    row.source = money.source
    row.rate = money.source === 'USDC' ? rate : null
    const approved = m.type === 'advice' ? m.approved : !refused
    row.code = approved ? '00' : refused?.code ?? '05'
    row.reason = m.type === 'advice' ? (approved ? 'Approved by the network while we were not answering' : 'Refused by the network while we were not answering') : refused ? declineText(refused.rule) : 'Approved'
    const op: Operation = {
      id: newId(), customer_id: c.id, type: 'card', status: approved ? 'pending' : 'declined', title: m.merchant, currency: money.source, amount: -money.hold, eur: -m.amount,
      note: approved ? (m.channel === 'atm' ? 'Cash' : '') : row.reason, ref: row.id, created_at: app.now(), updated_at: app.now(),
    }
    await t.insert('operations', op)
    row.operation_id = op.id
    if (approved) {
      row.status = 'open'
      row.held = money.hold
      row.held_eur = m.amount
      // After an advice "available" may go below zero: the shop has its approval, and the money is owed either way.
      await post(t, app, 'card hold', row.id, m.merchant, [line(acc.available(c.id), money.source, -money.hold), line(acc.held(c.id), money.source, money.hold)])
    }
  }
  row.decision_ms = Math.round(performance.now() - started)
  await t.insert('authorizations', row)
  return row
}
const declineText = (rule: string) => ({
  'Card is active': 'The card is frozen or closed', 'Online payments': 'Online payments are switched off', 'Cash machines': 'Cash machines are switched off', 'Payments abroad': 'Payments abroad are switched off',
  Gambling: 'Gambling is blocked', 'Limit per payment': 'Above your limit per payment', 'Limit per 24 hours': 'Above your limit per 24 hours', 'Enough money': 'Not enough money', 'Customer is active': 'The account is not active',
})[rule] ?? rule

/** Locks the customer first and reads the authorization after that: everything about one customer happens in one order. */
async function open(t: Tx, networkId: string | null): Promise<Authorization | undefined> {
  if (!networkId) return
  const a = (await t.find('authorizations', { network_id: networkId }))[0]
  if (!a?.customer_id) return a
  await t.lock('customers', a.customer_id)
  return t.get('authorizations', a.id)
}

async function increment(t: Tx, app: App, m: { id: string; amount: bigint }, rate: Rate): Promise<Answer> {
  const a = await open(t, m.id)
  if (!a || a.status !== 'open') return { approved: false, code: '12', reason: 'No open authorization' }
  const extra = m.amount - a.amount
  if (extra <= 0n) return answer(a)
  const card = (await t.get('cards', a.card_id!))!, c = (await t.get('customers', a.customer_id!))!
  const hold = a.source === 'EUR' ? extra : usdcToPay(extra, rate)
  const has = await t.balance(acc.available(c.id), a.source)
  const refused = [...await rules(t, app, card, c, { ...a, id: m.id, card: card.token }, m.amount, extra), { rule: 'Enough money', ok: has >= hold, code: '51' }].find(k => !k.ok)
  if (refused) return { approved: false, code: refused.code, reason: declineText(refused.rule) }
  await post(t, app, 'card hold', a.id, `${a.merchant}, more`, [line(acc.available(c.id), a.source, -hold), line(acc.held(c.id), a.source, hold)])
  await t.update('authorizations', a.id, { amount: m.amount, held_eur: a.held_eur + extra, held: a.held + hold })
  await touch(t, app, a, { held: a.held + hold, amount: m.amount })
  return { approved: true, code: '00', reason: 'Approved' }
}

async function reversal(app: App, m: { id: string; amount: bigint }): Promise<void> {
  if (m.amount < 0n) throw invalid('The amount cannot be negative')
  const early = () => app.store.tx(async t => {
    const a = await open(t, m.id)
    if (a) return void await releaseTo(t, app, a, m.amount, 'reversed')
    // The cancellation overtook the purchase. Remember it, so that the purchase is refused when it arrives.
    await t.insert('authorizations', {
      id: newId(), network_id: m.id, card_id: null, customer_id: null, operation_id: null, merchant: '', mcc: '', country: '', channel: 'online', merchant_amount: '', status: 'reversed', code: '05',
      reason: 'Cancelled before it arrived', checks: [], stand_in: false, amount: 0n, held_eur: 0n, cleared: 0n, source: 'EUR', rate: null, held: 0n, decision_ms: 0, created_at: app.now(), expires_at: app.now(),
    })
  })
  // Purchase and cancellation at the same moment: the second look finds the purchase.
  await early().catch(e => { if (e instanceof Duplicate) return early(); throw e })
}

/** Lowers the hold so that the whole authorization is worth `total`, and gives the rest back. */
async function releaseTo(t: Tx, app: App, a: Authorization, total: bigint, end: 'reversed' | 'expired'): Promise<void> {
  if (a.status !== 'open') return
  const keep = max(0n, min(total - a.cleared, a.held_eur))
  if (keep >= a.held_eur) return
  const held = keep ? share(a.held, keep, a.held_eur) : 0n
  const back = a.held - held
  await post(t, app, 'card release', a.id, a.merchant, [line(acc.held(a.customer_id!), a.source, -back), line(acc.available(a.customer_id!), a.source, back)])
  const status = keep ? 'open' : a.cleared ? 'closed' : end
  const amount = a.cleared + keep
  await t.update('authorizations', a.id, { held, held_eur: keep, amount: amount || a.amount, status })
  await touch(t, app, a, { held, amount, status })
}

/** Keeps the line in the customer's history equal to what was really taken plus what is still on hold. */
async function touch(t: Tx, app: App, a: Authorization, now: { held: bigint; amount: bigint; status?: Authorization['status'] }): Promise<void> {
  const taken = (await t.find('clearings', { authorization_id: a.id, kind: 'purchase' })).reduce((s, x) => s + x.source_amount, 0n)
  const status = !now.status || now.status === 'open' ? 'pending' : now.status === 'closed' ? 'completed' : 'cancelled'
  await t.update('operations', a.operation_id!, {
    status, updated_at: app.now(), ...(status === 'cancelled' ? { note: now.status === 'expired' ? 'The shop never took the money' : 'Cancelled by the shop' } : { amount: -(taken + now.held), eur: -now.amount }),
  })
}

async function clearing(app: App, m: Extract<NetworkMessage, { type: 'clearing' }>, rate: Rate): Promise<void> {
  if (m.amount <= 0n) throw invalid('The amount must be above zero')
  try {
    await app.store.tx(t => (m.kind === 'refund' ? refund(t, app, m) : take(t, app, m, rate)))
  } catch (e) {
    // This message was already booked. Every other uniqueness error is a real problem.
    if (!(e instanceof Duplicate) || !(await app.store.find('clearings', { network_id: m.id })).length) throw e
  }
}

async function owner(t: Tx, m: SettlementItem): Promise<string> {
  const card = (await t.find('cards', { token: m.card }))[0]
  if (!card) throw invalid(`Clearing ${m.id} is for an unknown card`)
  await t.lock('customers', card.customer_id)
  return card.customer_id
}

/** The shop takes the money. It may take less than was on hold, more (a tip), several times, late, or without asking first. */
async function take(t: Tx, app: App, m: SettlementItem & { final: boolean }, rate: Rate): Promise<void> {
  const a = await open(t, m.authorization)
  const customer = a?.customer_id ?? await owner(t, m)
  const held = a?.status === 'open' ? a.held : 0n, heldEur = a?.status === 'open' ? a.held_eur : 0n
  const source = a?.source ?? 'EUR'
  const covered = min(m.amount, heldEur), fromHold = covered ? share(held, covered, heldEur) : 0n
  const over = m.amount - covered, left = m.final || over ? 0n : held - fromHold
  const back = held - fromHold - left

  // Above the hold: from the same balance if it is enough, otherwise a debt in euros.
  let extra = 0n, debt = 0n
  if (source === 'EUR') extra = over
  else if (over) {
    const need = usdcToPay(over, rate)
    if (await t.balance(acc.available(customer), 'USDC') + back >= need) extra = need
    else debt = over
  }
  const taken = fromHold + extra, inUsdc = m.amount - debt
  const available = acc.available(customer), hold = acc.held(customer)
  await post(t, app, 'card clearing', a?.id ?? m.id, m.merchant, [
    line(hold, source, -(fromHold + back)), line(available, source, back - extra), line(available, 'EUR', -debt),
    ...(source === 'EUR' ? [] : [line(acc.fx, 'USDC', taken), line(acc.fx, 'EUR', -inUsdc)]),
    line(acc.settlement, 'EUR', m.amount),
  ])

  let operation = a?.operation_id ?? null
  const op = (amount: bigint, eur: bigint, note: string): Operation => ({
    id: newId(), customer_id: customer, type: 'card', status: 'completed', title: m.merchant, currency: 'EUR', amount, eur, note, ref: a?.id ?? m.id, created_at: app.now(), updated_at: app.now(),
  })
  const late = a && a.status !== 'open' && a.status !== 'closed'
  if (!a || late) {
    // The old line in the history says "cancelled" and stays that way. A USDC purchase that lost its hold is still paid in USDC when possible.
    const o = op(source === 'EUR' ? -m.amount : -(extra || debt), -m.amount, a ? 'Taken after the hold had ended' : 'Taken without asking first')
    if (extra && source === 'USDC') o.currency = 'USDC'
    await t.insert('operations', o)
    operation = o.id
  } else if (debt) await t.insert('operations', op(-debt, -debt, 'The shop took more than was on hold'))
  await t.insert('clearings', {
    id: newId(), network_id: m.id, authorization_id: late ? null : a?.id ?? null, operation_id: operation, customer_id: customer, kind: 'purchase', amount: m.amount,
    source, source_amount: taken, merchant: m.merchant, settled: false, created_at: app.now(),
  })
  if (a && !late) {
    const status = left ? 'open' : 'closed', cleared = a.cleared + m.amount
    const amount = left ? max(a.amount, cleared) : cleared
    await t.update('authorizations', a.id, { status, cleared, amount, held: left, held_eur: left ? heldEur - covered : 0n })
    await touch(t, app, a, { held: left, amount: amount - debt, status })
  }
}

/** Refunds arrive in euros even when the purchase took USDC: the rate has moved since, and the customer can convert when they like. */
async function refund(t: Tx, app: App, m: SettlementItem): Promise<void> {
  const customer = await owner(t, m), id = newId()
  await post(t, app, 'card refund', id, m.merchant, [line(acc.settlement, 'EUR', -m.amount), line(acc.available(customer), 'EUR', m.amount)])
  await t.insert('operations', {
    id, customer_id: customer, type: 'refund', status: 'completed', title: m.merchant, currency: 'EUR', amount: m.amount, eur: m.amount, note: 'Refund', ref: id, created_at: app.now(), updated_at: app.now(),
  })
  await t.insert('clearings', {
    id: newId(), network_id: m.id, authorization_id: null, operation_id: id, customer_id: customer, kind: 'refund', amount: m.amount, source: 'EUR', source_amount: m.amount, merchant: m.merchant, settled: false, created_at: app.now(),
  })
}

/** Gives back holds that no shop has claimed. */
export async function expireHolds(app: App): Promise<number> {
  const old = (await app.store.find('authorizations', { status: 'open' }, { oldest: true })).filter(a => a.expires_at <= app.now())
  for (const { network_id } of old) await app.store.tx(async t => { const a = await open(t, network_id); if (a) await releaseTo(t, app, a, 0n, 'expired') })
  return old.length
}

/** Reads a message from outside. Amounts travel as decimal strings. */
export function readMessage(b: any, parse: (v: unknown) => bigint): NetworkMessage {
  const text = (k: string) => { if (typeof b?.[k] !== 'string' || !b[k] || b[k].length > 200) throw invalid(`Message without "${k}"`); return b[k] as string }
  const amount = parse(b?.amount), id = text('id')
  switch (b.type) {
    case 'authorization': case 'advice': {
      const channel = text('channel') as Channel
      if (!['chip', 'online', 'atm'].includes(channel)) throw invalid('Unknown channel')
      return { type: b.type, approved: b.approved === true, id, amount, channel, card: text('card'), merchant: text('merchant'), mcc: text('mcc'), country: text('country'), merchant_amount: b.merchant_amount ? text('merchant_amount') : `${formatAmount(amount, 'EUR')} EUR` }
    }
    case 'increment': case 'reversal': return { type: b.type, id, amount }
    case 'clearing': return {
      type: 'clearing', id, amount, final: b.final !== false, kind: b.kind === 'refund' ? 'refund' : 'purchase', authorization: b.authorization ? text('authorization') : null,
      card: text('card'), merchant: text('merchant'), mcc: text('mcc'), country: text('country'),
    }
  }
  throw invalid('Unknown message type')
}
