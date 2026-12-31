import { describe, expect, it } from 'vitest'
import { signMessage, verifyMessage } from '../src/core/crypto.ts'
import { compareNames, makeIban, readIban } from '../src/core/iban.ts'
import { centsFor, formatAmount, parseAmount, share, usdcFor, usdcToPay } from '../src/core/money.ts'
import { simulatedProcessor } from '../src/partners/simulated.ts'

describe('money', () => {
  it('reads and writes amounts without floats', () => {
    expect(parseAmount('1250.5', 'EUR')).toBe(125050n)
    expect(parseAmount('0.000001', 'USDC')).toBe(1n)
    expect(formatAmount(1_500_000n, 'USDC')).toBe('1.50')
    expect(formatAmount(-1_234_567n, 'USDC')).toBe('-1.234567')
    for (const bad of ['1,50', '1.234', '-5', '1e3', '', ' ', 'NaN', 5]) expect(() => parseAmount(bad, 'EUR')).toThrow()
  })
  it('never creates money when a customer converts back and forth', () => {
    for (let cents = 1n; cents < 5000n; cents += 7n) for (const rate of [920_000n, 913_377n, 1_000_001n]) {
      expect(centsFor(usdcFor(cents, rate), rate)).toBeLessThanOrEqual(cents)
      expect(centsFor(usdcToPay(cents, rate), rate)).toBeGreaterThanOrEqual(cents)
    }
  })
  it('splits a hold without losing a unit', () => {
    for (let part = 0n; part <= 100n; part++) {
      const first = share(1_000_003n, part, 100n)
      expect(first).toBeGreaterThanOrEqual(1_000_003n * part / 100n)
      expect(first).toBeLessThanOrEqual(1_000_003n)
    }
  })
})
describe('IBAN and names', () => {
  it('accepts a correct IBAN and refuses any single typo', () => {
    const iban = makeIban('LT', '9999912345678901')
    expect(readIban(iban.replace(/(.{4})/g, '$1 '))).toBe(iban)
    for (let i = 4; i < iban.length; i++) expect(readIban(iban.slice(0, i) + (Number(iban[i]) + 1) % 10 + iban.slice(i + 1))).toBeNull()
    expect(readIban('DE89 3704 0044 0532 0130 00')).toBe('DE89370400440532013000')
  })
  it('compares names like a verification of payee', () => {
    expect(compareNames('petrauskaitė marta', 'Marta Petrauskaite')).toBe('match')
    expect(compareNames('M. Petrauskaite', 'Marta Petrauskaite')).toBe('close')
    expect(compareNames('Marta Petrauskaita', 'Marta Petrauskaite')).toBe('close')
    expect(compareNames('Marta', 'Marta Petrauskaite')).toBe('no_match')
    expect(compareNames('John Smith', 'Marta Petrauskaite')).toBe('no_match')
  })
})
it('signs messages, and refuses changed, old and foreign ones', async () => {
  const at = new Date('2027-01-01T00:00:00Z'), s = await signMessage('key', '{"a":1}', at)
  expect(await verifyMessage('key', '{"a":1}', s, at)).toBe(true)
  expect(await verifyMessage('key', '{"a":2}', s, at)).toBe(false)
  expect(await verifyMessage('other', '{"a":1}', s, at)).toBe(false)
  expect(await verifyMessage('key', '{"a":1}', s, new Date(+at + 6 * 60_000))).toBe(false)
  expect(await verifyMessage('key', '{"a":1}', undefined, at)).toBe(false)
})
it('makes card numbers with a valid check digit outside real card ranges', async () => {
  const p = simulatedProcessor(), { token, last4 } = await p.issue(crypto.randomUUID(), 'x'), pan = p.number(token)
  const sum = [...pan].reverse().reduce((s, d, i) => s + (i % 2 ? (+d * 2 > 9 ? +d * 2 - 9 : +d * 2) : +d), 0)
  expect([pan.length, sum % 10, pan.slice(0, 6), pan.slice(-4)]).toEqual([16, 0, '999999', last4])
})
