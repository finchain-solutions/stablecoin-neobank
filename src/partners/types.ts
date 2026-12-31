import type { Rate } from '../core/money.ts'
import type { NameMatch } from '../core/iban.ts'

/** The licensed bank that holds customer money and sends SEPA transfers. */
export interface BankPartner {
  /** Throws when there is no answer. That is not a refusal: the transfer may be on its way. */
  send(t: { id: string; name: string; iban: string; amount: bigint; reference: string }): Promise<'accepted' | 'refused'>
  /** What happened to an instruction. `unknown` means that the bank has certainly never received it. */
  find(id: string): Promise<'accepted' | 'refused' | 'unknown'>
  /** Asks the payee's bank whether the name belongs to the account. */
  checkName(iban: string, name: string): Promise<NameMatch>
}

/** Issues cards and keeps their numbers, so that this service never sees one and stays out of most of PCI DSS. */
export interface CardProcessor {
  issue(cardId: string, name: string): Promise<{ token: string; last4: string; expires: string }>
}

/** One line of the settlement file that the card network sends every day. */
export interface SettlementItem {
  id: string; kind: 'purchase' | 'refund'; authorization: string | null; card: string; amount: bigint; merchant: string; mcc: string; country: string
}
export interface CardNetwork {
  settlementFile(): Promise<SettlementItem[]>
}

export interface IdentityCheck {
  check(p: { name: string; birth_date: string; country: string }): Promise<{ result: 'clear' | 'review' | 'refused'; note: string }>
}
export interface RateSource { mid(): Promise<Rate> }
