import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import { closeDay } from '../services/finance.ts'
import { dispatchTransfers } from '../services/money.ts'
import { expireHolds } from '../services/network.ts'
import { createSimulator } from '../simulator.ts'
import { env, openStore } from './config.ts'

// There are no adapters for real partners in this repository, so the server always runs against the simulated ones.
const { store, close } = await openStore()
const sim = createSimulator(store, { network: env('NETWORK_KEY'), bank: env('BANK_KEY') })
const { app, api } = sim

const web = new Hono()
web.use(secureHeaders({
  contentSecurityPolicy: { defaultSrc: ["'none'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'"], baseUri: ["'none'"], formAction: ["'none'"], frameAncestors: ["'none'"] },
  referrerPolicy: 'no-referrer',
}))
if (process.env.SIMULATOR === 'on') {
  console.warn('SIMULATOR=on: anyone who can reach this address can make payments. For demonstrations only.')
  web.route('/api/simulator', sim.http)
}
web.route('/api', api)
web.use(serveStatic({ root: './dist' }))

/** Repeats a job with a pause between runs. One failure never stops the next run. */
let stopping = false
const every = (ms: number, name: string, job: () => Promise<unknown>) => {
  const run = async () => {
    try { await job() } catch (e) { console.error(`job ${name}:`, (e as Error).message) }
    if (!stopping) setTimeout(run, ms).unref()
  }
  void run()
}
every(2_000, 'transfers', () => dispatchTransfers(app))
every(600_000, 'holds', () => expireHolds(app))
every(600_000, 'close', async () => {
  const today = app.now().toISOString().slice(0, 10), [last] = await store.find('closes', {}, { limit: 1 })
  if (last && last.at.toISOString().slice(0, 10) !== today) await closeDay(app, 'system')
})

const port = Number(process.env.PORT ?? 8080)
const server = serve({ fetch: web.fetch, port }, () => console.log(`Listening on http://localhost:${port}`))
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  stopping = true
  server.close(async () => { await close(); process.exit(0) })
})
