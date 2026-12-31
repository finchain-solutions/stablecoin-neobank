import { describe, expect, it } from 'vitest'
import { COFFEE, PIN, world } from './world.ts'

const PERSON = { name: 'Marta Petrauskaite', email: 'Marta@Mail.test', password: 'long enough password', pin: PIN, birth_date: '1991-04-12', country: 'LT' }
const setup = async () => {
  const w = await world()
  const staff = async (role: string) => (await w.post('/login', { staff: true, email: `${role}@bank.test`, password: 'staff password' })).body.token as string
  const get = async (path: string, token: string) => { const r = await w.api.request(path, { headers: { Authorization: `Bearer ${token}` } }); return { status: r.status, text: await r.clone().text(), body: await r.json().catch(() => null) as any } }
  return { ...w, staff, get }
}

describe('opening an account', () => {
  it.each([
    [{ birth_date: '2010-01-01' }, 403, 'too_young'], [{ country: 'US' }, 403, 'country'], [{ pin: '111111' }, 400, 'invalid'], [{ pin: '123456' }, 400, 'invalid'],
    [{ password: 'short' }, 400, 'invalid'], [{ name: 'Marta' }, 400, 'invalid'], [{ email: 'x' }, 400, 'invalid'], [{ birth_date: '1991-13-45' }, 400, 'invalid'],
  ])('refuses %o', async (change, status, error) => {
    const w = await setup()
    expect(await w.post('/signup', { ...PERSON, ...change })).toMatchObject({ status, body: { error } })
  })
  it('opens at once, once per email, and never shows a secret', async () => {
    const w = await setup(), r = await w.post('/signup', PERSON)
    expect(r).toMatchObject({ status: 201, body: { status: 'active' } })
    expect((await w.post('/signup', { ...PERSON, email: 'marta@mail.test' })).status).toBe(409)
    const text = (await w.get('/me/overview', r.body.token)).text + (await w.get('/staff/customers', await w.staff('support'))).text
    expect(text).toContain('Marta')
    expect(text).not.toMatch(/hash|pin_|card_[0-9a-f]/)
  })
  it('waits for a person when the document is not readable', async () => {
    const w = await setup(), { body } = await w.post('/signup', { ...PERSON, name: 'Marta Blurred' })
    expect(body.status).toBe('review')
    expect((await w.post('/me/card', {}, body.token)).body.error).toBe('not_active')
    const [c] = (await w.get('/staff/customers', await w.staff('support'))).body
    expect((await w.post(`/staff/customers/${c.id}/status`, { status: 'active', note: 'New photo is fine' }, await w.staff('support'))).status).toBe(403)
    expect((await w.post(`/staff/customers/${c.id}/status`, { status: 'active', note: '' }, await w.staff('compliance'))).status).toBe(400)
    expect((await w.post(`/staff/customers/${c.id}/status`, { status: 'active', note: 'New photo is fine' }, await w.staff('compliance'))).status).toBe(200)
    expect((await w.post('/me/card', {}, body.token)).status).toBe(200)
    expect((await w.post('/me/card', {}, body.token)).body.error).toBe('has_card')
  })
})

describe('access', () => {
  it('keeps customers, staff and strangers apart', async () => {
    const w = await setup(), a = (await w.post('/signup', PERSON)).body.token, support = await w.staff('support')
    for (const path of ['/me/overview', '/staff/customers', '/staff/books']) expect((await w.api.request(path)).status).toBe(401)
    expect((await w.get('/staff/customers', a)).status).toBe(404)
    expect((await w.get('/me/overview', support)).status).toBe(404)
    expect((await w.get('/staff/books', support)).status).toBe(403)
    expect((await w.post('/staff/close', {}, support)).status).toBe(403)
    expect((await w.post('/login', { email: PERSON.email, password: 'wrong' })).status).toBe(401)
    expect((await w.post('/login', { email: 'support@bank.test', password: 'staff password' })).status).toBe(401)
    await w.post('/logout', {}, a)
    expect((await w.get('/me/overview', a)).status).toBe(401)
    w.pass(9 * 3600_000)
    expect((await w.get('/staff/customers', support)).status).toBe(401)
  })
  it('does not show a payment of another customer', async () => {
    const w = await setup(), { id, token } = await w.withCard({ eur: '10.00' }, 'Anna First')
    await w.network.pay(token, COFFEE, 500n)
    const [op] = await w.store.find('operations', { customer_id: id, type: 'card' })
    const other = (await w.post('/signup', PERSON)).body.token
    expect((await w.get(`/me/journal/${op.id}`, other)).status).toBe(404)
    expect((await w.post('/me/disputes', { operation: op.id, reason: 'The goods never came' }, other)).status).toBe(404)
  })
  it('accepts partner messages only with the right signature', async () => {
    const w = await setup(), c = await w.customer(), m = { type: 'deposit', id: 'D-1', currency: 'EUR', to: c.iban, amount: '5.00', sender: 'x' }
    expect((await w.signed('/bank', m, 'network-key')).status).toBe(401)
    expect((await w.signed('/bank', m, 'bank-key', new Date(+w.app.now() - 600_000))).status).toBe(401)
    expect((await w.api.request('/bank', { method: 'POST', body: JSON.stringify(m) })).status).toBe(401)
    expect((await w.signed('/bank', m, 'bank-key')).status).toBe(200)
    expect((await w.signed('/network', { type: 'authorization', id: 'x', amount: '-5.00' }, 'network-key')).status).toBe(400)
    expect((await w.money(c.id)).eur).toBe(500n)
  })
  it('writes a statement that a spreadsheet does not execute', async () => {
    const w = await setup(), { body: { token } } = await w.post('/signup', PERSON), [c] = await w.store.find('customers', {})
    await w.signed('/bank', { type: 'deposit', id: 'D-1', currency: 'EUR', to: c.iban, amount: '5.00', sender: '=HYPERLINK("evil")' }, 'bank-key')
    const { text } = await w.get('/me/statement', token)
    expect(text).toContain(`"'=HYPERLINK(""evil"")",5.00,EUR`)
  })
})
