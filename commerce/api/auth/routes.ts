import { billingStaff, type VerifySession } from '../billing/session.js'
import { randomBytes } from 'node:crypto'
import { and, asc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Config } from '../config.js'
import { operationsAudit } from '../operations/schema.js'
import type { Transaction } from '../customer/routes.js'
import type { Database } from '../db/index.js'
import { errors, HttpError, json, uuid } from '../http.js'
import { verifyPassword } from './password.js'
import { staffChallenges, staffFactors, staffSessions, staffUsers } from './schema.js'

import { digest, unseal, verifiedStep } from './totp.js'

const sessionSeconds = 8 * 60 * 60

const login = z.object({ email: z.email().max(254), password: z.string().min(1).max(128) }).strict()
const staff = z.object({ id: uuid, email: z.email(), role: z.enum(['admin', 'inventory', 'viewer']) })
export const staffSecurity = [{ staffSession: [] }]

export function staffAuth(db: Database, config: Config, verify?: VerifySession) {
  const secure = config.PUBLIC_ORIGIN.startsWith('https:')
  const cookie = secure ? '__Host-lc_staff' : 'lc_staff'
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'strict' as const, secure }
  const challengeCookie = secure ? '__Host-lc_staff_challenge' : 'lc_staff_challenge'
  const mfaKey = config.LC_STAFF_MFA_KEY
  let pendingLogins = 0

  async function requireStaff(request: FastifyRequest, write = false) {
    if (verify) return billingStaff(request, db, verify, write)
    const token = request.cookies[cookie]
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in as staff')
    const [user] = await db.select({ id: staffUsers.id, email: staffUsers.email, role: staffUsers.role })
      .from(staffSessions).innerJoin(staffUsers, eq(staffSessions.staffId, staffUsers.id))
      .leftJoin(staffFactors, eq(staffFactors.staffId, staffUsers.id))
      .where(and(eq(staffSessions.tokenHash, digest(token)), gt(staffSessions.expiresAt, new Date()),
        eq(staffUsers.active, true),
        or(isNull(staffFactors.staffId), mfaKey ? eq(staffSessions.mfaVerified, true) : undefined)))
    if (!user) throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in as staff')
    if (write && user.role === 'viewer') throw new HttpError(403, 'FORBIDDEN', 'Inventory write access is required')
    return user
  }

  async function startSession(tx: Transaction, staffId: string, token: string, previous: string | undefined, mfaVerified: boolean) {
    if (previous) await tx.delete(staffSessions).where(eq(staffSessions.tokenHash, digest(previous)))
    await tx.delete(staffSessions).where(lte(staffSessions.expiresAt, new Date()))
    await tx.insert(staffSessions).values({ tokenHash: digest(token), staffId, mfaVerified,
      expiresAt: new Date(Date.now() + sessionSeconds * 1000) })
  }

  async function admin(request: FastifyRequest) {
    const actor = await requireStaff(request)
    if (actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Administrator access is required')
    return actor
  }

  function routes(app: FastifyInstance) {
    app.post<{ Body: z.infer<typeof login> }>('/staff/session', {
      config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
      schema: { tags: ['Staff'], body: json(login), response: { 200: json(staff), 202: json(z.object({ mfaRequired: z.literal(true) })), ...errors(400, 401, 429, 503) } },
    }, async (request, reply) => {
      if (pendingLogins >= 2) throw new HttpError(503, 'LOGIN_BUSY', 'Please retry in a moment')
      pendingLogins++
      try {
        const [user] = await db.select().from(staffUsers).where(eq(staffUsers.email, request.body.email.toLowerCase()))
        const valid = await verifyPassword(request.body.password, user?.active ? user.passwordHash : undefined)
        if (!user?.active || !valid) throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect')

        const token = randomBytes(32).toString('base64url')
        const previous = request.cookies[cookie]
        const needsMfa = await db.transaction(async tx => {
          const [current] = await tx.select().from(staffUsers).where(eq(staffUsers.id, user.id)).for('update')
          if (!current?.active || current.passwordHash !== user.passwordHash || current.role !== user.role) {
            throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect')
          }
          const [factor] = await tx.select({ id: staffFactors.staffId }).from(staffFactors).where(eq(staffFactors.staffId, user.id))
          const oldChallenge = request.cookies[challengeCookie]
          if (oldChallenge) await tx.delete(staffChallenges).where(eq(staffChallenges.tokenHash, digest(oldChallenge)))
          if (factor) {
            if (!mfaKey) throw new HttpError(503, 'STAFF_MFA_UNAVAILABLE', 'Authenticator verification is unavailable. Contact the store operator.')
            await tx.delete(staffChallenges).where(lte(staffChallenges.expiresAt, new Date()))
            await tx.insert(staffChallenges).values({ tokenHash: digest(token), staffId: user.id, expiresAt: new Date(Date.now() + 180000) })
            return true
          }
          await startSession(tx, user.id, token, previous, false)
          return false
        })
        if (needsMfa) return reply.setCookie(challengeCookie, token, { ...cookieOptions, maxAge: 180 })
          .code(202).send({ mfaRequired: true })
        if (request.cookies[challengeCookie]) reply.clearCookie(challengeCookie, cookieOptions)
        return reply.setCookie(cookie, token, { ...cookieOptions, maxAge: sessionSeconds })
          .send({ id: user.id, email: user.email, role: user.role })
      } finally {
        pendingLogins--
      }
    })

    const factorCode = z.strictObject({ code: z.string().regex(/^(?:[0-9]{6}|[A-Fa-f0-9]{20})$/) })
    app.post<{ Body: z.infer<typeof factorCode> }>('/staff/session/mfa', {
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
      schema: { tags: ['Staff'], body: json(factorCode), response: { 200: json(staff), ...errors(400, 401, 429) } },
    }, async (request, reply) => {
      const challenge = request.cookies[challengeCookie]
      const invalid = () => new HttpError(401, 'INVALID_FACTOR', 'Code invalid or sign-in expired')
      if (!mfaKey || !challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw invalid()
      const tokenHash = digest(challenge)
      const token = randomBytes(32).toString('base64url')
      const user = await db.transaction(async tx => {
        const [candidate] = await tx.select({ staffId: staffChallenges.staffId }).from(staffChallenges).where(eq(staffChallenges.tokenHash, tokenHash))
        if (!candidate) return null
        const [current] = await tx.select().from(staffUsers).where(eq(staffUsers.id, candidate.staffId)).for('update')
        if (!current?.active) return null
        const [row] = await tx.select().from(staffChallenges).where(eq(staffChallenges.tokenHash, tokenHash)).for('update')
        if (!row || row.attempts >= 5 || row.expiresAt <= new Date()) return null
        const [factor] = await tx.select().from(staffFactors).where(eq(staffFactors.staffId, current.id))
        if (!factor) return null
        const code = request.body.code
        const step = verifiedStep(unseal(factor.secret, mfaKey, current.id), code, factor.lastStep)
        const recovery = code.length === 20 ? digest(code.toLowerCase()) : ''
        if (step === undefined && !factor.recoveryDigests.includes(recovery)) {
          await tx.update(staffChallenges).set({ attempts: row.attempts + 1 }).where(eq(staffChallenges.tokenHash, tokenHash))
          return null
        }
        await tx.update(staffFactors).set({
          lastStep: step ?? factor.lastStep, recoveryDigests: factor.recoveryDigests.filter(value => value !== recovery),
        }).where(eq(staffFactors.staffId, current.id))
        await tx.delete(staffChallenges).where(eq(staffChallenges.tokenHash, tokenHash))
        await startSession(tx, current.id, token, request.cookies[cookie], true)
        return { id: current.id, email: current.email, role: current.role }
      })
      if (!user) throw invalid()
      return reply.clearCookie(challengeCookie, cookieOptions)
        .setCookie(cookie, token, { ...cookieOptions, maxAge: sessionSeconds }).send(user)
    })

    const managedStaff = staff.extend({ active: z.boolean() })
    const rosterQuery = z.strictObject({ search: z.string().max(254).optional(), after: staff.shape.email.max(254).optional() })
    const pageSize = 25
    app.get<{ Querystring: z.infer<typeof rosterQuery> }>('/staff/access', { schema: { tags: ['Staff'], security: staffSecurity,
      querystring: json(rosterQuery),
      response: { 200: json(z.object({ items: z.array(managedStaff), next: z.string().nullable() })), ...errors(400, 401, 403) } },
    }, async request => {
      await admin(request)
      const search = request.query.search?.trim().toLowerCase()
      const after = request.query.after
      const rows = await db.select({ id: staffUsers.id, email: staffUsers.email, role: staffUsers.role, active: staffUsers.active })
        .from(staffUsers).where(and(
          search ? sql`strpos(${staffUsers.email}, ${search}) > 0` : undefined,
          after ? gt(staffUsers.email, after) : undefined,
        )).orderBy(asc(staffUsers.email)).limit(pageSize + 1)
      const items = rows.slice(0, pageSize)
      return { items, next: rows.length > pageSize ? items[pageSize - 1].email : null }
    })
    const accessChange = z.strictObject({ role: staff.shape.role, active: z.boolean(), reason: z.string().trim().min(3).max(160) })
    app.put<{ Params: { id: string }; Body: z.infer<typeof accessChange> }>('/staff/access/:id', { schema: {
      tags: ['Staff'], security: staffSecurity, params: json(z.object({ id: uuid })), body: json(accessChange),
      response: { 200: json(managedStaff), ...errors(400, 401, 403, 404) },
    } }, async request => {
      const actor = await admin(request)
      if (actor.id === request.params.id) throw new HttpError(400, 'SELF_ACCESS', 'Another administrator must change your access')
      return db.transaction(async tx => {
        await tx.execute(sql`select pg_advisory_xact_lock(727230034)`)
        const current = await tx.select().from(staffUsers).where(eq(staffUsers.id, actor.id)).for('share')
        if (current[0]?.role !== 'admin' || !current[0].active) throw new HttpError(403, 'FORBIDDEN', 'Administrator access is required')
        const [changed] = await tx.update(staffUsers).set({ role: request.body.role, active: request.body.active })
          .where(eq(staffUsers.id, request.params.id)).returning()
        if (!changed) throw new HttpError(404, 'STAFF_NOT_FOUND', 'Staff account not found')
        await tx.delete(staffSessions).where(eq(staffSessions.staffId, changed.id))
        await tx.delete(staffChallenges).where(eq(staffChallenges.staffId, changed.id))
        await tx.insert(operationsAudit).values({ actorId: actor.id, action: 'staff.access', subject: changed.id,
          note: `${changed.active ? 'active' : 'disabled'} / ${changed.role} / ${request.body.reason}` })
        return changed
      })
    })

    app.get('/staff/session', {
      schema: { tags: ['Staff'], security: staffSecurity, response: { 200: json(staff), ...errors(401) } },
    }, request => requireStaff(request))

    app.delete('/staff/session', {
      schema: { tags: ['Staff'], security: staffSecurity, response: { 204: { type: 'null' }, ...errors(403) } },
    }, async (request, reply) => {
      const token = request.cookies[cookie]
      if (token) await db.delete(staffSessions).where(eq(staffSessions.tokenHash, digest(token)))
      const challenge = request.cookies[challengeCookie]
      if (challenge) await db.delete(staffChallenges).where(eq(staffChallenges.tokenHash, digest(challenge)))
      return reply.clearCookie(challengeCookie, cookieOptions).clearCookie(cookie, cookieOptions).code(204).send()
    })
  }

  return { requireStaff, routes }
}
