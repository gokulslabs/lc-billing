import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { disableStaffMfa } from '../auth/disable-mfa.js'
import { hashPassword } from '../auth/password.js'
import { digest, seal, totp } from "../auth/totp.js"
import { staffChallenges, staffFactors, staffSessions, staffUsers } from '../auth/schema.js'
import { collections, products, skus } from '../catalog/schema.js'
import { loadConfig } from '../config.js'
import { seedCatalogue } from '../db/fixtures.js'
import { connect } from '../db/index.js'
import { stockBalances, stockLocations, stockMovements } from '../inventory/schema.js'

const databaseUrl = process.env.TEST_DATABASE_URL
if (!databaseUrl || !/^\/lc_[a-z0-9_]*test$/.test(new URL(databaseUrl).pathname) ||
    !['127.0.0.1', 'localhost'].includes(new URL(databaseUrl).hostname)) {
  throw new Error('TEST_DATABASE_URL must point at a disposable local lc_*test PostgreSQL database')
}
const origin = 'https://staging.example.com'
const { db, pool } = connect(databaseUrl)
const app = await createApp(db, loadConfig({ DATABASE_URL: databaseUrl, PUBLIC_ORIGIN: origin, LOG_LEVEL: 'silent' }))
const url = '/api/v1'
const emailFor = (role: string) => role + '@test.example.com'
const password = 'test-only passphrase for CI'
let fixture: Awaited<ReturnType<typeof seedCatalogue>>
let adminCookie: string
let viewerCookie: string
let inventoryCookie: string

async function login(role: string) {
  const response = await app.inject({
    method: 'POST', url: url + '/staff/session', headers: { origin }, payload: { email: emailFor(role), password },
  })
  expect(response.statusCode, response.body).toBe(200)
  const cookie = String(response.headers['set-cookie'])
  expect(cookie).toMatch(/^__Host-lc_staff=/)
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) expect(cookie).toContain(flag)
  return cookie.split(';')[0]
}

function adjust(fields: object, cookie?: string, requestOrigin = origin) {
  return app.inject({
    method: 'POST', url: url + '/staff/inventory/adjustments', headers: cookie ? { origin: requestOrigin, cookie } : { origin: requestOrigin },
    payload: { ...fixture, operationId: randomUUID(), delta: -1, reason: 'Integration test count', ...fields },
  })
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: resolve('api/db/migrations') })
  await migrate(db, { migrationsFolder: resolve('api/db/migrations') })
  await db.execute(sql`truncate operations_audit, bespoke_fittings, shop_settings, promotions, fulfillment_events, aftercare_stock, aftercare_cases, shipment_stock, order_shipments, payment_entries, order_invoices, order_events, order_stock, customer_orders, cart_reminders, checkout_quotes, customer_wishlist, guest_wishlist, shop_cart_lines, shop_carts, customer_addresses, customer_sessions, guest_shopping_sessions, customer_users, catalog_bulk_batches, catalog_audit, media_assets, categories, stock_movements, stock_balances, stock_locations, staff_challenges, staff_factors, staff_sessions, staff_users, skus, products, collections`)
  fixture = await seedCatalogue(db)
  await seedCatalogue(db)
  const passwordHash = await hashPassword(password)
  await db.insert(staffUsers).values((['admin', 'inventory', 'viewer'] as const).map(role => ({ email: emailFor(role), role, passwordHash })))
  adminCookie = await login('admin')
  inventoryCookie = await login('inventory')
  viewerCookie = await login('viewer')
})

afterAll(async () => {
  await app.close()
  await pool.end()
})

describe('Phase 1 PostgreSQL API', () => {
  it('serves readiness and documents API contracts', async () => {
    expect((await app.inject(url + '/health')).json()).toEqual({ status: 'ok' })
    expect((await app.inject(url + '/ready')).statusCode).toBe(200)
    const isolated = connect(databaseUrl)
    await isolated.pool.end()
    const unavailable = await createApp(isolated.db, loadConfig({ DATABASE_URL: databaseUrl, PUBLIC_ORIGIN: origin, LOG_LEVEL: 'silent' }))
    try {
      expect((await unavailable.inject(url + '/health')).statusCode).toBe(200)
      const readiness = await unavailable.inject(url + '/ready')
      expect(readiness.statusCode).toBe(503)
      expect(readiness.json().code).toBe('DATABASE_UNAVAILABLE')
    } finally {
      await unavailable.close()
    }
    const spec = (await app.inject(url + '/openapi.json')).json()
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.paths[url + '/products/{slug}'].get.responses['200']).toBeDefined()
    expect(spec.paths[url + '/staff/inventory/adjustments'].post.security).toEqual([{ staffSession: [] }])
    expect((await app.inject(url + '/unknown')).json()).toMatchObject({ code: 'NOT_FOUND' })
  })

  it('returns published catalog only, integer paise and online availability', async () => {
    const [collection] = await db.select().from(collections).where(eq(collections.slug, 'lehengas'))
    await db.insert(products).values({ collectionId: collection.id, slug: 'draft', name: 'Draft', description: 'Hidden' })
    expect((await app.inject(url + '/collections')).json().items.map((item: { slug: string }) => item.slug)).toEqual(['lehengas'])
    expect((await app.inject(url + '/products?collection=lehengas')).json().items.map((item: { slug: string }) => item.slug)).toEqual(['meher-lehenga'])
    expect((await app.inject(url + '/products?collection=sarees')).json()).toEqual({ items: [], next: null })
    expect((await app.inject(url + '/products?after=meher-lehenga')).json()).toEqual({ items: [], next: null })
    expect((await app.inject(url + '/products?unknown=1')).statusCode).toBe(400)
    expect((await app.inject(url + '/products/draft')).statusCode).toBe(404)
    const response = await app.inject(url + '/products/meher-lehenga')
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.json().skus).toEqual([expect.objectContaining({
      id: fixture.skuId, code: 'LC-MEHER-SAGE-M', pricePaise: 2450000, currency: 'INR', available: true,
    })])
    expect(await db.select().from(stockMovements)).toHaveLength(1)
  })

  it('checks origin and rejects anonymous writes and viewer writes', async () => {
    expect((await adjust({}, adminCookie, 'https://outside.example')).json().code).toBe('ORIGIN_FORBIDDEN')
    expect((await adjust({})).statusCode).toBe(401)
    expect((await adjust({}, viewerCookie)).statusCode).toBe(403)
    expect((await adjust({ delta: 0 }, adminCookie)).statusCode).toBe(400)
    expect((await adjust({ delta: '-1' }, adminCookie)).statusCode).toBe(400)
    expect((await adjust({ skuId: randomUUID() }, adminCookie)).statusCode).toBe(404)
    expect((await app.inject({ url: url + '/staff/inventory', headers: { cookie: viewerCookie } })).statusCode).toBe(200)
  })

  it('records one movement for concurrent retries and rejects changed replays', async () => {
    const operationId = randomUUID()
    const responses = await Promise.all([adjust({ operationId }, inventoryCookie), adjust({ operationId }, inventoryCookie)])
    expect(responses.map(response => response.statusCode).sort()).toEqual([200, 201])
    expect(responses[0].json()).toEqual(responses[1].json())
    const session = await app.inject({ url: url + '/staff/session', headers: { cookie: inventoryCookie } })
    expect(responses[0].json()).toMatchObject({ before: 3, after: 2, delta: -1, actorId: session.json().id })
    expect((await adjust({ operationId, delta: -2 }, inventoryCookie)).json().code).toBe('OPERATION_CONFLICT')
    await seedCatalogue(db)
    const refreshed = await db.select().from(stockMovements).where(eq(stockMovements.operationId, operationId))
    expect(refreshed).toHaveLength(1)
  })

  it('serializes competing decrements and ignores stock outside online locations', async () => {
    const responses = await Promise.all([adjust({ delta: -2 }, adminCookie), adjust({ delta: -2 }, adminCookie)])
    expect(responses.map(response => response.statusCode).sort()).toEqual([201, 409])
    const [offline] = await db.insert(stockLocations).values({ code: 'OFFLINE', name: 'Offline', online: false }).returning()
    await adjust({ locationId: offline.id, delta: 5 }, adminCookie)
    const browse = await app.inject(url + '/products/meher-lehenga')
    expect(browse.json().skus[0].available).toBe(false)
    const history = await app.inject({
      url: url + '/staff/inventory/movements?' + new URLSearchParams(fixture), headers: { cookie: viewerCookie },
    })
    expect(history.json().items.map((item: { after: number }) => item.after)).toEqual([0, 2, 3])
    const pair = and(eq(stockBalances.skuId, fixture.skuId), eq(stockBalances.locationId, fixture.locationId))
    await expect(db.update(stockBalances).set({ onHand: -1 }).where(pair)).rejects.toThrow()
    await expect(db.update(skus).set({ pricePaise: -1 }).where(eq(skus.id, fixture.skuId))).rejects.toThrow()
    expect((await db.select().from(stockBalances).where(pair))[0].onHand).toBe(0)
  })

  it('rolls back balance writes if writing the audit movement fails', async () => {
    await db.execute(sql`alter table stock_movements add constraint force_test_failure check (reason <> 'Reject in database')`)
    try {
      const response = await adjust({ delta: 1, reason: 'Reject in database' }, adminCookie)
      expect(response.statusCode).toBe(500)
      expect(response.json()).toMatchObject({ code: 'INTERNAL_ERROR', requestId: expect.any(String) })
      const [balance] = await db.select().from(stockBalances).where(and(
        eq(stockBalances.skuId, fixture.skuId), eq(stockBalances.locationId, fixture.locationId),
      ))
      expect(balance.onHand).toBe(0)
    } finally {
      await db.execute(sql`alter table stock_movements drop constraint force_test_failure`)
    }
  })

  it('revokes logout, rejects expired/disabled sessions, and stores hashes only', async () => {
    const active = await app.inject({ url: url + '/staff/session', headers: { cookie: viewerCookie } })
    expect(active.json().role).toBe('viewer')
    const [session] = await db.select().from(staffSessions).where(eq(staffSessions.staffId, active.json().id))
    expect(session.tokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(viewerCookie).not.toContain(session.tokenHash)
    expect((await app.inject({ method: 'DELETE', url: url + '/staff/session', headers: { origin, cookie: viewerCookie } })).statusCode).toBe(204)
    expect((await app.inject({ url: url + '/staff/session', headers: { cookie: viewerCookie } })).statusCode).toBe(401)
    await db.update(staffSessions).set({ expiresAt: new Date(0) })
    expect((await app.inject({ url: url + '/staff/session', headers: { cookie: adminCookie } })).statusCode).toBe(401)
    const cookie = await login('viewer')
    await db.update(staffUsers).set({ active: false }).where(eq(staffUsers.email, emailFor('viewer')))
    expect((await app.inject({ url: url + '/staff/session', headers: { cookie } })).statusCode).toBe(401)
  })

  it('rate limits sign-in and uses a generic credential error', async () => {
    for (let attempt = 0; attempt < 9; attempt++) {
      const response = await app.inject({
        remoteAddress: '192.0.2.10', method: 'POST', url: url + '/staff/session', headers: { origin },
        payload: { email: 'absent@test.example.com', password },
      })
      expect(response.statusCode).toBe(attempt < 8 ? 401 : 429)
      expect(response.json().code).toBe(attempt < 8 ? 'INVALID_CREDENTIALS' : 'RATE_LIMITED')
    }
  }, 45000)
})

it('enforces expiring MFA challenges and single-use codes, then revokes staff access', async () => {
  const key = '4'.repeat(64)
  const secret = Buffer.from('12345678901234567890')
  const hash = await hashPassword(password)
  const [manager, operator] = await db.insert(staffUsers).values([
    { email: 'mfa-manager@example.test', role: 'admin', passwordHash: hash },
    { email: 'mfa-operator@example.test', role: 'inventory', passwordHash: hash },
  ]).returning()
  const recovery = '0123456789abcdefabcd'
  const secondRecovery = '1123456789abcdefabcd'
  await db.insert(staffUsers).values(Array.from({ length: 103 }, (_, index) => ({
    email: `ahead-of-mfa-${String(index).padStart(3, '0')}@example.test`,
    role: 'viewer' as const, passwordHash: hash, active: index % 2 === 0,
  })))
  await db.insert(staffFactors).values([manager, operator].map(({ id }) => ({
    staffId: id, secret: seal(secret, key, id), recoveryDigests: [digest(recovery), digest(secondRecovery)],
  })))
  const target = await createApp(db, loadConfig({ DATABASE_URL: databaseUrl, PUBLIC_ORIGIN: origin, LOG_LEVEL: 'silent', LC_STAFF_MFA_KEY: key }))
  const send = (path: string, method: 'GET' | 'POST' | 'PUT', cookie?: string, payload?: object) =>
    target.inject({ url: url + path, method, remoteAddress: '127.0.0.21',
      headers: { origin, ...(cookie ? { cookie } : {}) }, ...(payload ? { payload } : {}) })
  function readCookie(response: Awaited<ReturnType<typeof send>>, key: string) {
    const raw = response.headers['set-cookie']
    const cookies = Array.isArray(raw) ? raw : [raw]
    return cookies.find(item => item?.startsWith(key + '='))?.split(';')[0] ?? ''
  }
  async function challenge(email: string) {
    const response = await send('/staff/session', 'POST', undefined, { email, password })
    expect(response.statusCode, response.body).toBe(202)
    expect(readCookie(response, '__Host-lc_staff')).toBe('')
    return readCookie(response, '__Host-lc_staff_challenge')
  }
  async function verify(cookie: string, code: string) {
    return send('/staff/session/mfa', 'POST', cookie, { code })
  }
  try {
    const first = await challenge(manager.email)
    expect((await send('/staff/session', 'GET', first)).statusCode).toBe(401)
    expect((await verify(first, 'af'.repeat(10))).statusCode).toBe(401)
    const code = totp(secret, Math.floor(Date.now() / 30000))
    const successful = await verify(first, code)
    expect(successful.statusCode, successful.body).toBe(200)
    const administrator = readCookie(successful, '__Host-lc_staff')
    expect((await verify(first, code)).statusCode).toBe(401)
    const fresh = await challenge(manager.email)
    expect((await verify(fresh, code)).statusCode).toBe(401)
    expect((await verify(fresh, recovery)).statusCode).toBe(200)
    expect((await verify(await challenge(manager.email), recovery)).statusCode).toBe(401)
    const expired = await challenge(operator.email)
    await db.update(staffChallenges).set({ expiresAt: new Date(0) })
      .where(eq(staffChallenges.tokenHash, digest(expired.split('=')[1])))
    expect((await verify(expired, recovery)).statusCode).toBe(401)
    const operatorCookie = readCookie(await verify(await challenge(operator.email), recovery), '__Host-lc_staff')
    expect(operatorCookie).toBeTruthy()
    expect((await send('/staff/access', 'GET', operatorCookie)).statusCode).toBe(403)
    const list = (query = '') => send('/staff/access' + query, 'GET', administrator)
    let page = (await list()).json()
    const seen: string[] = []
    while (true) {
      expect(page.items.length).toBeLessThanOrEqual(25)
      seen.push(...page.items.map((row: { email: string }) => row.email))
      if (!page.next) break
      page = (await list('?' + new URLSearchParams({ after: page.next }))).json()
    }
    expect(seen.indexOf(operator.email)).toBeGreaterThan(100)
    expect(new Set(seen).size).toBe(seen.length)
    expect((await list('?search=MFA-OPERATOR')).json().items).toMatchObject([{ id: operator.id, active: true }])
    expect((await list('?after=invalid')).statusCode).toBe(400)
    expect((await send('/staff/access/' + operator.id, 'PUT', administrator,
      { active: false, role: 'viewer', reason: 'Synthetic offboarding' })).statusCode).toBe(200)
    expect((await send('/staff/session', 'GET', operatorCookie)).statusCode).toBe(401)
    expect((await list('?search=mfa-operator')).json().items).toMatchObject([{ id: operator.id, role: 'viewer', active: false }])
    expect((await send('/staff/session', 'POST', undefined, { email: operator.email, password })).statusCode).toBe(401)
    expect((await send('/staff/access/' + operator.id, 'PUT', administrator,
      { active: true, role: 'inventory', reason: 'Synthetic reactivation' })).statusCode).toBe(200)
    const reopened = await verify(await challenge(operator.email), secondRecovery)
    expect(reopened.statusCode, reopened.body).toBe(200)
    expect(reopened.json().role).toBe('inventory')
    expect((await send('/staff/session', 'GET', operatorCookie)).statusCode).toBe(401)
    const audit = await pool.query("select count(*)::int from operations_audit where action='staff.access' and subject=$1", [operator.id])
    expect(audit.rows[0].count).toBe(2)
  } finally { await target.close() }
})

it('allows password-only staff alongside enrolled staff and revokes sessions when MFA is disabled', async () => {
  const email = 'optional-mfa@example.test'
  const key = '4'.repeat(64)
  const recovery = '0123456789abcdefabcd'
  const [staff] = await db.insert(staffUsers).values({ email, role: 'admin',
    passwordHash: await hashPassword(password) }).returning({ id: staffUsers.id })
  const config = { DATABASE_URL: databaseUrl, PUBLIC_ORIGIN: origin, LOG_LEVEL: 'silent' }
  const withKey = await createApp(db, loadConfig({ ...config, LC_STAFF_MFA_KEY: key }))
  const withoutKey = await createApp(db, loadConfig(config))
  const send = (target: typeof withKey, route: string, method: 'GET' | 'POST', cookie?: string, payload?: object) =>
    target.inject({ method, url: url + route, headers: { origin, ...(cookie ? { cookie } : {}) }, payload })
  const login = (target = withKey) => send(target, '/staff/session', 'POST', undefined, { email, password })
  const cookie = (response: Awaited<ReturnType<typeof send>>, name: string) => {
    const raw = response.headers['set-cookie']
    return (Array.isArray(raw) ? raw : [raw]).find(item => item?.startsWith(name + '='))?.split(';')[0] ?? ''
  }
  try {
    const direct = await login()
    expect(direct.statusCode, direct.body).toBe(200)
    const passwordSession = cookie(direct, '__Host-lc_staff')
    expect((await send(withKey, '/staff/access', 'GET', passwordSession)).statusCode).toBe(200)
    expect((await login(withoutKey)).statusCode).toBe(200)

    await db.insert(staffFactors).values({ staffId: staff.id, recoveryDigests: [digest(recovery)],
      secret: seal(Buffer.from('12345678901234567890'), key, staff.id) })
    expect((await send(withKey, '/staff/session', 'GET', passwordSession)).statusCode).toBe(401)
    expect((await login(withoutKey)).json().code).toBe('STAFF_MFA_UNAVAILABLE')
    const first = await login()
    expect(first.statusCode).toBe(202)
    const verified = await send(withKey, '/staff/session/mfa', 'POST',
      cookie(first, '__Host-lc_staff_challenge'), { code: recovery })
    expect(verified.statusCode).toBe(200)
    const verifiedSession = cookie(verified, '__Host-lc_staff')
    expect((await send(withoutKey, '/staff/session', 'GET', verifiedSession)).statusCode).toBe(401)
    const pending = cookie(await login(), '__Host-lc_staff_challenge')

    const changes = await Promise.all([disableStaffMfa(db, email), disableStaffMfa(db, email)])
    expect(changes.filter(Boolean)).toHaveLength(1)
    for (const stale of [passwordSession, verifiedSession]) {
      expect((await send(withKey, '/staff/session', 'GET', stale)).statusCode).toBe(401)
    }
    expect((await send(withKey, '/staff/session/mfa', 'POST', pending, { code: recovery })).statusCode).toBe(401)
    expect((await db.select().from(staffChallenges).where(eq(staffChallenges.staffId, staff.id)))).toHaveLength(0)
    const audit = await pool.query("select count(*)::int from operations_audit where action='staff.mfa.disabled' and subject=$1", [staff.id])
    expect(audit.rows[0].count).toBe(1)
    const signedIn = await login()
    expect(signedIn.statusCode, signedIn.body).toBe(200)
    expect((await send(withKey, '/staff/access', 'GET', cookie(signedIn, '__Host-lc_staff'))).statusCode).toBe(200)
  } finally {
    await Promise.all([withKey.close(), withoutKey.close()])
  }
})
