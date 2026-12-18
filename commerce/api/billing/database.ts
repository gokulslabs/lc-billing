import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Pool } from 'pg'

// The pilot is deliberately separate from both deployment migration chains.
export function pilotUrl(value = process.env.LC_PILOT_DATABASE_URL): string {
  const url = new URL(value || 'about:blank')
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    url.hostname !== '127.0.0.1' ||
    url.search ||
    url.hash ||
    !/^\/lc_pilot(_[a-z0-9]+)*_test$/.test(url.pathname)
  ) {
    throw new Error(
      'Set LC_PILOT_DATABASE_URL to a disposable 127.0.0.1/lc_pilot_test database without query parameters',
    )
  }
  return url.href
}

// Use the same ordered SQL and checksums for the local and Supabase installations.
export async function* migrationFiles() {
  for (const dir of ['api/db/migrations', 'pilot']) {
    const filenames = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
    for (const file of filenames) {
      const key = dir + '/' + file
      let sql = await readFile(resolve(key), 'utf8')
      // Drizzle qualified its foreign keys and enum types with the former schema.
      if (dir !== 'pilot') sql = sql.replaceAll('"public".', '"commerce".')
      const sha = createHash('sha256').update(sql).digest('hex')
      yield { key, sha, sql }
    }
  }
}

export async function installPilot(pool: Pool) {
  pilotUrl(pool.options.connectionString)
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query('select pg_advisory_xact_lock(727230031)')
    const {
      rows: [target],
    } = await client.query(`
      select current_database() as name, inet_server_addr() as host,
        to_regprocedure('public.shop_checkout_invoice(text,text,uuid,date,jsonb)') is not null as billing,
        to_regprocedure('public.shop_is_shared_lot(text)') is not null as lots`)
    if (
      target.name !== new URL(pilotUrl(pool.options.connectionString)).pathname.slice(1) ||
      target.host !== '127.0.0.1' ||
      !target.billing ||
      !target.lots
    )
      throw Error('Expected a local Billing test database')
    await client.query(`
      create schema if not exists commerce;
      revoke all on schema commerce from public, anon, authenticated, service_role;
      set local search_path = commerce;
      create table if not exists commerce.migrations (file text primary key, sha256 text not null);`)
    for await (const { key, sha, sql } of migrationFiles()) {
      const {
        rows: [ran],
      } = await client.query('select sha256 from commerce.migrations where file=$1', [key])
      if (ran && ran.sha256 !== sha) throw Error('Changed applied migration ' + key)
      if (ran) continue
      await client.query(sql)
      await client.query('insert into commerce.migrations values ($1,$2)', [key, sha])
    }
    await client.query('commit')
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release(true)
  }
}
