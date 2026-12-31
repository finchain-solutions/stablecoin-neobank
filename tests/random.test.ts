import { describe, expect, it } from 'vitest'
import { expireHolds, receive, type NetworkMessage } from '../src/services/network.ts'
import { closeDay } from '../src/services/finance.ts'
import { COFFEE, STORES, world } from './world.ts'

/** The same seed always gives the same story, so that a failure can be repeated. */
function random(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 }
}

/** Purchases, extra nights, cancellations, takings and refunds in any order, some of them twice. */
describe.each(STORES)('any order of messages on %s', kind => {
  it.each(kind === 'memory' ? Array.from({ length: 60 }, (_, i) => i + 1) : [1, 2, 3])('story %i keeps the books right', async seed => {
    const r = random(seed), pick = <T>(a: T[]) => a[Math.floor(r() * a.length)], w = await world(kind)
    const people = [await w.withCard({ eur: '400.00', usdc: '300' }, 'Anna First'), await w.withCard({ usdc: '900' }, 'Boris Second')]
    const sent: NetworkMessage[] = [], auths: string[] = []
    for (let i = 0; i < 80; i++) {
      const token = pick(people).token, amount = BigInt(1 + Math.floor(r() * 9000)), id = `M${i}`, auth = pick(auths) ?? 'NONE'
      const shop = { ...COFFEE, card: token, mcc: '5814' }
      const m = pick<() => NetworkMessage>([
        () => ({ type: 'authorization', id, amount, ...shop, merchant_amount: '' }), () => ({ type: 'authorization', id, amount, ...shop, merchant_amount: '' }),
        () => ({ type: 'advice', approved: r() < 0.7, id, amount, ...shop, merchant_amount: '' }),
        () => ({ type: 'increment', id: auth, amount }), () => ({ type: 'reversal', id: auth, amount: r() < 0.5 ? 0n : amount }),
        () => ({ type: 'clearing', kind: 'purchase', id, authorization: auth, amount, final: r() < 0.5, ...shop }), () => ({ type: 'clearing', kind: 'purchase', id, authorization: auth, amount, final: true, ...shop }),
        () => ({ type: 'clearing', kind: 'refund', id, authorization: null, amount, final: true, ...shop }), () => pick(sent.length ? sent : [{ type: 'reversal', id: 'EARLY', amount: 0n }]),
      ])()
      if (m.type === 'authorization' || m.type === 'advice') auths.push(m.id)
      sent.push(m)
      w.rate.value = 850_000n + BigInt(Math.floor(r() * 150_000))
      await receive(w.app, m)
      if (r() < 0.05) { w.pass(8 * 86_400_000); await expireHolds(w.app) }
      if (r() < 0.05) {
        const { report } = await closeDay(w.app, 'system')
        expect(report.kept).toBe(report.owed)
        expect(await w.store.balance('fx:position', 'USDC')).toBe(0n)
      }
    }
    await w.invariants(people[0].id, people[1].id)
  })
})
