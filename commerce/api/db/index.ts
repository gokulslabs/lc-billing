import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool, type PoolConfig } from 'pg'
import { billingPostgres } from '../billing/supabase.js'
import { pilotUrl } from '../billing/database.js'

const pilots = new WeakSet<object>()
export const isPilot = (db: object) => pilots.has(db)

export function connect(databaseUrl: string, pilot = false) {
  return openPool({
    connectionString: pilot ? pilotUrl(databaseUrl) : databaseUrl,
    ...(pilot ? { options: '-c search_path=commerce -c role=lc_pilot_api' } : {}),
  }, pilot)
}

export function connectBilling(databaseUrl: string, ca?: string) {
  return openPool(billingPostgres(databaseUrl, ca), true)
}

function openPool(options: PoolConfig, pilot: boolean) {
  const pool = new Pool({
    ...options,
    max: 8,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
  })
  pool.on('connect', (client) => {
    // pg reports transport failures on the client as well as rejecting queries.
    // The pool's idle error listener is removed while a transaction owns the client.
    client.on('error', () => {})
  })
  const db = drizzle(pool)
  if (pilot) pilots.add(db)
  return { db, pool }
}

export type Database = ReturnType<typeof connect>['db']
