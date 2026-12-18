import { authOrigin, project } from './supabase.js'
import { sql } from 'drizzle-orm'
import type { FastifyRequest } from 'fastify'
import type { Database } from '../db/index.js'
import { HttpError, uuid } from '../http.js'

// Resolve the existing Billing bearer token at the trusted Auth service.
// Tests substitute a synthetic verifier, never a request-supplied user ID.
export type VerifySession = (token: string) => Promise<string | null>
export function localAuth(origin?: string, key?: string): VerifySession {
  if (!origin || !key || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
    throw Error('Supply the local LC_PILOT_AUTH_ORIGIN and LC_PILOT_AUTH_KEY')
  }
  return sessionVerifier(origin, key)
}

export function billingAuth(env: NodeJS.ProcessEnv): VerifySession {
  if (env.SUPABASE_URL !== authOrigin || env.SUPABASE_PROJECT_ID !== project || !env.SUPABASE_PUBLISHABLE_KEY)
    throw Error('Expected Billing Supabase Auth configuration')
  return sessionVerifier(authOrigin, env.SUPABASE_PUBLISHABLE_KEY)
}

function sessionVerifier(origin: string, key: string): VerifySession {
  return async (token) => {
    const result = await fetch(origin + '/auth/v1/user', {
      headers: { apikey: key, Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    })
    if (!result.ok) return null
    return ((await result.json()) as { id?: string }).id ?? null
  }
}

export async function billingStaff(
  request: FastifyRequest,
  db: Database,
  verify: VerifySession,
  write: boolean,
) {
  const bearer = request.headers.authorization?.match(/^Bearer (\S+)$/)?.[1]
  const id = bearer && (await verify(bearer))
  if (!uuid.safeParse(id).success) throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to Billing')
  const {
    rows: [actor],
  } = await db.execute<{ id: string; email: string; role: 'inventory' | 'admin' | 'viewer' }>(
    sql`select * from billing_actor(${id}::uuid)`,
  )
  if (!actor || (write && actor.role === 'viewer'))
    throw new HttpError(403, 'FORBIDDEN', 'Online store access required')
  return actor
}
