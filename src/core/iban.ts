/** ISO 13616 check digits. */
const mod97 = (s: string) => [...s].reduce((r, c) => {
  const v = parseInt(c, 36)
  return (r * (v > 9 ? 100 : 10) + v) % 97
}, 0)

const LENGTH: Record<string, number> = { AT: 20, BE: 16, DE: 22, EE: 20, ES: 24, FI: 18, FR: 27, IE: 22, IT: 27, LT: 20, LU: 20, LV: 21, NL: 18, PL: 28, PT: 25 }

export function makeIban(country: string, bban: string): string {
  return `${country}${String(98 - mod97(`${bban}${country}00`)).padStart(2, '0')}${bban}`
}
/** Returns the IBAN without spaces, or null. A typo in one character is always caught. */
export function readIban(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const v = input.replace(/\s/g, '').toUpperCase()
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(v) || v.length !== LENGTH[v.slice(0, 2)]) return null
  return mod97(v.slice(4) + v.slice(0, 4)) === 1 ? v : null
}

/** Compares the name the payer typed with the name on the account, the way a verification of payee does. */
export type NameMatch = 'match' | 'close' | 'no_match' | 'unavailable'
const words = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/ł/gi, 'l').replace(/ø/gi, 'o').toLowerCase().split(/[^\p{L}\d]+/u).filter(Boolean).sort()
export function compareNames(typed: string, real: string): NameMatch {
  const a = words(typed), b = words(real)
  if (!a.length) return 'no_match'
  if (a.join(' ') === b.join(' ')) return 'match'
  const near = (x: string, y: string) => x === y || (x.length === 1 && y.startsWith(x)) || (y.length === 1 && x.startsWith(y)) || (x.length > 3 && distance(x, y) <= 1)
  const [few, many] = a.length <= b.length ? [a, b] : [b, a]
  return few.length > 1 && few.every(x => many.some(y => near(x, y))) ? 'close' : 'no_match'
}
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}
