import type { Currency, Rate } from '../core/money.ts'

export interface Customer {
  id: string; email: string; password_hash: string; pin_hash: string; pin_failures: number; pin_locked_until: Date | null
  name: string; birth_date: string; country: string
  status: 'review' | 'active' | 'frozen' | 'refused'; status_note: string
  iban: string; usdc_address: string; created_at: Date
}
export interface Staff { id: string; email: string; password_hash: string; name: string; role: 'support' | 'compliance' | 'finance' }
export interface Session { id: string; kind: 'customer' | 'staff'; subject: string; expires_at: Date }

export interface Card {
  id: string; customer_id: string; token: string; last4: string; expires: string
  status: 'active' | 'frozen' | 'lost'
  /** Which money a purchase takes. `auto` is EUR while it is enough for the whole purchase, otherwise USDC. */
  funding: 'EUR' | 'USDC' | 'auto'
  payment_limit: bigint; daily_limit: bigint
  online: boolean; atm: boolean; abroad: boolean; gambling: boolean
  created_at: Date
}
export interface Check { rule: string; ok: boolean; detail: string }
export interface Authorization {
  id: string; network_id: string; card_id: string | null; customer_id: string | null; operation_id: string | null
  merchant: string; mcc: string; country: string; channel: Channel
  merchant_amount: string; status: 'declined' | 'open' | 'closed' | 'reversed' | 'expired'
  code: string; reason: string; checks: Check[]; stand_in: boolean
  amount: bigint; held_eur: bigint; cleared: bigint
  source: Currency; rate: Rate | null; held: bigint
  decision_ms: number; created_at: Date; expires_at: Date
}
export type Channel = 'chip' | 'online' | 'atm'

/** One clearing or refund from the network. `network_id` is unique, so a repeated message changes nothing. */
export interface Clearing {
  id: string; network_id: string; authorization_id: string | null; operation_id: string | null; customer_id: string | null
  kind: 'purchase' | 'refund'; amount: bigint; source: Currency; source_amount: bigint; merchant: string
  /** Found in a settlement file of the network. */
  settled: boolean; created_at: Date
}
/** Money that arrived from outside. `external_id` is unique, so the same notice cannot be booked twice. */
export interface Deposit { id: string; external_id: string; customer_id: string; currency: Currency; amount: bigint; sender: string; created_at: Date }

/** One line in the customer's history. */
export interface Operation {
  id: string; customer_id: string; type: 'card' | 'refund' | 'transfer' | 'deposit' | 'exchange' | 'dispute'
  status: 'pending' | 'completed' | 'declined' | 'cancelled' | 'returned'
  title: string; currency: Currency; amount: bigint; eur: bigint; note: string; ref: string; created_at: Date; updated_at: Date
}
export interface Transfer {
  id: string; customer_id: string; request_id: string; operation_id: string; to_name: string; to_iban: string; amount: bigint; reference: string
  name_match: string; status: 'sending' | 'completed' | 'returned' | 'failed'; attempts: number; next_try_at: Date; created_at: Date
}
export interface Dispute {
  id: string; customer_id: string; operation_id: string; amount: bigint; reason: string; text: string
  status: 'new' | 'sent' | 'won' | 'lost'; note: string; created_at: Date; updated_at: Date
}
export interface Journal { id: string; at: Date; kind: string; ref: string; memo: string; lines: Line[] }
export interface Line { account: string; currency: Currency; amount: bigint }
export interface Close { id: string; at: Date; ok: boolean; report: object }
export interface Audit { id: string; at: Date; actor: string; action: string; subject: string; note: string }

export interface Tables {
  customers: Customer; staff: Staff; sessions: Session; cards: Card; authorizations: Authorization; clearings: Clearing
  operations: Operation; transfers: Transfer; disputes: Dispute; closes: Close; audit: Audit; deposits: Deposit
}
export type Table = keyof Tables
/** Two rows with equal values of these columns are refused, whatever the code above believes. */
export const UNIQUE: { [T in Table]?: (keyof Tables[T])[][] } = {
  customers: [['email'], ['iban'], ['usdc_address']], staff: [['email']], cards: [['token']], authorizations: [['network_id']],
  clearings: [['network_id']], transfers: [['customer_id', 'request_id']], disputes: [['operation_id']], deposits: [['external_id']],
}
export class Duplicate extends Error {}

export interface FindOptions<R> { limit?: number; oldest?: boolean; since?: Date; without?: Partial<R> }
export interface Reader {
  get<T extends Table>(table: T, id: string): Promise<Tables[T] | undefined>
  /** Newest first unless `oldest` is set. */
  find<T extends Table>(table: T, where: Partial<Tables[T]>, o?: FindOptions<Tables[T]>): Promise<Tables[T][]>
  balance(account: string, currency: Currency): Promise<bigint>
  /** Balances of all accounts whose name starts with `prefix`. */
  balances(prefix: string): Promise<Line[]>
  journal(o: { ref?: string; limit?: number }): Promise<Journal[]>
}
export interface Tx extends Reader {
  /** Reads a row and keeps it for this transaction. Money of a customer moves only under the lock of the customer. */
  lock<T extends 'customers' | 'transfers'>(table: T, id: string): Promise<Tables[T] | undefined>
  insert<T extends Table>(table: T, row: Tables[T]): Promise<void>
  update<T extends Table>(table: T, id: string, change: Partial<Tables[T]>): Promise<void>
  remove(table: 'sessions', id: string): Promise<void>
  /** The only way to move money. Refuses entries that do not add up to zero in every currency. */
  post(entry: Omit<Journal, 'id'>): Promise<void>
}
/** The bank's memory: PostgreSQL on a server, plain objects in the browser demo. Both pass the same tests. */
export interface Store extends Reader {
  tx<T>(work: (t: Tx) => Promise<T>): Promise<T>
}

export function checkEntry(lines: Line[]): void {
  const sums = new Map<string, bigint>()
  for (const l of lines) sums.set(l.currency, (sums.get(l.currency) ?? 0n) + l.amount)
  if (!lines.length || [...sums.values()].some(v => v !== 0n) || lines.some(l => l.amount === 0n)) {
    throw new Error('Unbalanced ledger entry: ' + lines.map(l => `${l.account} ${l.currency} ${l.amount}`).join('; '))
  }
}
