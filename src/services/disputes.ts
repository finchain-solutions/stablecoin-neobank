import { acc, audit, line, need, post, type App } from '../app.ts'
import { newId } from '../core/crypto.ts'
import { conflict, invalid, notFound } from '../core/errors.ts'
import type { Dispute, Staff } from '../store/types.ts'

export const REASONS = ['I did not make this payment', 'The goods never came', 'The amount is wrong', 'I was charged twice']
const DAYS = 120

export async function openDispute(app: App, customerId: string, b: { operation?: unknown; reason?: unknown; text?: unknown }): Promise<void> {
  if (!REASONS.includes(b.reason as string)) throw invalid('Choose what happened')
  const op = typeof b.operation === 'string' && /^[0-9a-f-]{36}$/.test(b.operation) ? await app.store.get('operations', b.operation) : undefined
  if (!op || op.customer_id !== customerId) throw notFound('Payment')
  if (op.type !== 'card' || op.status !== 'completed') throw conflict('not_final', 'Only a completed card payment can be disputed')
  if (+app.now() - +op.created_at > DAYS * 86_400_000) throw conflict('too_old', `A payment can be disputed for ${DAYS} days`)
  await app.store.tx(async t => {
    await t.lock('customers', customerId)
    if ((await t.find('disputes', { operation_id: op.id })).length) throw conflict('exists', 'You have already reported this payment')
    await t.insert('disputes', {
      id: newId(), customer_id: customerId, operation_id: op.id, amount: -op.eur, reason: b.reason as string, text: String(b.text ?? '').trim().slice(0, 1000), status: 'new', note: '', created_at: app.now(), updated_at: app.now(),
    })
  })
}

/**
 * new → sent: the customer gets the money at once, and the claim goes to the network.
 * sent → won: the network pays the claim. sent → lost: the money is taken back.
 */
export async function moveDispute(app: App, staff: Staff, id: string, status: Dispute['status'], note: unknown): Promise<void> {
  need(staff, 'compliance')
  if (typeof note !== 'string' || !note.trim()) throw invalid('Write the reason. The customer will see it.')
  await app.store.tx(async t => {
    const seen = await t.get('disputes', id)
    if (!seen) throw notFound('Dispute')
    const c = (await t.lock('customers', seen.customer_id))!
    const d = (await t.get('disputes', id))!
    const allowed = { new: ['sent', 'lost'], sent: ['won', 'lost'], won: [], lost: [] }[d.status] as string[]
    if (!allowed.includes(status)) throw conflict('status', `A dispute in "${d.status}" cannot become "${status}"`)
    const ref = `dispute:${d.id}`, money = line(acc.available(c.id), 'EUR', d.amount)
    if (status === 'sent') {
      await post(t, app, 'dispute credit', ref, d.reason, [line(acc.receivable, 'EUR', -d.amount), money])
      const paid = (await t.get('operations', d.operation_id))!
      await t.insert('operations', { id: newId(), customer_id: c.id, type: 'dispute', status: 'completed', title: paid.title, currency: 'EUR', amount: d.amount, eur: d.amount, note: 'Money back while we check', ref, created_at: app.now(), updated_at: app.now() })
    } else if (d.status === 'sent') {
      await post(t, app, `dispute ${status}`, ref, d.reason, [line(acc.receivable, 'EUR', d.amount), status === 'won' ? line(acc.settlement, 'EUR', -d.amount) : { ...money, amount: -d.amount }])
      const [credit] = await t.find('operations', { customer_id: c.id, ref })
      await t.update('operations', credit.id, { status: status === 'won' ? 'completed' : 'cancelled', note: status === 'won' ? 'Decided for you' : note.trim(), updated_at: app.now() })
    }
    await t.update('disputes', id, { status, note: note.trim(), updated_at: app.now() })
    await audit(t, app, staff.name, `dispute: ${d.status} → ${status}`, c.id, note.trim())
  })
}
