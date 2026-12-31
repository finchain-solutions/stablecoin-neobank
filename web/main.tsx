import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Demo } from './demo.ts'
import { Office } from './office.tsx'
import { Outside, Tour, useWorld } from './outside.tsx'
import { Phone } from './phone.tsx'
import './styles.css'

const PANES = [['outside', 'Shops'], ['phone', 'Customer'], ['office', 'Bank']] as const

function App({ demo }: { demo: Demo | null }) {
  const world = useWorld(), [pane, setPane] = useState<string>('phone'), [done, setDone] = useState<string[]>([])
  const tick = (step: string) => setDone(d => (d.includes(step) ? d : [...d, step]))
  // Without the simulator customers and staff never share a page: the back office is at #/staff.
  const [staff, setStaff] = useState(location.hash === '#/staff')
  useEffect(() => { const f = () => setStaff(location.hash === '#/staff'); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  return (
    <>
      <header className="top">
        <a className="brand" href="#/" aria-label="Tidemark"><svg viewBox="0 0 28 28" aria-hidden="true"><path d="M3 11c3.7-3.7 7.3-3.7 11 0s7.3 3.7 11 0M3 18c3.7-3.7 7.3-3.7 11 0s7.3 3.7 11 0" /></svg>Tidemark</a>
        <p>{demo ? 'A digital bank whose card spends euros or USDC. Everything runs in this tab, and no real money moves.' : world ? 'A digital bank, run against simulated partners' : ''}</p>
        <a className="source" href="https://github.com/finchain-solutions/stablecoin-neobank">Source code</a>
      </header>
      {world && <Tour done={done} />}
      {world && <div className="switch" role="group" aria-label="View">
        {PANES.map(([id, label]) => <button key={id} aria-pressed={pane === id} onClick={() => setPane(id)}>{label}</button>)}
      </div>}
      <main className={world ? `stage show-${pane}` : 'stage one'}>
        {world && <Outside world={world} tick={tick} />}
        {(world || !staff) && <Phone demo={demo} />}
        {(world || staff) && <Office demo={demo} tick={tick} />}
      </main>
      <footer>
        <p>Tidemark is an invented bank. The people, shops and rates are examples. Built by <a href="https://finchain-solutions.com/en/">FinChain Solutions</a>: payments, cards, stablecoins, ledgers. <a href="https://finchain-solutions.com/en/contact/">Tell us what you are building</a></p>
      </footer>
    </>
  )
}

function Start() {
  const [demo, setDemo] = useState<Demo | null>(null), [error, setError] = useState(false)
  useEffect(() => { void import('./demo.ts').then(d => d.startDemo()).then(setDemo, e => { console.error(e); setError(true) }) }, [])
  if (error) return <p className="boot">The demo could not start. Reload the page, or open it in a current version of Chrome, Edge, Firefox or Safari.</p>
  return demo ? <App demo={demo} /> : <p className="boot">Opening the bank…</p>
}
// StrictMode would start the demo bank twice.
createRoot(document.getElementById('root')!).render(__DEMO__ ? <Start /> : <StrictMode><App demo={null} /></StrictMode>)
