import { useState, type FormEvent, type ReactNode } from 'react'
import { call, day, money, send, setToken, signed, signedIn, time, useAction, useData } from './backend.ts'
import type { Demo } from './demo.ts'

type Role = 'support' | 'compliance' | 'finance'
const TABS: [string, string, Role[]][] = [['payments', 'Payments', ['support', 'compliance', 'finance']], ['books', 'Books', ['finance', 'compliance']], ['close', 'End of day', ['finance', 'compliance']], ['customers', 'Customers', ['support', 'compliance', 'finance']], ['disputes', 'Disputes', ['support', 'compliance', 'finance']], ['log', 'Log', ['support', 'compliance', 'finance']]]

export function Office({ demo, tick }: { demo: Demo | null; tick: (step: string) => void }) {
  const inside = signedIn('staff'), { data: me } = useData<{ name: string; role: Role }>('staff', inside ? '/staff/me' : null), [tab, setTab] = useState('payments')
  if (!inside) return <section className="pane office" aria-label="Back office"><SignIn /></section>
  if (!me) return <section className="pane office" aria-label="Back office" />
  const mine = TABS.filter(t => t[2].includes(me.role)), at = mine.some(t => t[0] === tab) ? tab : 'payments'
  return (
    <section className="pane office" aria-label="Back office">
      <div className="officehead">
        <h2>Inside the bank</h2>
        {demo ? <label>You work in <select value={me.role} onChange={e => void demo.role(e.target.value as Role)}><option value="finance">finance</option><option value="compliance">compliance</option><option value="support">support</option></select></label>
          : <button className="link" onClick={async () => { await send('staff', '/logout').catch(() => {}); setToken('staff', '') }}>{me.name}: sign out</button>}
      </div>
      <nav aria-label="Back office">{mine.map(([k, l]) => <button key={k} aria-current={at === k ? 'page' : undefined} onClick={() => setTab(k)}>{l}</button>)}</nav>
      {{ payments: <Payments />, books: <Books />, close: <Close role={me.role} onClose={() => tick('close')} />, customers: <Customers role={me.role} />, disputes: <Disputes role={me.role} />, log: <Log /> }[at]}
    </section>
  )
}
function SignIn() {
  const a = useAction(), [f, setF] = useState({ email: '', password: '' })
  const submit = async (e: FormEvent) => { e.preventDefault(); const r = await a.run(() => call('nobody', 'POST', '/login', { ...f, staff: true })); if (r) setToken('staff', r.token) }
  return <form className="narrow" onSubmit={submit}><h2>Back office</h2><label className="field">Email<input type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} required /></label><label className="field">Password<input type="password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} required /></label><Problem text={a.error} /><button className="main" disabled={a.busy}>Sign in</button></form>
}
const Problem = ({ text }: { text: string }) => (text ? <p className="problem" role="alert">{text}</p> : null)
const Sum = ({ v, c = 'EUR' }: { v: string; c?: string }) => <span className="n">{money(v, c)}</span>

// ---- payments ----
const STATUS: Record<string, [string, string]> = { open: ['wait', 'On hold'], closed: ['good', 'Taken'], declined: ['bad', 'Refused'], reversed: ['idle', 'Cancelled'], expired: ['idle', 'Expired'] }
function Payments() {
  const { data: list } = useData<any[]>('staff', '/staff/authorizations'), [picked, pick] = useState<string | null>(null)
  const id = (list?.some(a => a.id === picked) ? picked : null) ?? list?.[0]?.id, { data: a } = useData<any>('staff', id ? `/staff/authorizations/${id}` : null)
  if (!list) return null
  if (!list.length) return <p className="empty">No card payments yet.</p>
  return (
    <div className="split">
      <div className="ledgerlist" role="group" aria-label="Card payments">
        {list.map((x, i) => <button key={x.id} aria-pressed={x.id === id} onClick={() => pick(i ? x.id : null)}><span>{x.merchant || 'Unknown'}<small>{time(x.created_at)}, {day(x.created_at)}</small></span><span className="n">{money(x.amount)}<small className={STATUS[x.status][0]}>{STATUS[x.status][1]}</small></span></button>)}
      </div>
      {a && <div className="decision">
        <div className={`stamp ${a.code === '00' ? 'good' : 'bad'}`}><b>{a.code === '00' ? 'Approved' : 'Refused'}</b><span>Code {a.code}{a.stand_in ? '. Decided by the network while the bank was cut off' : `, in ${a.decision_ms < 1 ? 'under 1' : a.decision_ms} ms`}</span></div>
        <p className="what">{a.customer ?? 'Nobody'} at <b>{a.merchant || 'an unknown shop'}</b>, <Sum v={a.amount} /> EUR{a.merchant_amount && !a.merchant_amount.endsWith('EUR') && ` (${a.merchant_amount})`}</p>
        <table className="checks"><tbody>{a.checks.map((c: any) => <tr key={c.rule} className={c.ok ? '' : 'bad'}><td>{c.ok ? '✓' : '✕'}</td><td>{c.rule}</td><td className="n">{c.detail}</td></tr>)}</tbody></table>
        {a.source === 'USDC' && a.code === '00' && <p className="soft">Paid from USDC at {(Number(a.rate) / 1e6).toFixed(4)} EUR. The rate was fixed at this moment, so the customer never pays more because the shop is slow.</p>}
        <h3>What the ledger says</h3>
        {a.journal.length ? [...a.journal].reverse().map((j: any) => <Entry key={j.id} j={j} />) : <p className="soft">Nothing. A refused payment moves no money.</p>}
      </div>}
    </div>
  )
}
const NAMES: Record<string, string> = {
  'customers:available': 'Customers, free to spend', 'customers:held': 'Customers, on hold', 'transfers:outgoing': 'Transfers on the way', 'card:settlement': 'Owed to the card network', 'fx:position': 'Bought or sold USDC, open', 'income:fx': 'Income from conversion',
  'disputes:receivable': 'Claimed from the network', 'bank:safeguarding': 'Bank account for customer money', 'bank:operating': 'Bank account of the company', 'custody:usdc': 'USDC in custody', equity: 'Own funds',
}
const label = (account: string) => NAMES[account.replace(/^customer:.*:/, 'customers:')] ?? account
function Entry({ j }: { j: any }) {
  return <div className="entry"><p><b>{j.kind[0].toUpperCase() + j.kind.slice(1)}</b> {j.memo}<small>{time(j.at)}, {day(j.at)}</small></p><table><tbody>{j.lines.map((l: any, i: number) => <tr key={i}><td>{label(l.account)}</td><td className="n">{signed(l.amount, l.currency)} {l.currency}</td></tr>)}</tbody></table></div>
}

// ---- books ----
function Books() {
  const { data: b } = useData<any>('staff', '/staff/books')
  if (!b) return null
  const s = b.safeguarding.EUR, gap = BigInt(s.kept) - BigInt(s.owed)
  return (
    <>
      <div className="facts">
        <div><span>Customers can ask for</span><b><Sum v={s.owed} /></b><small>EUR</small></div>
        <div><span>Kept apart for them</span><b><Sum v={s.kept} /></b><small>EUR</small></div>
        <div className={gap === 0n ? 'good' : 'wait'}><span>{gap === 0n ? 'Equal to the cent' : 'To move at the end of the day'}</span><b>{gap === 0n ? '✓' : <Sum v={gap.toString()} />}</b><small>{gap === 0n ? 'since the last close' : 'EUR'}</small></div>
      </div>
      <table className="full"><thead><tr><th>Account</th><th className="r">Balance</th></tr></thead>
        <tbody>{b.accounts.filter((a: any) => a.amount !== '0').map((a: any) => <tr key={a.account + a.currency}><td>{label(a.account)}</td><td className="r n">{signed(a.amount, a.currency)} {a.currency}</td></tr>)}</tbody>
        <tfoot>{['EUR', 'USDC'].map(c => <tr key={c}><td>All accounts together, {c}</td><td className="r n">{money(b.total[c], c)}</td></tr>)}</tfoot></table>
      <p className="soft">Plus is what the bank owes, minus is what it has. The sum is always zero: the database refuses anything else.</p>
      <h3>Last entries</h3>
      {b.journal.slice(0, 12).map((j: any) => <Entry key={j.id} j={j} />)}
    </>
  )
}
function Close({ role, onClose }: { role: Role; onClose: () => void }) {
  const { data: b } = useData<any>('staff', '/staff/books'), a = useAction()
  if (!b) return null
  return (
    <>
      <p>Closing the day compares every card payment with the file of the card network, pays the network, sells the USDC that customers have spent, and moves money so that customer funds are kept apart to the cent.</p>
      <button className="main" disabled={a.busy || role !== 'finance'} onClick={() => a.run(async () => { await send('staff', '/staff/close'); onClose() })}>Close the day</button>{role !== 'finance' && <p className="soft">Only finance can do this.</p>}
      <Problem text={a.error} />
      {b.closes.map((c: any, i: number) => {
        const r = c.report, note = (text: ReactNode, v: string, cur = 'EUR') => <tr><td>{text}</td><td className="r n">{money(v, cur)} {cur}</td></tr>
        return <details className="closing" key={c.id} open={i === 0}><summary><b className={c.ok ? 'good' : 'bad'}>{c.ok ? 'No differences' : 'Needs a person'}</b> {day(c.at)}, {time(c.at)}</summary>
          <table className="full"><tbody>
            <tr><td>Card payments that match the file</td><td className="r n">{r.matched}</td></tr>
            {note('Paid to the card network', r.paid)}
            {r.fx.usdc !== '0' && note(r.fx.usdc.startsWith('-') ? 'USDC bought at the market rate' : 'USDC sold at the market rate', r.fx.usdc.replace('-', ''), 'USDC')}
            {r.fx.income !== '0' && note('Income from conversion', r.fx.income)}
            {note('Customers can ask for', r.owed)}{note('Kept apart for them', r.kept)}
          </tbody></table>
          {r.missing.map((x: any) => <p key={x.id} className="verdict bad">{x.merchant} took <Sum v={x.amount} /> EUR, but we never got the message. {x.booked ? 'Booked by hand.' : role === 'finance' && <button className="link" onClick={() => a.run(() => send('staff', `/staff/closes/${c.id}/book`, { item: x.id }))}>Book it now</button>}</p>)}
          {r.different.map((x: any) => <p key={x.id} className="verdict bad">{x.merchant}: we have <Sum v={x.ours} />, the network has <Sum v={x.theirs} />.</p>)}
        </details>
      })}
    </>
  )
}

// ---- people ----
const PERSON: Record<string, [string, string]> = { active: ['good', 'Active'], review: ['wait', 'Waiting for a check'], frozen: ['bad', 'Frozen'], refused: ['idle', 'Refused'] }
function Customers({ role }: { role: Role }) {
  const { data: list } = useData<any[]>('staff', '/staff/customers'), [id, setId] = useState<string | null>(null)
  if (id) return <Person id={id} role={role} back={() => setId(null)} />
  return <table className="full rows"><thead><tr><th>Name</th><th>Country</th><th>Status</th></tr></thead><tbody>{list?.map(c => <tr key={c.id}><td><button className="link" onClick={() => setId(c.id)}>{c.name}</button></td><td>{c.country}</td><td className={PERSON[c.status][0]}>{PERSON[c.status][1]}</td></tr>)}</tbody></table>
}
function Person({ id, role, back }: { id: string; role: Role; back: () => void }) {
  const { data } = useData<any>('staff', `/staff/customers/${id}`), a = useAction(), [note, setNote] = useState('')
  if (!data) return null
  const c = data.customer, moves: [string, string][] = c.status === 'active' ? [['frozen', 'Freeze']] : c.status === 'frozen' ? [['active', 'Unfreeze']] : c.status === 'review' ? [['active', 'Open the account'], ['refused', 'Refuse']] : []
  const allowed = role === 'compliance' || (role === 'support' && c.status === 'active')
  return (
    <>
      <button className="link" onClick={back}>All customers</button>
      <h3>{c.name} <span className={PERSON[c.status][0]}>{PERSON[c.status][1]}</span></h3>
      <p>{c.status_note}. Born {c.birth_date}, {c.country}, {c.email}</p>
      {data.balances.length > 0 && <table className="full"><tbody>{data.balances.filter((l: any) => l.amount !== '0').map((l: any) => <tr key={l.account + l.currency}><td>{l.account.endsWith('held') ? 'On hold' : 'Free to spend'}</td><td className="r n">{money(l.amount, l.currency)} {l.currency}</td></tr>)}</tbody></table>}
      {moves.length > 0 && (allowed ? <form className="reason" onSubmit={e => e.preventDefault()}><label className="field">Reason, for the log<input value={note} onChange={e => setNote(e.target.value)} /></label>{moves.map(([to, l]) => <button key={to} className={to === 'active' ? 'main' : 'plain'} disabled={a.busy || !note.trim()} onClick={() => a.run(async () => { await send('staff', `/staff/customers/${id}/status`, { status: to, note }); setNote('') })}>{l}</button>)}</form> : <p className="soft">Only compliance can change this status.</p>)}
      <Problem text={a.error} />
      <h3>Log</h3><Lines rows={data.audit} />
    </>
  )
}
const DISPUTE: Record<string, [string, string]> = { new: ['wait', 'New'], sent: ['wait', 'At the network'], won: ['good', 'Won'], lost: ['bad', 'Lost'] }
function Disputes({ role }: { role: Role }) {
  const { data: list } = useData<any[]>('staff', '/staff/disputes'), a = useAction(), [notes, setNotes] = useState<Record<string, string>>({})
  if (!list) return null
  if (!list.length) return <p className="empty">No disputes. On the phone, open a completed card payment and press “Something is wrong with this payment”.</p>
  return <>{role !== 'compliance' && <p className="soft">Only compliance can decide disputes.</p>}<Problem text={a.error} />{list.map(d => {
    const next: [string, string][] = d.status === 'new' ? [['sent', 'Give the money back and claim it'], ['lost', 'Refuse']] : d.status === 'sent' ? [['won', 'The network paid'], ['lost', 'The shop was right']] : []
    return <div className="entry" key={d.id}><p><b>{d.merchant}, <Sum v={d.amount} /> EUR</b> <span className={DISPUTE[d.status][0]}>{DISPUTE[d.status][1]}</span><small>{d.customer}: {d.reason}{d.note && `. ${d.note}`}</small></p>
      {role === 'compliance' && next.length > 0 && <form className="reason" onSubmit={e => e.preventDefault()}><label className="field">Reason, the customer sees it<input value={notes[d.id] ?? ''} onChange={e => setNotes({ ...notes, [d.id]: e.target.value })} /></label>{next.map(([to, l], i) => <button key={to} className={i ? 'plain' : 'main'} disabled={a.busy || !notes[d.id]?.trim()} onClick={() => a.run(async () => { await send('staff', `/staff/disputes/${d.id}/status`, { status: to, note: notes[d.id] }); setNotes({ ...notes, [d.id]: '' }) })}>{l}</button>)}</form>}</div>
  })}</>
}
const Lines = ({ rows }: { rows: any[] }) => <table className="full"><tbody>{rows.map(r => <tr key={r.id}><td className="n soft">{time(r.at)}<small>{day(r.at)}</small></td><td>{r.action}{r.note && <small>{r.note}</small>}</td><td>{r.actor}</td></tr>)}</tbody></table>
function Log() {
  const { data } = useData<any[]>('staff', '/staff/audit')
  return <><p className="soft">Nobody can change or delete a line here, not even an administrator of the application.</p>{data && <Lines rows={data} />}</>
}
