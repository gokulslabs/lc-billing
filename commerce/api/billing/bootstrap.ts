import { readdir, readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { pilotUrl } from './database.js'

// Build synthetic retail tables once. Never reset, drop or seed an existing database.
const pool = new Pool({ connectionString: pilotUrl(), max: 1 })
try {
  const {
    rows: [info],
  } = await pool.query(`
    select inet_server_addr() as host, current_database() as name,
      exists(select 1 from pg_tables where schemaname not in ('pg_catalog','information_schema')) as populated`)
  if (info.populated || info.host !== '127.0.0.1' || info.name !== new URL(pilotUrl()).pathname.slice(1)) {
    throw Error('Use an empty local test database')
  }
  for (const role of ['anon', 'authenticated', 'service_role', 'lc_pilot_api']) {
    if (!(await pool.query('select 1 from pg_roles where rolname=$1', [role])).rowCount) {
      await pool.query('create role ' + role + ' nologin')
    }
  }
  await pool.query(`
    create schema auth;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  `)
  const root = '../drizzle/migrations'
  for (const file of (await readdir(root)).filter((f) => f.endsWith('.sql')).sort()) {
    await pool.query(await readFile(root + '/' + file, 'utf8'))
  }
  console.log('Synthetic Billing database ready')
} finally {
  await pool.end()
}
