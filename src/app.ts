import type { Currency, Rate } from './core/money.ts'
import { formatAmount } from './core/money.ts'
import { newId } from './core/crypto.ts'
import { AppError } from './core/errors.ts'
import type { BankPartner, CardNetwork, CardProcessor, IdentityCheck, RateSource } from './partners/types.ts'
import type { Line, Staff, Tx } from './store/types.ts'
import type { Store } from './store/types.ts'

/** Everything the services need from outside. Tests and the demo pass their own clock and partners. */
export interface App {
  store: Store
  now(): Date
  bank: BankPartner
  network: CardNetwork
  processor: CardProcessor
  identity: IdentityCheck
  rates: RateSource
  /** Shared secrets that sign messages from the card network and from the partner bank. */
  keys: { network: string; bank: string }
  /** Cost of password hashing. Only tests and the demo lower it. */
  hashRounds?: number
}
/** Our margin on a conversion, in hundredths of a percent. */
export const SPREAD_BPS = 50n
export interface CustomerRates { mid: Rate; buy: Rate; sell: Rate }
/** `buy` is what a customer pays for 1 USDC, `sell` is what a customer gets for it. Card purchases use `sell`. */
export async function customerRates(app: App): Promise<CustomerRates> {
  const mid = await app.rates.mid()
  return { mid, buy: (mid * (10_000n + SPREAD_BPS) + 9_999n) / 10_000n, sell: mid * (10_000n - SPREAD_BPS) / 10_000n }
}

/**
 * The chart of accounts. Plus is what the company owes, minus is what it has, and everything together is always zero.
 */
export const acc = {
  available: (customer: string) => `customer:${customer}:available`,
  held: (customer: string) => `customer:${customer}:held`,
  outgoing: 'transfers:outgoing',
  settlement: 'card:settlement',
  fx: 'fx:position',
  fxIncome: 'income:fx',
  receivable: 'disputes:receivable',
  safeguarding: 'bank:safeguarding',
  operating: 'bank:operating',
  custody: 'custody:usdc',
  equity: 'equity',
}
export const line = (account: string, currency: Currency, amount: bigint): Line => ({ account, currency, amount })
/** Joins lines of the same account and drops the ones that cancel out. */
export function tidy(lines: Line[]): Line[] {
  const out: Line[] = []
  for (const l of lines) {
    const same = out.find(o => o.account === l.account && o.currency === l.currency)
    if (same) same.amount += l.amount
    else out.push({ ...l })
  }
  return out.filter(l => l.amount !== 0n)
}
export async function post(t: Tx, app: App, kind: string, ref: string, memo: string, lines: Line[]): Promise<void> {
  const clean = tidy(lines)
  if (clean.length) await t.post({ at: app.now(), kind, ref, memo, lines: clean })
}

export function audit(t: Tx, app: App, actor: string, action: string, subject: string, note = ''): Promise<void> {
  return t.insert('audit', { id: newId(), at: app.now(), actor, action, subject, note })
}
export type Role = Staff['role']
export function need(staff: Staff, ...roles: Role[]): void {
  if (!roles.includes(staff.role)) throw new AppError(403, 'forbidden', `This needs the role: ${roles.join(' or ')}`)
}
export const show = (v: bigint, c: Currency) => `${formatAmount(v, c)} ${c}`
