import { useCallback, useEffect, useRef, useState } from 'react'

/** True when the simulated shops and partners answer: always in the demo, on a server only with SIMULATOR=on. */
export const simulator = { on: __DEMO__ }
export const DEMO_PIN = '274913'
export type Who = 'customer' | 'staff' | 'nobody'
export class ApiError extends Error {
  code: string
  constructor(message: string, code: string) { super(message); this.code = code }
}
type Handler = (path: string, init: RequestInit) => Response | Promise<Response>
let handler: Handler = (path, init) => fetch(`api${path}`, init)
let enter: ((who: Who) => Promise<string>) | null = null
/** The demo puts the same API here, running inside the page, and signs people in by itself. */
export function useInPage(h: Handler, e: (who: Who) => Promise<string>) { handler = h; enter = e }

const tokens: Record<string, string> = __DEMO__ ? {} : { customer: sessionStorage.getItem('customer') ?? '', staff: sessionStorage.getItem('staff') ?? '' }
export const signedIn = (who: Who) => !!tokens[who]
export function setToken(who: Who, token: string) {
  tokens[who] = token
  if (!__DEMO__) sessionStorage.setItem(who, token)
  changed()
}
/** Everything on the screen reads again after any change, so that all three panes tell the same story. */
export const changed = () => window.dispatchEvent(new Event('changed'))

export async function call<T = any>(who: Who, method: 'GET' | 'POST', path: string, body?: unknown, retry = true): Promise<T> {
  let res: Response
  try {
    res = await handler(path, {
      method, headers: { ...(tokens[who] ? { Authorization: `Bearer ${tokens[who]}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
    })
  } catch { throw new ApiError('The bank does not answer. Check your connection and try again.', 'offline') }
  const text = await res.text()
  let data: any = text
  try { data = JSON.parse(text) } catch { /* a statement is not JSON */ }
  if (res.ok) { if (method === 'POST') changed(); return data }
  if (data?.error === 'signed_out' && who !== 'nobody') {
    // In the demo a night passes in one click, and the session ends with it.
    if (enter && tokens[who] && retry) { tokens[who] = await enter(who); return call(who, method, path, body, false) }
    if (tokens[who]) setToken(who, '')
  }
  throw new ApiError(data?.message ?? 'Something went wrong', data?.error ?? 'unknown')
}
export const get = <T = any>(who: Who, path: string) => call<T>(who, 'GET', path)
export const send = <T = any>(who: Who, path: string, body: unknown = {}) => call<T>(who, 'POST', path, body)

export function useData<T = any>(who: Who, path: string | null): { data: T | null; error: string } {
  const [state, set] = useState<{ path: string | null; data: T | null; error: string }>({ path: null, data: null, error: '' })
  const current = useRef(path)
  current.current = path
  const load = useCallback(() => {
    if (!path) return
    get<T>(who, path).then(
      data => { if (current.current === path) set({ path, data, error: '' }) },
      e => { if (current.current === path) set(s => ({ path, data: s.path === path && e.code === 'offline' ? s.data : null, error: e.message })) })
  }, [who, path])
  useEffect(() => {
    load()
    window.addEventListener('changed', load)
    const t = setInterval(() => { if (!document.hidden) load() }, __DEMO__ ? 1500 : 4000)
    return () => { window.removeEventListener('changed', load); clearInterval(t) }
  }, [load])
  return state.path === path ? state : { data: null, error: '' }
}

export function useAction() {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), lock = useRef(false)
  return {
    busy, error, clear: () => setError(''),
    async run<T>(work: () => Promise<T>): Promise<T | undefined> {
      if (lock.current) return
      lock.current = true
      setBusy(true)
      setError('')
      try { return await work() } catch (e) { setError((e as Error).message) } finally { lock.current = false; setBusy(false) }
    },
  }
}

const DEC: Record<string, number> = { EUR: 2, USDC: 6 }
/** "380" cents → "3.80". Works on the string, so no digit is ever lost. */
export function money(v: string | bigint, cur = 'EUR', digits = DEC[cur]): string {
  const raw = v.toString(), neg = raw.startsWith('-'), s = raw.replace('-', '').padStart(DEC[cur] + 1, '0')
  const whole = s.slice(0, -DEC[cur]).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f')
  let frac = s.slice(-DEC[cur])
  if (cur === 'USDC') { frac = frac.slice(0, digits); while (frac.length > 2 && frac.endsWith('0')) frac = frac.slice(0, -1) }
  return `${neg ? '−' : ''}${whole}.${frac}`
}
export const signed = (v: string, cur: string) => (v.startsWith('-') ? '' : '+') + money(v, cur, 2)
export const day = (v: string) => new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
export const time = (v: string) => new Date(v).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
