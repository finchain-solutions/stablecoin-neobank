/** Every amount is a bigint of the smallest unit: cents for EUR, millionths for USDC. Floats never touch money. */
export type Currency = 'EUR' | 'USDC'
export const DECIMALS: Record<Currency, number> = { EUR: 2, USDC: 6 }
export const isCurrency = (v: unknown): v is Currency => v === 'EUR' || v === 'USDC'

export function parseAmount(input: unknown, currency: Currency): bigint {
  const d = DECIMALS[currency]
  const m = typeof input === 'string' ? /^(\d{1,12})(?:\.(\d+))?$/.exec(input.trim()) : null
  if (!m || (m[2] ?? '').length > d) throw new Error(`Write the amount with a dot and up to ${d} decimals, for example 25.50`)
  return BigInt(m[1]) * 10n ** BigInt(d) + BigInt((m[2] ?? '').padEnd(d, '0'))
}

/** EUR always has two decimals. USDC has at least two, and more only when they carry value. */
export function formatAmount(v: bigint, currency: Currency): string {
  const d = DECIMALS[currency], abs = v < 0n ? -v : v, unit = 10n ** BigInt(d)
  let frac = (abs % unit).toString().padStart(d, '0')
  while (frac.length > 2 && frac.endsWith('0')) frac = frac.slice(0, -1)
  return `${v < 0n ? '-' : ''}${abs / unit}.${frac}`
}

/**
 * A rate is the price of 1 USDC in millionths of a euro: 0.92 EUR is 920000n.
 * Rounding always goes against the customer by less than one unit, so that a conversion back and forth cannot create money.
 */
export type Rate = bigint
const EUR_CENT = 10_000n, USDC_UNIT = 1_000_000n
export function usdcToPay(cents: bigint, rate: Rate): bigint {
  return divUp(cents * EUR_CENT * USDC_UNIT, rate)
}
export function centsFor(usdc: bigint, rate: Rate): bigint {
  return usdc * rate / (USDC_UNIT * EUR_CENT)
}
export const usdcFor = (cents: bigint, rate: Rate) => cents * EUR_CENT * USDC_UNIT / rate
/** `part` of `whole`, rounded up. Used when only a part of a held amount is taken. */
export const share = (held: bigint, part: bigint, whole: bigint) => (part >= whole ? held : divUp(held * part, whole))
const divUp = (a: bigint, b: bigint) => (a + b - 1n) / b
export const min = (a: bigint, b: bigint) => (a < b ? a : b)
export const max = (a: bigint, b: bigint) => (a > b ? a : b)
