import { createHash, randomBytes } from 'node:crypto'
import { and, eq, gt, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/index.js'
import type { Config } from '../config.js'
import { errors, HttpError, json } from '../http.js'
import { customers, customerSessions } from './schema.js'

// No production transport is installed. Only a trusted adapter may receive
// the short-lived link, and only for an independently verified address.
export interface RecoveryDelivery {
  mode: 'test' | 'verified-email'
  deliver(email: string, link: string): Promise<void>
}

const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const requestBody = z.strictObject({ email: z.email().max(254) })
const invalid = () => new HttpError(400,'INVALID_RESET','This link is invalid, already used or expired. Request a new link.')

export function recoveryRoutes(app: FastifyInstance, db: Database, config: Config,
  delivery: RecoveryDelivery | undefined, password: z.ZodString, hash: (value:string)=>Promise<string>) {
  const tags = ['Customer']
  const provider = delivery?.mode === 'test' && (config.LC_DEPLOYMENT_PROFILE === 'production' ||
    config.RAILWAY_ENVIRONMENT_NAME || !['127.0.0.1','localhost'].includes(new URL(config.PUBLIC_ORIGIN).hostname))
    ? undefined : delivery
  const unavailable = () => new HttpError(503,'RECOVERY_DISABLED','Password recovery is currently unavailable. Contact the atelier for help.')

  app.get('/customer/recovery', {schema:{tags,response:{200:json(z.object({enabled:z.boolean()}))}}},
    async () => ({enabled:!!provider}))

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
