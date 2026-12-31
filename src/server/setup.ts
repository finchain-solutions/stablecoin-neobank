import { hashSecret, newId } from '../core/crypto.ts'
import { createSimulator } from '../simulator.ts'
import { env, openStore } from './config.ts'

/** Creates one person per back-office role and books the company's own funds. Run once. */
const password = env('STAFF_PASSWORD')
if (password.length < 12) throw new Error('STAFF_PASSWORD needs at least 12 characters')
const { store, close } = await openStore()
if ((await store.find('staff', {}, { limit: 1 })).length) console.log('Already set up.')
else {
  for (const role of ['support', 'compliance', 'finance'] as const) {
    const row = { id: newId(), email: `${role}@bank.example`, name: role[0].toUpperCase() + role.slice(1), role, password_hash: await hashSecret(password) }
    await store.tx(t => t.insert('staff', row))
    console.log(`Back office: ${row.email}`)
  }
  await createSimulator(store, { network: '-', bank: '-' }).capital()
}
await close()
