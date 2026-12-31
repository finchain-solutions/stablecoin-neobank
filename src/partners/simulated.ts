import { signMessage } from '../core/crypto.ts'
import { compareNames, readIban, type NameMatch } from '../core/iban.ts'
import { formatAmount } from '../core/money.ts'
import type { Channel } from '../store/types.ts'
import type { BankPartner, CardNetwork, CardProcessor, IdentityCheck, RateSource, SettlementItem } from './types.ts'

/** Stand-ins for licensed partners. They behave badly on request: that is what they are for. */
export type Outage = 'none' | 'answer_lost' | 'request_lost'

export function simulatedBank(accounts: Record<string, string> = {}): BankPartner & { outage: Outage; sent: Map<string, bigint>; refuse: Set<string> } {
  const sent = new Map<string, bigint>(), refuse = new Set<string>()
  const bank = {
    outage: 'none' as Outage, sent, refuse,
    async send(t: { id: string; iban: string; amount: bigint }) {
      if (bank.outage === 'request_lost') throw new Error('No connection')
      if (!refuse.has(t.iban)) sent.set(t.id, t.amount)
      if (bank.outage === 'answer_lost') throw new Error('Timeout')
      return refuse.has(t.iban) ? 'refused' as const : 'accepted' as const
    },
    async find(id: string) {
      if (bank.outage !== 'none') throw new Error('Timeout')
      return sent.has(id) ? 'accepted' as const : 'unknown' as const
    },
    async checkName(iban: string, name: string): Promise<NameMatch> {
      if (bank.outage !== 'none') throw new Error('Timeout')
      const real = accounts[readIban(iban) ?? '']
      return real ? compareNames(name, real) : 'unavailable'
    },
  }
  return bank
}

/** The first digits are not assigned to any real card scheme. */
export function simulatedProcessor(expires = '2030-12'): CardProcessor & { number(token: string): string } {
  const numbers = new Map<string, string>()
  return {
    async issue(cardId) {
      const body = '999999' + [...cardId.replaceAll('-', '')].slice(0, 9).map(c => parseInt(c, 16) % 10).join('')
      const sum = [...body].reverse().reduce((s, d, i) => s + (i % 2 ? +d : +d * 2 > 9 ? +d * 2 - 9 : +d * 2), 0)
      const pan = body + (10 - sum % 10) % 10, token = `card_${cardId}`
      numbers.set(token, pan)
      return { token, last4: pan.slice(-4), expires }
    },
    number: token => numbers.get(token) ?? '',
  }
}

export const simulatedIdentity: IdentityCheck = {
  async check({ name }) {
    if (/sanction/i.test(name)) return { result: 'refused', note: 'The name is on a sanctions list (sample list)' }
    if (/review|blur/i.test(name) || name.length < 7) return { result: 'review', note: 'The photo of the document is not readable' }
    return { result: 'clear', note: 'Document and face match' }
  },
}
/** Moves a little every half a minute, always the same way for the same time. */
export const simulatedRates = (now: () => Date): RateSource => ({
  async mid() { return 915_000n + BigInt(Math.round(Math.sin(Math.floor(+now() / 30_000) * 1.7) * 900)) },
})

export interface Shop { merchant: string; mcc: string; country: string; channel: Channel }
export interface Purchase extends Shop { id: string; card: string; hold: bigint; charge: bigint | null; approved: boolean }

/**
 * The card network and the shops behind it. Talks to the bank only over its public HTTP interface with signed messages.
 * When the bank does not answer in time, the network decides for it (stand-in processing) and sends an advice later.
 */
export function simulatedNetwork(o: { call(path: string, init: RequestInit): Promise<Response>; key: string; now(): Date; standInLimit?: bigint }) {
  const purchases: Purchase[] = [], file: SettlementItem[] = [], advices: object[] = []
  let n = 0
  const net = {
    /** The bank is unreachable for the network. */
    down: false,
    /** The next message about taken money gets lost, but stays in the settlement file. */
    loseNext: false,
    purchases,
    async settlementFile() { return file.map(x => ({ ...x })) },
    async message(m: Record<string, unknown>): Promise<{ approved: boolean; code: string; reason: string }> {
      const body = JSON.stringify(m, (_k, v) => (typeof v === 'bigint' ? formatAmount(v, 'EUR') : v))
      if (net.down) throw new Error('Timeout')
      const res = await o.call('/network', { method: 'POST', body, headers: { 'Content-Type': 'application/json', Signature: await signMessage(o.key, body, o.now()) } })
      if (!res.ok) throw new Error(`The bank answered ${res.status}: ${await res.text()}`)
      return res.json()
    },
    /** `charge` is what the shop takes later. Null means that it never does. */
    async pay(card: string, shop: Shop, hold: bigint, extra: { charge?: bigint | null; merchant_amount?: string } = {}): Promise<Purchase & { code: string; reason: string }> {
      const id = `N${String(++n).padStart(5, '0')}-${crypto.randomUUID().slice(0, 8)}`
      const m = { id, card, amount: hold, ...shop, ...(extra.merchant_amount ? { merchant_amount: extra.merchant_amount } : {}) }
      let r: { approved: boolean; code: string; reason: string }
      try {
        r = await net.message({ type: 'authorization', ...m })
      } catch {
        const approved = shop.channel !== 'atm' && hold <= (o.standInLimit ?? 50_00n)
        r = { approved, code: approved ? '00' : '91', reason: approved ? 'Approved by the network for the bank' : 'The bank does not answer' }
        advices.push({ type: 'advice', approved, ...m })
      }
      const p = { ...shop, id, card, hold, charge: extra.charge === undefined ? hold : extra.charge, approved: r.approved }
      purchases.push(p)
      return { ...p, code: r.code, reason: r.reason }
    },
    async increment(id: string, total: bigint) {
      const p = purchases.find(x => x.id === id)!, r = await net.message({ type: 'increment', id, amount: total })
      if (r.approved) { p.hold = total; p.charge = total }
      return r
    },
    async cancel(id: string) {
      const p = purchases.find(x => x.id === id)!
      p.charge = null
      await net.message({ type: 'reversal', id, amount: 0n })
    },
    /** The bank is back: tell it what was decided without it. */
    async deliverAdvices() { while (!net.down && advices.length) { await net.message(advices[0] as never); advices.shift() } },
    async clear(item: SettlementItem) {
      file.push(item)
      if (net.loseNext) { net.loseNext = false; return }
      await net.message({ type: 'clearing', final: true, ...item })
    },
    async refund(id: string) {
      const p = purchases.find(x => x.id === id)!
      await net.clear({ id: `${id}-refund`, kind: 'refund', authorization: null, card: p.card, amount: p.charge!, merchant: p.merchant, mcc: p.mcc, country: p.country })
    },
    /** In the night the shops send in what they have sold. */
    async night() {
      await net.deliverAdvices()
      for (const p of purchases) if (p.approved && p.charge && !file.some(f => f.id === `${p.id}-1`)) {
        await net.clear({ id: `${p.id}-1`, kind: 'purchase', authorization: p.id, card: p.card, amount: p.charge, merchant: p.merchant, mcc: p.mcc, country: p.country })
      }
    },
  }
  return net satisfies CardNetwork
}
