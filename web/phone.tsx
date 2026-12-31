import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { call, day, DEMO_PIN, get, money, send, setToken, signed, signedIn, simulator, time, useAction, useData } from './backend.ts'
import type { Demo } from './demo.ts'

type Go = (to: string, arg?: any) => void
const COUNTRIES = { AT: 'Austria', BE: 'Belgium', DE: 'Germany', EE: 'Estonia', ES: 'Spain', FI: 'Finland', FR: 'France', IE: 'Ireland', IT: 'Italy', LT: 'Lithuania', LU: 'Luxembourg', LV: 'Latvia', NL: 'Netherlands', PT: 'Portugal' }
const REASONS = ['I did not make this payment', 'The goods never came', 'The amount is wrong', 'I was charged twice']

export function Phone({ demo }: { demo: Demo | null }) {
  const [at, setAt] = useState<{ to: string; arg?: any }>({ to: 'home' }), [note, setNote] = useState<any>(null), [out, setOut] = useState(false), seen = useRef<string | null>(null)
  const inside = signedIn('customer') && !out
  const { data: me } = useData<any>('customer', inside ? '/me/overview' : null)
  const go: Go = (to, arg) => setAt({ to, arg })
  // The newest line of the history becomes a notification, as from a real app.
  useEffect(() => {
    const op = me?.operations[0], key = op && op.id + op.status
    if (!op) return
    if (seen.current && seen.current !== key && ['card', 'deposit', 'refund', 'dispute'].includes(op.type)) {
      setNote(op)
      const t = setTimeout(() => setNote(null), 4500)
      seen.current = key
      return () => clearTimeout(t)
    }
    seen.current = key
  }, [me?.operations[0]?.id, me?.operations[0]?.status])

  let screen: ReactNode
  if (!inside) screen = <Welcome demo={demo} onIn={() => { seen.current = null; setOut(false); go('home') }} />
  else if (!me) screen = <p className="boot">…</p>
  else if (me.status !== 'active') screen = <Waiting me={me} leave={() => leave()} demo={demo} />
  else screen = { home: <Home me={me} go={go} />, card: <CardScreen me={me} />, send: <Send me={me} go={go} />, convert: <Convert me={me} go={go} />, add: <Add me={me} go={go} />, payment: <Payment id={at.arg} me={me} go={go} />, you: <You me={me} demo={demo} leave={() => leave()} go={go} /> }[at.to]
  function leave() { if (demo) setOut(true); else void send('customer', '/logout').catch(() => {}).then(() => setToken('customer', '')) }

  return (
    <section className="pane phone" aria-label="The customer’s phone">
      <div className="device">
        {note && <button className={`push ${note.status}`} onClick={() => { go('payment', note.id); setNote(null) }}>
          <b>{note.status === 'declined' ? 'Card payment refused' : note.type === 'card' ? 'Card payment' : note.type === 'refund' ? 'Refund' : note.type === 'dispute' ? 'Money back' : 'Money in'}</b>
          <span>{note.title}, <span className="n">{money(note.amount.replace('-', ''), note.currency, 2)} {note.currency}</span>{note.status === 'declined' && `. ${note.note}`}</span></button>}
        <div className="screen">{screen}</div>
        {inside && me?.status === 'active' && <nav aria-label="Phone">{[['home', 'Home'], ['card', 'Card'], ['send', 'Send'], ['convert', 'Convert'], ['you', 'You']].map(([k, l]) =>
          <button key={k} aria-current={at.to === k ? 'page' : undefined} onClick={() => go(k)}>{l}</button>)}</nav>}
      </div>
    </section>
  )
}

function Home({ me, go }: { me: any; go: Go }) {
  const debt = me.eur.available.startsWith('-')
  return (
    <>
      <div className="sea">
        <Waves />
        <p>Hello, {me.name.split(' ')[0]}</p>
        <div className="purses">
          <div><span>Euros</span><strong className="n">{money(me.eur.available)}</strong><small>EUR{me.eur.held !== '0' && <>, on hold <span className="n">{money(me.eur.held)}</span></>}</small></div>
          <div><span>Digital dollars</span><strong className="n">{money(me.usdc.available, 'USDC', 2)}</strong><small>USDC{me.usdc.held !== '0' && <>, on hold <span className="n">{money(me.usdc.held, 'USDC', 2)}</span></>}</small></div>
        </div>
      </div>
      {debt && <p className="problem">A shop took more than you had. The next money that comes in covers it.</p>}
      <div className="quick"><button onClick={() => go('add')}>Add money</button><button onClick={() => go('send')}>Send</button><button onClick={() => go('convert')}>Convert</button></div>
      {!me.card && <button className="offer" onClick={() => go('card')}><b>Order your card</b><span>Ready to pay online in a few seconds</span></button>}
      <History ops={me.operations} go={go} />
    </>
  )
}
function History({ ops, go }: { ops: any[]; go: Go }) {
  if (!ops.length) return <p className="soft pad">Your payments will appear here.</p>
  const days = [...new Set(ops.map(o => day(o.created_at)))]
  return <div className="history">{days.map(d => <div key={d}><h3>{d === day(ops[0].created_at) && d === day(new Date().toISOString()) ? 'Today' : d}</h3>
    {ops.filter(o => day(o.created_at) === d).map(o => (
      <button key={o.id} className={`op ${o.status}`} onClick={() => go('payment', o.id)}>
        <span className="who">{o.title}<small>{{ pending: o.type === 'transfer' ? 'Being sent' : 'On hold', declined: o.note, cancelled: o.note, returned: o.note, completed: o.note }[o.status as string] || time(o.created_at)}</small></span>
        <span className="n sum">{signed(o.amount, o.currency)}<small>{o.currency}{o.currency === 'USDC' && o.type === 'card' && `, ${money(o.eur.replace('-', ''))} EUR`}</small></span>
      </button>))}</div>)}</div>
}

function Head({ title, back }: { title: string; back?: () => void }) {
  return <div className="head">{back && <button className="link" onClick={back}>Back</button>}<h2>{title}</h2></div>
}
const Problem = ({ text }: { text: string }) => (text ? <p className="problem" role="alert">{text}</p> : null)
function Pin({ value, set }: { value: string; set: (v: string) => void }) {
  return <label className="field">Your PIN<input className="pin" type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={value} onChange={e => set(e.target.value.replace(/\D/g, ''))} />{__DEMO__ && <small>In the demo it is <button type="button" className="link" onClick={() => set(DEMO_PIN)}>{DEMO_PIN}</button></small>}</label>
}

function CardScreen({ me }: { me: any }) {
  const a = useAction(), c = me.card, [number, setNumber] = useState<{ number: string; cvc: string } | null>(null), [ask, setAsk] = useState<any>(null), [pin, setPin] = useState('')
  if (!c) return <><Head title="Card" /><div className="pad"><p>A virtual card for shops, websites and cash machines. It takes euros first, and your USDC when euros are not enough.</p><button className="main" disabled={a.busy} onClick={() => a.run(() => send('customer', '/me/card'))}>Order the card</button><Problem text={a.error} /></div></>
  // Stricter settings work at once. Looser ones need the PIN: the bank answers "wrong_pin", and we ask for it.
  const change = (b: any, looser: boolean) => { if (looser) { setAsk(b); setPin(''); a.clear() } else void a.run(() => send('customer', `/me/cards/${c.id}`, b)) }
  const confirm = async (e: FormEvent) => { e.preventDefault(); if (await a.run(() => send('customer', `/me/cards/${c.id}`, { ...ask, pin }))) setAsk(null) }
  const flag = (k: string, label: string) => <label className="toggle"><input type="checkbox" checked={c[k]} onChange={e => change({ [k]: e.target.checked }, e.target.checked)} /><span>{label}</span></label>
  return (
    <>
      <Head title="Card" />
      <div className={`plastic ${c.status}`}><Waves /><b>Tidemark</b><span className="n">{number ? number.number.replace(/(.{4})/g, '$1 ') : `•••• •••• •••• ${c.last4}`}</span><small>{me.name}<i>{c.expires.slice(5)}/{c.expires.slice(2, 4)}{number && `  CVC ${number.cvc}`}</i></small>{c.status === 'frozen' && <em>Frozen</em>}</div>
      <div className="quick">
        <button onClick={() => change({ status: c.status === 'frozen' ? 'active' : 'frozen' }, c.status === 'frozen')}>{c.status === 'frozen' ? 'Unfreeze' : 'Freeze'}</button>
        {simulator.on && <button onClick={() => (number ? setNumber(null) : void a.run(async () => setNumber(await get('nobody', `/simulator/card/${c.id}`))))}>{number ? 'Hide number' : 'Show number'}</button>}
      </div>
      <Problem text={ask ? '' : a.error} />
      {ask ? <form className="pad" onSubmit={confirm}><p>This makes the card less strict, so we need your PIN.</p><Pin value={pin} set={setPin} /><Problem text={a.error} /><button className="main" disabled={a.busy || pin.length < 6}>Confirm</button> <button type="button" className="link" onClick={() => setAsk(null)}>Leave it as it is</button></form> : (
        <div className="pad">
          <fieldset><legend>Pay with</legend><div className="choice">{[['auto', 'Euros, then USDC'], ['EUR', 'Euros'], ['USDC', 'USDC']].map(([v, l]) => <button key={v} type="button" aria-pressed={c.funding === v} onClick={() => change({ funding: v }, false)}>{l}</button>)}</div></fieldset>
          {flag('online', 'Online payments')}{flag('atm', 'Cash machines')}{flag('abroad', 'Payments abroad')}{flag('gambling', 'Gambling')}
          <Limit label="Limit per payment" value={c.payment_limit} set={v => change({ payment_limit: v }, Number(v) * 100 > Number(c.payment_limit))} />
          <Limit label="Limit per 24 hours" value={c.daily_limit} set={v => change({ daily_limit: v }, Number(v) * 100 > Number(c.daily_limit))} />
          <button className="link danger" onClick={() => change({ status: 'lost' }, false)}>I have lost this card. Close it for good</button>
        </div>)}
    </>
  )
}
function Limit({ label, value, set }: { label: string; value: string; set: (v: string) => void }) {
  const shown = money(value).replace('\u202f', ''), [v, setV] = useState(shown)
  useEffect(() => setV(shown), [shown])
  return <form className="limit" onSubmit={e => { e.preventDefault(); set(v.trim()) }}><label>{label}<input inputMode="decimal" value={v} onChange={e => setV(e.target.value)} /></label>{v !== shown && <button>Save</button>}</form>
}

const MATCH: Record<string, [string, string]> = {
  match: ['good', 'The name belongs to this account.'], close: ['wait', 'The name is almost the same as on the account. Check the spelling.'],
  no_match: ['bad', 'The account belongs to somebody else. If you send the money, it may be impossible to get it back.'], unavailable: ['wait', 'The other bank could not check the name. Send only if you are sure.'],
}
function Send({ me, go }: { me: any; go: Go }) {
  const a = useAction(), [f, setF] = useState({ name: '', iban: '', amount: '', reference: '' }), [check, setCheck] = useState<{ iban: string; match: string } | null>(null), [pin, setPin] = useState(''), [id] = useState(() => crypto.randomUUID() as string)
  const field = (k: keyof typeof f, label: string, more = {}) => <label className="field">{label}<input value={f[k]} onChange={e => { setF({ ...f, [k]: e.target.value }); if (k !== 'amount' && k !== 'reference') setCheck(null) }} required={k !== 'reference'} {...more} /></label>
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!check) return void a.run(async () => setCheck(await send('customer', '/me/payee', f)))
    const t = await a.run(() => send('customer', '/me/transfers', { ...f, pin, request_id: id, accept_name: check.match }))
    if (t) go('payment', t.operation_id)
  }
  const m = check && MATCH[check.match]
  return (
    <>
      <Head title="Send euros" />
      <form className="pad" onSubmit={submit}>
        {field('name', 'Name')}{field('iban', 'IBAN', { autoCapitalize: 'characters', spellCheck: false })}
        {__DEMO__ && !f.iban && <p className="soft">Try <button type="button" className="link" onClick={() => setF({ ...f, name: 'Hanna Weber', iban: 'DE89 3704 0044 0532 0130 00', amount: '45.00' })}>Hanna Weber</button> or <button type="button" className="link" onClick={() => setF({ ...f, name: 'H. Webber', iban: 'DE89 3704 0044 0532 0130 00', amount: '45.00' })}>a misspelt name</button></p>}
        {field('amount', `Amount in EUR (you have ${money(me.eur.available)})`, { inputMode: 'decimal' })}{field('reference', 'Message (optional)', { maxLength: 140 })}
        {m && <p className={`verdict ${m[0]}`} role="status">{m[1]}</p>}
        {check && <Pin value={pin} set={setPin} />}
        <Problem text={a.error} />
        <button className="main" disabled={a.busy || (!!check && pin.length < 6)}>{!check ? 'Check the name' : check.match === 'match' ? 'Send' : 'Send anyway'}</button>
      </form>
    </>
  )
}

function Convert({ me, go }: { me: any; go: Go }) {
  const a = useAction(), [from, setFrom] = useState<'EUR' | 'USDC'>('EUR'), [amount, setAmount] = useState('50.00'), [id, setId] = useState(() => crypto.randomUUID() as string)
  const to = from === 'EUR' ? 'USDC' : 'EUR', rate = from === 'EUR' ? me.rates.buy : me.rates.sell
  const m = /^(\d{1,9})(?:\.(\d*))?$/.exec(amount.trim()), units = m && (m[2] ?? '').length <= (from === 'EUR' ? 2 : 6) ? BigInt(m[1] + (m[2] ?? '').padEnd(from === 'EUR' ? 2 : 6, '0')) : null
  const get_ = units === null ? null : from === 'EUR' ? units * 10_000_000_000n / BigInt(rate) : units * BigInt(rate) / 10_000_000_000n
  const submit = async (e: FormEvent) => { e.preventDefault(); const r = await a.run(() => send('customer', '/me/exchange', { from, amount: amount.trim(), rate, request_id: id })); if (r) { setId(crypto.randomUUID()); go('home') } }
  return (
    <>
      <Head title="Convert" />
      <form className="pad" onSubmit={submit}>
        <div className="choice">{(['EUR', 'USDC'] as const).map(c => <button key={c} type="button" aria-pressed={from === c} onClick={() => setFrom(c)}>{c === 'EUR' ? 'Euros to USDC' : 'USDC to euros'}</button>)}</div>
        <label className="field">You give, {from}<input className="big n" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /><small>You have {money(from === 'EUR' ? me.eur.available : me.usdc.available, from)}</small></label>
        <p className="get">You get<strong className="n">{get_ === null ? '–' : money(get_, to)} {to}</strong><small>1 USDC = <span className="n">{(Number(rate) / 1e6).toFixed(4)}</span> EUR. Our margin of 0.5% is already in the rate.</small></p>
        <Problem text={a.error} />
        <button className="main" disabled={a.busy || !get_}>Convert</button>
      </form>
    </>
  )
}

function Add({ me, go }: { me: any; go: Go }) {
  const a = useAction(), gift = (currency: string, amount: string) => a.run(async () => { await send('nobody', '/simulator/deposit', { iban: me.iban, currency, amount }); go('home') })
  return <><Head title="Add money" back={() => go('home')} /><div className="pad">
    <h3>Euros, by bank transfer</h3><p className="copy n">{me.iban.replace(/(.{4})/g, '$1 ')}</p>{simulator.on && <button className="plain" disabled={a.busy} onClick={() => gift('EUR', '500.00')}>Receive 500.00 EUR now</button>}
    <h3>USDC, on Base</h3><p className="copy n">{me.usdc_address}</p><p className="soft">Send only USDC on the Base network. Anything else will be lost.</p>{simulator.on && <button className="plain" disabled={a.busy} onClick={() => gift('USDC', '250')}>Receive 250 USDC now</button>}
    {simulator.on && <p className="soft">This address is invented. Do not send anything to it.</p>}<Problem text={a.error} /></div></>
}

const STATE: Record<string, string> = { pending: 'On hold', completed: 'Completed', declined: 'Refused', cancelled: 'Cancelled', returned: 'Returned' }
function Payment({ id, me, go }: { id: string; me: any; go: Go }) {
  const { data } = useData<any>('customer', `/me/journal/${id}`), a = useAction(), [reason, setReason] = useState(''), [open, setOpen] = useState(false)
  if (!data) return <Head title="Payment" back={() => go('home')} />
  const o = data.operation, au = data.authorization, d = me.disputes.find((x: any) => x.operation_id === o.id)
  return (
    <>
      <Head title={o.title} back={() => go('home')} />
      <div className="pad">
        <p className="total n">{signed(o.amount, o.currency)} {o.currency}</p>
        <p>{o.type === 'transfer' && o.status === 'pending' ? 'Being sent' : STATE[o.status]}{o.note && `. ${o.note}`}</p>
        {au && <ol className="line">
          <li><b>{time(au.created_at)}, {day(au.created_at)}</b>{au.code === '00' ? <>The shop asked for <span className="n">{au.merchant_amount}</span></> : `Refused: ${au.reason.toLowerCase()}`}{au.rate && <small>Rate fixed at {(Number(au.rate) / 1e6).toFixed(4)} EUR for 1 USDC</small>}</li>
          {data.clearings.map((c: any) => <li key={c.id}><b>{time(c.created_at)}, {day(c.created_at)}</b>The shop took <span className="n">{money(c.amount)} EUR</span></li>)}
          {au.status === 'open' && <li className="soft">The shop will take the money in the next days. Until then it is on hold.</li>}
        </ol>}
        {d ? <p className={`verdict ${{ new: 'wait', sent: 'wait', won: 'good', lost: 'bad' }[d.status as string]}`}>{{ new: 'We have your report and will look at it soon.', sent: 'You have the money back while we argue with the shop.', won: 'Decided for you. The money stays with you.', lost: 'Decided for the shop.' }[d.status as string]} {d.status === 'lost' && d.note}</p>
          : o.type === 'card' && o.status === 'completed' && (open ? <form onSubmit={e => { e.preventDefault(); void a.run(() => send('customer', '/me/disputes', { operation: o.id, reason })) }}>
            <fieldset><legend>What happened?</legend>{REASONS.map(r => <label key={r} className="radio"><input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} />{r}</label>)}</fieldset><Problem text={a.error} /><button className="main" disabled={!reason || a.busy}>Report the payment</button></form>
            : <button className="link" onClick={() => setOpen(true)}>Something is wrong with this payment</button>)}
      </div>
    </>
  )
}

function You({ me, demo, leave, go }: { me: any; demo: Demo | null; leave: () => void; go: Go }) {
  const a = useAction()
  const statement = () => a.run(async () => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([await get('customer', '/me/statement')], { type: 'text/csv' }))
    link.download = 'statement.csv'
    link.click()
  })
  return <><Head title={me.name} /><div className="pad list"><button className="plain" onClick={() => go('add')}>Account details</button><button className="plain" onClick={statement}>Download a statement (CSV)</button><button className="plain" onClick={leave}>{demo ? 'Sign out and open a new account' : 'Sign out'}</button><Problem text={a.error} /></div></>
}

function Waiting({ me, leave, demo }: { me: any; leave: () => void; demo: Demo | null }) {
  const text = { review: ['We are checking your document', 'A person has to look at it. This page changes as soon as they are done.'], refused: ['We cannot open an account for you', 'This decision was made by our compliance team.'], frozen: ['Your account is frozen', 'Your money is safe. Write to support, and we will explain what is needed.'] }[me.status as string]!
  return <div className="pad waiting"><Waves /><h2>{text[0]}</h2><p>{text[1]}</p>{demo && me.status !== 'refused' && <p className="soft">You can decide it yourself: on the bank side, open Customers as “Compliance”.</p>}<button className="link" onClick={leave}>Sign out</button></div>
}

function Welcome({ demo, onIn }: { demo: Demo | null; onIn: () => void }) {
  const a = useAction(), [mode, setMode] = useState<'new' | 'old'>(demo ? 'new' : 'old'), [f, setF] = useState({ name: '', email: '', birth_date: '1995-06-15', country: 'LT', password: '', pin: '' })
  const field = (k: keyof typeof f, label: string, more: any = {}) => <label className="field">{label}<input value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })} required {...more} /></label>
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const r = await a.run(() => call('nobody', 'POST', mode === 'new' ? '/signup' : '/login', f))
    if (r) { setToken('customer', r.token); onIn() }
  }
  return (
    <>
      <div className="sea small"><Waves /><h2>{mode === 'new' ? 'Open an account' : 'Sign in'}</h2></div>
      <form className="pad" onSubmit={submit}>
        {mode === 'new' && <>{field('name', 'Full name, as in your passport', { autoComplete: 'name' })}{field('birth_date', 'Date of birth', { type: 'date' })}
          <label className="field">Country<select value={f.country} onChange={e => setF({ ...f, country: e.target.value })}>{Object.entries(COUNTRIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label></>}
        {field('email', 'Email', { type: 'email', autoComplete: 'email' })}{field('password', mode === 'new' ? 'Password, at least 10 characters' : 'Password', { type: 'password', autoComplete: mode === 'new' ? 'new-password' : 'current-password' })}
        {mode === 'new' && field('pin', 'PIN for payments, 6 digits', { type: 'password', inputMode: 'numeric', maxLength: 6, autoComplete: 'off' })}
        {demo && mode === 'new' && <p className="soft"><button type="button" className="link" onClick={() => setF({ ...f, name: 'Lukas Meyer', email: `lukas${Math.floor(Math.random() * 1e4)}@mail.example`, country: 'DE', password: 'example password', pin: DEMO_PIN })}>Fill in an example</button>. A name with “Review” in it goes to a person.</p>}
        <Problem text={a.error} />
        <button className="main" disabled={a.busy}>{mode === 'new' ? 'Open the account' : 'Sign in'}</button>
        <p>{demo ? <button type="button" className="link" onClick={async () => { await demo.customer(); onIn() }}>Go back to Marta</button> : <button type="button" className="link" onClick={() => { setMode(mode === 'new' ? 'old' : 'new'); a.clear() }}>{mode === 'new' ? 'I have an account' : 'Open an account'}</button>}</p>
      </form>
    </>
  )
}

export const Waves = () => <svg className="waves" viewBox="0 0 400 160" preserveAspectRatio="none" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <path key={i} d={`M0 ${30 + i * 17}C70 ${-8 + i * 20} 130 ${62 + i * 13} 205 ${32 + i * 16}S330 ${4 + i * 19} 400 ${40 + i * 14}`} />)}</svg>
