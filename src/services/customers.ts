import { audit, need, type App } from '../app.ts'
import { hashSecret, newId, NO_PASSWORD, randomToken, sha256, verifySecret } from '../core/crypto.ts'
import { AppError, conflict, invalid, notFound } from '../core/errors.ts'
import { makeIban } from '../core/iban.ts'
import { Duplicate, type Customer, type Session, type Staff } from '../store/types.ts'

/** Countries where the programme is offered. A real list comes from the partner bank. */
export const COUNTRIES = ['AT', 'BE', 'DE', 'EE', 'ES', 'FI', 'FR', 'IE', 'IT', 'LT', 'LU', 'LV', 'NL', 'PT']
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const digits = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b % 10).join('')
const address = () => '0x' + [...crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, '0')).join('')

export async function signUp(app: App, b: { email?: unknown; password?: unknown; pin?: unknown; name?: unknown; birth_date?: unknown; country?: unknown }): Promise<Customer> {
  const text = (v: unknown, what: string) => { if (typeof v !== 'string' || !v.trim() || v.length > 200) throw invalid(`Fill in: ${what}`); return v.trim() }
  const email = text(b.email, 'email').toLowerCase(), name = text(b.name, 'full name'), birth = text(b.birth_date, 'date of birth'), country = text(b.country, 'country')
  if (!EMAIL.test(email)) throw invalid('Check the email address')
  if (name.split(/\s+/).length < 2) throw invalid('Write your first and last name, as in your passport')
  if (typeof b.password !== 'string' || b.password.length < 10) throw invalid('The password needs at least 10 characters')
  if (typeof b.pin !== 'string' || !/^\d{6}$/.test(b.pin)) throw invalid('The PIN has 6 digits')
  if (/^(\d)\1*$/.test(b.pin) || '0123456789 9876543210'.includes(b.pin)) throw invalid('This PIN is too easy to guess')
  const born = new Date(birth + 'T00:00:00Z'), adult = new Date(app.now())
  adult.setUTCFullYear(adult.getUTCFullYear() - 18)
  if (!/^\d{4}-\d\d-\d\d$/.test(birth) || isNaN(+born) || born.getUTCFullYear() < 1900) throw invalid('Check the date of birth')
  if (born > adult) throw new AppError(403, 'too_young', 'You need to be 18 or older')
  if (!COUNTRIES.includes(country)) throw new AppError(403, 'country', 'We do not open accounts in this country yet')

  const kyc = await app.identity.check({ name, birth_date: birth, country })
  const customer: Customer = {
    id: newId(), email, name, birth_date: birth, country, pin_failures: 0, pin_locked_until: null,
    password_hash: await hashSecret(b.password, app.hashRounds), pin_hash: await hashSecret(b.pin, app.hashRounds),
    status: kyc.result === 'clear' ? 'active' : kyc.result, status_note: kyc.note,
    iban: makeIban('LT', '99999' + digits(11)), usdc_address: address(), created_at: app.now(),
  }
  try {
    await app.store.tx(async t => {
      await t.insert('customers', customer)
      await audit(t, app, 'system', `identity check: ${kyc.result}`, customer.id, kyc.note)
    })
  } catch (e) {
    if (e instanceof Duplicate) throw conflict('email_taken', 'There is already an account with this email. Sign in instead.')
    throw e
  }
  return customer
}

export async function signIn(app: App, kind: Session['kind'], email: unknown, password: unknown): Promise<{ token: string }> {
  const where = { email: String(email ?? '').trim().toLowerCase() }
  const [who] = kind === 'customer' ? await app.store.find('customers', where) : await app.store.find('staff', where)
  const ok = await verifySecret(String(password ?? ''), who?.password_hash ?? NO_PASSWORD)
  if (!who || !ok) throw new AppError(401, 'wrong_login', 'Wrong email or password')
  return { token: await openSession(app, kind, who.id) }
}
/** Only a hash of the token is stored: a copy of the database does not open anybody's account. */
export async function openSession(app: App, kind: Session['kind'], subject: string): Promise<string> {
  const token = randomToken(), hours = kind === 'staff' ? 8 : 1
  const id = await sha256(token)
  await app.store.tx(t => t.insert('sessions', { id, kind, subject, expires_at: new Date(+app.now() + hours * 3600_000) }))
  return token
}
export async function whoIs(app: App, token: string): Promise<{ customer?: Customer; staff?: Staff }> {
  const s = await app.store.get('sessions', await sha256(token))
  if (!s || s.expires_at < app.now()) throw new AppError(401, 'signed_out', 'Sign in again')
  const found = s.kind === 'customer' ? { customer: await app.store.get('customers', s.subject) } : { staff: await app.store.get('staff', s.subject) }
  return found
}
export const signOut = async (app: App, token: string) => { const id = await sha256(token); await app.store.tx(t => t.remove('sessions', id)) }

const PIN_TRIES = 5, PIN_PAUSE = 15 * 60_000
/** The attempt is counted before the PIN is compared, so sending many guesses at the same time does not help. */
export async function checkPin(app: App, customerId: string, pin: unknown): Promise<void> {
  const c = await app.store.tx(async t => {
    const c = (await t.lock('customers', customerId))!
    if (c.pin_locked_until && c.pin_locked_until > app.now()) throw new AppError(423, 'pin_locked', 'Too many wrong PINs. Try again in 15 minutes.')
    const failures = c.pin_failures + 1, last = failures >= PIN_TRIES
    await t.update('customers', c.id, { pin_failures: last ? 0 : failures, pin_locked_until: last ? new Date(+app.now() + PIN_PAUSE) : null })
    return { ...c, left: PIN_TRIES - failures }
  })
  if (!await verifySecret(typeof pin === 'string' ? pin : '', c.pin_hash)) {
    throw new AppError(403, 'wrong_pin', c.left ? `Wrong PIN. Attempts left: ${c.left}` : 'Wrong PIN. Payments are locked for 15 minutes.')
  }
  await app.store.tx(t => t.update('customers', c.id, { pin_failures: 0, pin_locked_until: null }))
}

export function active(c: Customer | undefined): Customer {
  if (!c) throw notFound('Customer')
  if (c.status !== 'active') throw new AppError(403, 'not_active', c.status === 'frozen' ? 'Your account is frozen. Write to support.' : 'Your account is not open yet')
  return c
}

const MOVES: Record<string, Customer['status'][]> = { review: ['active', 'refused'], active: ['frozen'], frozen: ['active'], refused: [] }
/** Opening, refusing and unfreezing is a compliance decision. Support may only freeze. */
export async function setStatus(app: App, staff: Staff, id: string, status: Customer['status'], note: unknown): Promise<void> {
  if (status === 'frozen') need(staff, 'support', 'compliance')
  else need(staff, 'compliance')
  if (typeof note !== 'string' || !note.trim()) throw invalid('Write the reason. It goes to the log.')
  await app.store.tx(async t => {
    const c = await t.lock('customers', id)
    if (!c) throw notFound('Customer')
    if (!MOVES[c.status].includes(status)) throw conflict('status', `A customer in "${c.status}" cannot become "${status}"`)
    await t.update('customers', id, { status, status_note: note.trim() })
    await audit(t, app, staff.name, `customer: ${c.status} → ${status}`, id, note.trim())
  })
}
