import type { PoolConfig } from 'pg'

// Billing's existing project. The database connection and staff Auth must agree.
export const project = 'anugsuqvsnwdlsocpkil'
export const authOrigin = 'https://' + project + '.supabase.co'

// Use a dedicated session login with permission to SET ROLE lc_pilot_api.
// Do not pass a raw connection string to pg, where options could override TLS.
export function billingPostgres(value: string, ca?: string): PoolConfig {
  const error = new Error('Expected the dedicated Billing Supabase database connection')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw error
  }
  const direct = url.hostname === 'db.' + project + '.supabase.co' && url.username === 'lc_billing_store'
  const session = /^aws-\d+-ap-south-1\.pooler\.supabase\.com$/.test(url.hostname) &&
    url.username === 'lc_billing_store.' + project
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || (!direct && !session) ||
      (url.port && url.port !== '5432') || url.pathname !== '/postgres' ||
      url.search || url.hash || !url.password || url.password.startsWith('sbp_')) throw error
  return {
    host: url.hostname, port: 5432, user: url.username, password: decodeURIComponent(url.password),
    database: 'postgres', ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) },
    async onConnect(client) {
      await client.query('set role lc_pilot_api; set search_path = commerce; set statement_timeout = 5000')
    },
  }
}
