import { useEffect, useState } from 'react'
import { get, send, signedIn, simulator, useAction, useData } from './backend.ts'

interface World {
  today: string; network_down: boolean; lose_next: boolean; bank: string
  shops: { id: string; label: string; hint: string; price: string }[]
  purchases: { id: string; merchant: string; mcc: string; hold: string; state: 'held' | 'taken' | 'refunded' | 'closed' }[]
}
/** Null while the simulator is switched off: then this pane is not shown at all. */
export function useWorld(): World | null {
  const [on, setOn] = useState(__DEMO__)
  useEffect(() => { if (!__DEMO__) get('nobody', '/simulator').then(() => { simulator.on = true; setOn(true) }, () => {}) }, [])
  return useData<World>('nobody', on ? '/simulator' : null).data
}

const STEPS = [
  ['coffee', 'Buy a coffee', 'A hold on the phone, a decision at the bank'],
  ['fuel', 'Fill up at the pump', 'Euros are not enough, so the card takes USDC'],
  ['frozen', 'Freeze the card and pay', 'The bank says which rule refused it'],
  ['down', 'Cut off the bank and buy a coffee', 'The card network decides for it'],
  ['night', 'Let the night pass', 'Shops take the money, unused holds return'],
  ['close', 'Close the day', 'At the bank, under “End of day”'],
] as const
export function Tour({ done }: { done: string[] }) {
  const next = STEPS.find(s => !done.includes(s[0]))?.[0]
  return <ol className="tour" aria-label="Try this">{STEPS.map(([id, title, text]) => <li key={id} className={done.includes(id) ? 'done' : id === next ? 'next' : ''}><b>{title}</b><small>{text}</small></li>)}</ol>
}

export function Outside({ world, tick }: { world: World; tick: (step: string) => void }) {
  const a = useAction(), [last, setLast] = useState<{ ok: boolean; text: string } | null>(null)
  const me = useData<any>('customer', signedIn('customer') ? '/me/overview' : null).data
  const card = me?.card, later = world.purchases.filter(p => p.state === 'held' || p.state === 'taken').slice(0, 4)
  const pay = (shop: World['shops'][number]) => a.run(async () => {
    setLast(null)
    const r = await send('nobody', '/simulator/pay', { shop: shop.id, card: card.id })
    setLast({ ok: r.approved, text: r.approved ? `${shop.label}: approved` : `${shop.label}: refused. ${r.reason}` })
    if (world.network_down) tick('down')
    else if (card.status === 'frozen') tick('frozen')
    else tick(shop.id)
  })
  const settings = (b: object) => a.run(() => send('nobody', '/simulator/settings', b))
  const act = (path: string, id: string) => a.run(async () => {
    setLast(null)
    const r = await send('nobody', `/simulator/${path}`, { id })
    if (r.approved === false) setLast({ ok: false, text: `Refused. ${r.reason}` })
  })
  return (
    <section className="pane outside" aria-label="The world outside the bank">
      <h2>{me ? `Pay with ${me.name.split(' ')[0]}’s card` : 'Pay in a shop'}</h2>
      {!card && <p className="soft">{me ? 'There is no card yet. Order one on the phone.' : 'Nobody is signed in on the phone.'}</p>}
      <div className="shops">
        {world.shops.map(s => (
          <button key={s.id} disabled={!card || a.busy} onClick={() => pay(s)}><span>{s.label}<b className="n">{s.price}</b></span><small>{s.hint}</small></button>
        ))}
      </div>
      <p className={`result ${last ? (last.ok ? 'good' : 'bad') : ''}`} role="status">{a.error || last?.text || ' '}</p>

      {later.length > 0 && <details className="recent">
        <summary>What shops can do next</summary>
        <ul>{later.map(p => (
          <li key={p.id}><span>{p.merchant} <b className="n">{p.hold}</b></span>
            <span className="acts">{p.state === 'held' && p.mcc === '7011' && <button className="link" onClick={() => act('increment', p.id)}>Double the stay</button>}
              {p.state === 'held' ? <button className="link" onClick={() => act('cancel', p.id)}>Cancel</button> : <button className="link" onClick={() => act('refund', p.id)}>Refund</button>}</span></li>
        ))}</ul>
      </details>}

      <h2>Time and trouble</h2>
      <button className="night" disabled={a.busy} onClick={() => a.run(async () => { await send('nobody', '/simulator/night'); tick('night'); setLast({ ok: true, text: 'A new day. The shops have taken their money.' }) })}>Let the night pass</button>
      <label className="toggle"><input type="checkbox" checked={world.network_down} onChange={e => settings({ network_down: e.target.checked })} /><span>Cut the bank off from the card network</span></label>
      <label className="toggle"><input type="checkbox" checked={world.lose_next} onChange={e => settings({ lose_next: e.target.checked })} /><span>Lose the next message about taken money</span></label>
      <label className="toggle"><input type="checkbox" checked={world.bank === 'answer_lost'} onChange={e => settings({ bank: e.target.checked ? 'answer_lost' : 'none' })} /><span>Lose the answers to bank transfers</span></label>
    </section>
  )
}
