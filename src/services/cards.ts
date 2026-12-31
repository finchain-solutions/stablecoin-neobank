import { audit, type App } from '../app.ts'
import { newId } from '../core/crypto.ts'
import { conflict, invalid, notFound } from '../core/errors.ts'
import { parseAmount } from '../core/money.ts'
import type { Card } from '../store/types.ts'
import { active, checkPin } from './customers.ts'

const MAX_PAYMENT = 5_000_00n, MAX_DAILY = 10_000_00n

export async function issueCard(app: App, customerId: string): Promise<Card> {
  const c = active(await app.store.get('customers', customerId))
  const id = newId()
  const issued = await app.processor.issue(id, c.name)
  const card: Card = {
    id, customer_id: c.id, ...issued, status: 'active', funding: 'auto', payment_limit: 1_000_00n, daily_limit: 2_000_00n,
    online: true, atm: true, abroad: true, gambling: false, created_at: app.now(),
  }
  await app.store.tx(async t => {
    active(await t.lock('customers', c.id))
    if ((await t.find('cards', { customer_id: c.id }, { without: { status: 'lost' } })).length) throw conflict('has_card', 'You already have a card')
    await t.insert('cards', card)
    await audit(t, app, c.name, 'card issued', c.id, `•••• ${card.last4}`)
  })
  return card
}

/**
 * Making the card stricter works at once, because a person who has lost it has no time to look for a PIN.
 * Anything that lets more money out needs the PIN.
 */
export async function changeCard(app: App, customerId: string, cardId: string, b: any): Promise<void> {
  const change: Partial<Card> = {}
  for (const k of ['online', 'atm', 'abroad', 'gambling'] as const) if (typeof b[k] === 'boolean') change[k] = b[k]
  if (['EUR', 'USDC', 'auto'].includes(b.funding)) change.funding = b.funding
  if (['active', 'frozen', 'lost'].includes(b.status)) change.status = b.status
  for (const [k, top] of [['payment_limit', MAX_PAYMENT], ['daily_limit', MAX_DAILY]] as const) if (b[k] !== undefined) {
    let v: bigint
    try { v = parseAmount(b[k], 'EUR') } catch (e) { throw invalid((e as Error).message) }
    if (v > top) throw invalid(`The highest possible limit is ${top / 100n} EUR`)
    change[k] = v
  }
  if (!Object.keys(change).length) throw invalid('Nothing to change')
  const looser = (now: Card) => (Object.keys(change) as (keyof Card)[]).some(k =>
    typeof change[k] === 'boolean' ? change[k] && !now[k] : typeof change[k] === 'bigint' ? change[k] > (now[k] as bigint) : k === 'status' && change.status === 'active' && now.status !== 'active')
  const own = async (card: Card | undefined) => { if (!card || card.customer_id !== customerId) throw notFound('Card'); return card }

  const before = await own(await app.store.get('cards', cardId))
  const checked = looser(before)
  if (checked) await checkPin(app, customerId, b.pin)
  await app.store.tx(async t => {
    const c = active(await t.lock('customers', customerId))
    const card = await own(await t.get('cards', cardId))
    if (card.status === 'lost') throw conflict('lost', 'This card is closed for good. Order a new one.')
    if (!checked && looser(card)) throw conflict('changed', 'The card has just changed. Try again.')
    await t.update('cards', cardId, change)
    await audit(t, app, c.name, 'card changed', c.id, Object.entries(change).map(([k, v]) => `${k}: ${typeof v === 'bigint' ? Number(v) / 100 : v}`).join(', '))
  })
}
