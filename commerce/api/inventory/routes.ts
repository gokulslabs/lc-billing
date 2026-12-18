import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { staffSecurity, type staffAuth } from '../auth/routes.js'
import { requireAdmin } from '../catalog/admin.js'
import { catalogAudit, skus } from '../catalog/schema.js'
import type { Database } from '../db/index.js'
import { dateTime, errors, HttpError, json, uuid } from '../http.js'
import { stockBalances, stockLocations, stockMovements } from './schema.js'
import { adjustStock } from './service.js'

const stockQuery = z.object({ skuId: uuid, locationId: uuid }).strict()
const stockCommand = stockQuery.extend({
  operationId: uuid.describe('Client-generated UUID. Retry the same request with the same ID.'),
  reason: z.string().min(3).max(300).regex(/^\S(?:[^\r\n]*\S)?$/),
})
const positive = z.number().int().min(1).max(100000)
const quantity = z.number().int().min(0).max(2147483647)
const adjustment = stockCommand.extend({ delta: z.union([z.number().int().min(-100000).max(-1), positive]) })
const receipt = stockCommand.extend({ delta: positive })
const reconciliation = stockCommand.extend({ expected: quantity, counted: quantity })
const movement = z.object({
  id: uuid, skuId: uuid, locationId: uuid, actorId: uuid, operationId: uuid.describe('Client-generated UUID. Retry the same request with the same ID.'),
  kind: z.enum(['adjustment', 'receipt', 'reconciliation', 'dispatch', 'return']), expected: quantity.nullable(),
  delta: z.number().int(), before: z.number().int(), after: z.number().int(),
  reason: z.string(), createdAt: dateTime,
})
const serialize = (row: typeof stockMovements.$inferSelect) => ({ ...row, createdAt: row.createdAt.toISOString() })

export function inventoryRoutes(app: FastifyInstance, db: Database, auth: ReturnType<typeof staffAuth>, readOnly = false) {
  const tags = ['Inventory']
  const security = staffSecurity
  const inventoryQuery = z.strictObject({ after: z.string().max(64).optional(), search: z.string().max(100).optional() })
  app.get<{ Querystring: z.infer<typeof inventoryQuery> }>('/staff/inventory', {
    schema: { tags, security, querystring: json(inventoryQuery), response: { 200: json(z.object({
      next: z.string().nullable(), skus: z.array(z.object({ id: uuid, code: z.string(), color: z.string(), size: z.string(), barcode: z.string().nullable(), lowStockThreshold: quantity, active: z.boolean() })),
      locations: z.array(z.object({ id: uuid, code: z.string(), name: z.string(), online: z.boolean() })),
      balances: z.array(stockQuery.extend({ onHand: quantity, reserved: quantity, allocated: quantity })),
    })), ...errors(401) } },
  }, async request => {
    await auth.requireStaff(request)
    const { after, search } = request.query
    const term = search?.trim().toLowerCase()
    return db.transaction(async tx => {
      const items = await tx.select({ id: skus.id, code: skus.code, color: skus.color, size: skus.size,
        barcode: skus.barcode, lowStockThreshold: skus.lowStockThreshold, active: skus.active }).from(skus)
        .where(and(after ? gt(skus.code, after) : undefined, term ? sql`(strpos(lower(${skus.code} || ' ' || coalesce(${skus.barcode}, '')), ${term}) > 0
          ${readOnly ? sql`or exists(select 1 from shelf s where s.sku_id=${skus.id} and strpos(lower(s.barcode),${term})>0)`:sql``})` : undefined))
        .orderBy(skus.code).limit(101)
      const page = items.slice(0, 100)
      const locations = await tx.select().from(stockLocations).orderBy(stockLocations.code)
      const balances = page.length ? await tx.select().from(stockBalances).where(inArray(stockBalances.skuId, page.map(row => row.id))) : []
      return { skus: page, locations, balances, next: items.length > 100 ? page[99].code : null }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.get<{ Querystring: z.infer<typeof stockQuery> }>('/staff/inventory/movements', {
    schema: { tags, security, querystring: json(stockQuery), response: { 200: json(z.object({ items: z.array(movement) })), ...errors(400, 401) } },
  }, async request => {
    await auth.requireStaff(request)
    const rows = await db.select().from(stockMovements).where(and(
      eq(stockMovements.skuId, request.query.skuId), eq(stockMovements.locationId, request.query.locationId),
    )).orderBy(desc(stockMovements.createdAt), desc(stockMovements.id)).limit(50)
    return { items: rows.map(serialize) }
  })

  if (readOnly) return // Receiving and counts belong to Billing.
  const locationInput = z.strictObject({
    code: z.string().regex(/^[A-Z0-9][A-Z0-9-]{1,63}$/),
    name: z.string().min(2).max(120).regex(/^\S(?:[^\r\n]*\S)?$/),
    online: z.boolean(),
  })
  for (const method of ['POST', 'PUT'] as const) {
    app.route<{ Body: z.infer<typeof locationInput>; Params: { id?: string } }>({
      method, url: '/staff/inventory/locations' + (method === 'PUT' ? '/:id' : ''),
      schema: { tags, security, body: json(locationInput), response: { [method === 'POST' ? 201 : 200]: json(locationInput.extend({ id: uuid })), ...errors(400, 401, 403, 404, 409) },
        ...(method === 'PUT' ? { params: json(z.object({ id: uuid })) } : {}) },
      handler: async (request, reply) => {
        const actor = await requireAdmin(auth, request)
        const location = await db.transaction(async tx => {
          await tx.execute(sql`select pg_advisory_xact_lock(727230032)`)
          const [before] = request.params?.id
            ? await tx.select().from(stockLocations).where(eq(stockLocations.id, request.params.id))
            : []
          if (method === 'PUT' && !before) throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Stock location was not found')
          if (before && before.code !== request.body.code) throw new HttpError(400, 'IMMUTABLE_CODE', 'Location codes cannot be changed')
          const [after] = before
            ? await tx.update(stockLocations).set(request.body).where(eq(stockLocations.id, before.id)).returning()
            : await tx.insert(stockLocations).values(request.body).onConflictDoNothing().returning()
          if (!after) throw new HttpError(409, 'DUPLICATE_LOCATION', 'This location code already exists')
          await tx.insert(catalogAudit).values({ actorId: actor.id, entityId: after.id, before, after, action: 'inventory.location' })
          return after
        })
        return reply.code(method === 'POST' ? 201 : 200).send(location)
      },
    })
  }

  const writeOptions = (body: z.ZodType) => ({
    schema: {
      tags, security, description: 'Requires an admin or inventory session and the configured same-origin Origin header.',
      body: json(body), response: { 200: json(movement), 201: json(movement), ...errors(400, 401, 403, 404, 409) },
    },
  })
  app.post<{ Body: z.infer<typeof adjustment> }>('/staff/inventory/adjustments', writeOptions(adjustment), async (request, reply) => {
    const actor = await auth.requireStaff(request, true)
    const { movement: row, replay } = await adjustStock(db, { ...request.body, actorId: actor.id })
    return reply.code(replay ? 200 : 201).send(serialize(row))
  })
  app.post<{ Body: z.infer<typeof receipt> }>('/staff/inventory/receipts', writeOptions(receipt), async (request, reply) => {
    const actor = await auth.requireStaff(request, true)
    const { movement: row, replay } = await adjustStock(db, { ...request.body, actorId: actor.id, kind: 'receipt' })
    return reply.code(replay ? 200 : 201).send(serialize(row))
  })
  app.post<{ Body: z.infer<typeof reconciliation> }>('/staff/inventory/reconciliations', writeOptions(reconciliation), async (request, reply) => {
    const actor = await auth.requireStaff(request, true)
    const { movement: row, replay } = await adjustStock(db, { ...request.body, actorId: actor.id, kind: 'reconciliation' })
    return reply.code(replay ? 200 : 201).send(serialize(row))
  })
}
