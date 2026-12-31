import { postgresStore } from '../store/postgres.ts'
import type { Store } from '../store/types.ts'
import { pgDriver } from './pg.ts'

export function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`Set ${name}. See .env.example`)
  return v
}
export async function openStore(): Promise<{ store: Store; close(): Promise<void> }> {
  const db = pgDriver(env('DATABASE_URL'))
  // Off when the application's database user does not own the tables. See SECURITY.md.
  return { store: await postgresStore(db, { migrate: process.env.MIGRATE !== 'off' }), close: () => db.close() }
}
