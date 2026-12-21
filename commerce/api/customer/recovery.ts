import { createHash, randomBytes } from 'node:crypto'
import { and, eq, gt, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/index.js'
import type { Config } from '../config.js'
import { errors, HttpError, json } from '../http.js'
import { customers, customerSessions } from './schema.js'

// Only a trusted adapter may receive
// the short-lived link, and only for an independently verified address.
export interface RecoveryDelivery {
  mode: 'test' | 'verified-email'
  verifyAddress?(email: string, code: string): Promise<void>
  deliver(email: string, link: string): Promise<void>
}

const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const requestBody = z.strictObject({ email: z.email().max(254) })
const invalid = () => new HttpError(400,'INVALID_RESET','This link is invalid, already used or expired. Request a new link.')

export function recoveryRoutes(app: FastifyInstance, db: Database, config: Config,
  delivery: RecoveryDelivery | undefined, password: z.ZodString, hash: (value:string)=>Promise<string>,
  requireCustomer: (request: FastifyRequest) => Promise<{id: string; email: string}>) {
  const tags = ['Customer']
  const provider = delivery?.mode === 'test' && (config.LC_DEPLOYMENT_PROFILE === 'production' ||
    config.RAILWAY_ENVIRONMENT_NAME || !['127.0.0.1','localhost'].includes(new URL(config.PUBLIC_ORIGIN).hostname))
    ? undefined : delivery
  const unavailable = () => new HttpError(503,'RECOVERY_DISABLED','Password recovery is currently unavailable. Contact the atelier for help.')

  app.get('/customer/recovery', {schema:{tags,response:{200:json(z.object({enabled:z.boolean()}))}}},
    async () => ({enabled:!!provider}))

  // Only unverified accounts can hold a verification challenge. Clear it atomically
  // before allowing the same columns to store a password reset.
  app.get('/customer/email-verification', async request => {
    const user = await requireCustomer(request)
    const [row] = await db.select({ verified: customers.emailVerifiedAt }).from(customers).where(eq(customers.id, user.id))
    return { enabled: !!provider?.verifyAddress, verified: !!row?.verified }
  })
  const challenge = z.strictObject({ code: z.string().regex(/^[a-f0-9]{12}$/).optional() })
  app.post<{ Body: z.infer<typeof challenge> }>('/customer/email-verification', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    schema: { tags, body: json(challenge) },
  }, async (request, reply) => {
    const user = await requireCustomer(request)
    if (!provider?.verifyAddress) throw unavailable()
    const eligible = and(eq(customers.id, user.id), eq(customers.email, user.email),
      isNull(customers.closedAt), isNull(customers.emailVerifiedAt))
    const fingerprint = (code: string) => digest('verify:' + user.id + ':' + code)
    if (request.body.code) {
      const [changed] = await db.update(customers).set({
        emailVerifiedAt: sql`clock_timestamp()`, resetDigest: null, resetExpiresAt: null,
      }).where(and(eligible, eq(customers.resetDigest, fingerprint(request.body.code)),
        gt(customers.resetExpiresAt, sql`clock_timestamp()`))).returning({ id: customers.id })
      if (!changed) throw new HttpError(400, 'INVALID_CODE', 'Check your code or request a new one.')
      return reply.code(204).send()
    }
    const code = randomBytes(6).toString('hex')
    const resetDigest = fingerprint(code)
    const [row] = await db.update(customers).set({
      resetDigest, resetExpiresAt: sql`clock_timestamp() + interval '15 minutes'`,
    }).where(and(eligible, or(isNull(customers.resetExpiresAt),
      sql`${customers.resetExpiresAt} <= clock_timestamp() + interval '14 minutes'`))).returning({ id: customers.id })
    if (!row) throw new HttpError(409, 'CODE_PENDING', 'Check your inbox or wait one minute before trying again.')
    try {
      await provider.verifyAddress(user.email, code)
    } catch {
      await db.update(customers).set({ resetDigest: null, resetExpiresAt: null })
        .where(and(eligible, eq(customers.resetDigest, resetDigest)))
      throw unavailable()
    }
    return reply.code(204).send()
  })

  async function issue(email:string, transport:RecoveryDelivery) {
    const token = randomBytes(32).toString('base64url')
    const resetDigest = digest(token)
    // One active link per customer. Enforce a one-minute resend cooldown
    // across IPs with a conditional row update.
    const [account] = await db.update(customers).set({
      resetDigest, resetExpiresAt: sql`clock_timestamp() + interval '15 minutes'`,
    }).where(and(eq(customers.email,email),isNull(customers.closedAt),isNotNull(customers.emailVerifiedAt),
      or(isNull(customers.resetExpiresAt),sql`${customers.resetExpiresAt} <= clock_timestamp() + interval '14 minutes'`)))
      .returning({email:customers.email})
    if (!account) return
    try {
      await transport.deliver(account.email, config.PUBLIC_ORIGIN + '/account/reset#' + token)
    } catch {
      await db.update(customers).set({resetDigest:null,resetExpiresAt:null}).where(eq(customers.resetDigest,resetDigest))
      throw new Error('Recovery delivery failed')
    }
  }

  app.post<{Body:z.infer<typeof requestBody>}>('/customer/recovery', {
    config:{rateLimit:{max:5,timeWindow:'15 minutes'}},
    schema:{tags,body:json(requestBody),response:{202:json(z.object({accepted:z.boolean()})),...errors(400,429,503)}},
  },async (request, reply)=>{
    if (!provider) throw unavailable()
    // Do not expose account presence or delivery timing through the response.
    void issue(request.body.email.toLowerCase(),provider)
      .catch(()=>request.log.warn('Customer recovery delivery unavailable'))
    request.log.info('Customer recovery requested')
    return reply.code(202).send({accepted:true})
  })

  const reset = z.strictObject({token:z.string().regex(/^[\w-]{43}$/),password})
  app.post<{Body:z.infer<typeof reset>}>('/customer/reset',{
    config:{rateLimit:{max:8,timeWindow:'15 minutes'}},
    schema:{tags,body:json(reset),response:{204:{type:'null'},...errors(400,429,503)}},
  },async (request,reply)=>{
    if (!provider) throw unavailable()
    const match = and(eq(customers.resetDigest,digest(request.body.token)),isNull(customers.closedAt),
      isNotNull(customers.emailVerifiedAt),gt(customers.resetExpiresAt,sql`clock_timestamp()`))
    const [eligible] = await db.select({id:customers.id}).from(customers).where(match)
    if (!eligible) {
      request.log.info('Customer recovery rejected')
      throw invalid()
    }
    const passwordHash = await hash(request.body.password)
    await db.transaction(async tx=>{
      const [changed] = await tx.update(customers).set({passwordHash,resetDigest:null,resetExpiresAt:null})
        .where(and(eq(customers.id,eligible.id),match)).returning({id:customers.id})
      if (!changed) throw invalid()
      await tx.delete(customerSessions).where(eq(customerSessions.customerId,changed.id))
    })
    request.log.info('Customer password reset and sessions revoked')
    return reply.code(204).send()
  })
}
