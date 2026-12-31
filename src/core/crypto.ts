/** Only WebCrypto, so the same code runs in Node and in the browser demo. */
const enc = new TextEncoder()
type Bytes = Uint8Array<ArrayBuffer>

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const unb64 = (s: string): Bytes => Uint8Array.from(atob(s), c => c.charCodeAt(0))
const random = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n))
const hex = (b: Uint8Array) => [...b].map(x => x.toString(16).padStart(2, '0')).join('')
export const randomToken = () => hex(random(32))
export const newId = () => crypto.randomUUID() as string
export const sha256 = async (s: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))))

function same(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i % b.length]
  return diff === 0
}

const ROUNDS = 600_000
async function pbkdf2(secret: string, salt: Bytes, iterations: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret.normalize('NFKC')), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256))
}
export async function hashSecret(secret: string, rounds = ROUNDS): Promise<string> {
  const salt = random(16)
  return `${rounds}.${b64(salt)}.${b64(await pbkdf2(secret, salt, rounds))}`
}
export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const [rounds, salt, hash] = stored.split('.')
  return same(await pbkdf2(secret, unb64(salt), Number(rounds)), unb64(hash))
}
/** Compared against when the account does not exist, so that a login takes the same time either way. */
export const NO_PASSWORD = `${ROUNDS}.${b64(new Uint8Array(16))}.${b64(new Uint8Array(32))}`

/** The card network signs `timestamp.body`. The timestamp stops an old message from being replayed. */
const MAX_AGE_MS = 5 * 60_000
export async function signMessage(key: string, body: string, at: Date): Promise<string> {
  const t = String(at.getTime())
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return `t=${t},v1=${hex(new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(`${t}.${body}`))))}`
}
export async function verifyMessage(key: string, body: string, header: string | undefined, now: Date): Promise<boolean> {
  const t = /^t=(\d{1,15}),v1=[0-9a-f]{64}$/.exec(header ?? '')?.[1]
  if (!t || Math.abs(now.getTime() - Number(t)) > MAX_AGE_MS) return false
  return same(enc.encode(await signMessage(key, body, new Date(Number(t)))), enc.encode(header))
}
