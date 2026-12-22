import { isDeepStrictEqual } from 'node:util'
import { and, eq, isNull, lt, or } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { staffSecurity, type staffAuth } from '../auth/routes.js'
import type { Config } from '../config.js'
import type { customerRoutes } from '../customer/routes.js'
import type { Database } from '../db/index.js'
import { dateTime, errors, HttpError, json, uuid } from '../http.js'
import { event, orderDetail, orderSummary, quoteInput, quoteView, reference, status, type Snapshot } from './contracts.js'
import { currentSettings } from '../operations/settings.js'
import type { Settings } from '../operations/contracts.js'
import { financeForOrders } from '../finance/service.js'
import { guestLookup, guestReceiptCode, verifyGuestReceipt } from './guest.js'
import { cartReminders, orders, quotes, type Status } from './schema.js'
import { createOrder, detail, expireOrders, lockOrderWrites, newest, readOrderDetail, readSnapshot, stockPlan, summary, transition } from './service.js'

const submit = z.strictObject({ quoteId: uuid })
const command = z.strictObject({ action: z.enum(['confirm', 'process', 'cancel']), reason: z.string().max(300).optional() })
const params = json(z.object({ reference }))
const cursor = z.object({ createdAt: dateTime.optional(), before: reference.optional(), status: status.optional() }).strict()
const page = json(z.object({ items: z.array(orderSummary), next: z.object({ createdAt: dateTime, before: reference }).nullable() }))
const orderResponse = json(orderDetail)
const staffDetail = json(orderDetail.extend({
  events: z.array(event.extend({ staffId: uuid.nullable() })),
  allocations: z.array(z.object({ skuId: uuid, location: z.string(), quantity: z.number().int() })),
}))
const customerSecurity = [{ customerSession: [] }]
const missing = () => new HttpError(404, 'ORDER_NOT_FOUND', 'Order was not found')
const staleQuote = () => new HttpError(409, 'QUOTE_CHANGED', 'Your bag or delivery details changed. Review a fresh quote.')
const checkoutTag = ['Checkout']

export function orderRoutes(app: FastifyInstance, db: Database, config: Config,
  shopping: ReturnType<typeof customerRoutes>, auth: ReturnType<typeof staffAuth>) {
  const secret = config.LC_GUEST_ORDER_SECRET
  const guestCode = (ref: string) => guestReceiptCode(secret!, ref)
  const checkPaymentMethod = (method: Snapshot['paymentMethod'], policy: Settings['policies']) => {
    if (method === 'cod' && !policy.finance?.codEnabled) throw new HttpError(409, 'COD_UNAVAILABLE', 'Cash on delivery is unavailable. Review a new quote.')
    return method
  }
  const requirePolicy = (policy: Settings['policies']['checkout']) => {
    if (!policy || !secret) throw new HttpError(503, 'CHECKOUT_CLOSED', 'Checkout is currently unavailable')
    return policy
  }
  let worker: ReturnType<typeof setInterval> | undefined
  let running: Promise<void> | undefined
  if (secret) {
    app.addHook('onReady', async () => {
      worker = setInterval(() => {
        if (running) return
        running = expireOrders(db).catch(() => app.log.error('Unable to release expired order reservations'))
          .finally(() => { running = undefined })
      }, 15000)
      worker.unref()
    })
    app.addHook('onClose', async () => { clearInterval(worker); await running })
  }

  app.get('/checkout/status', { schema: { tags: checkoutTag, response: { 200: json(z.object({ enabled: z.boolean(), codEnabled: z.boolean() })) } } },
    async () => { const { policies, intakeEnabled }=await currentSettings(db,config);return {enabled:!!intakeEnabled && !!policies.checkout && !!secret,codEnabled:!!intakeEnabled && !!policies.finance?.codEnabled} })

  app.post<{ Body: z.infer<typeof quoteInput> }>('/checkout/quotes', {
    config: { rateLimit: { max: 25, timeWindow: '1 minute' } },
    schema: { tags: checkoutTag, body: json(quoteInput), response: { 201: json(quoteView), ...errors(400, 404, 409, 429, 503) } },
  }, async (request, reply) => {
    await expireOrders(db)
    const quote = await shopping.withShopping(request, reply, async (tx, owner) => {
      const cart = await shopping.cartFor(tx, owner)
      const { policies, intakeEnabled } = await currentSettings(tx,config)
      const rules = requirePolicy(intakeEnabled ? policies.checkout : null)
      const { destination, email, code } = request.body
      const snapshot = await readSnapshot(tx, cart.id, owner, destination, email, rules,
        checkPaymentMethod(request.body.paymentMethod ?? (policies.finance ? 'manual' : undefined), policies), policies.delivery ?? undefined, code, policies)
      await stockPlan(tx, snapshot, false)
      const [created] = await tx.insert(quotes).values({
        cartId: cart.id, destination, snapshot, expiresAt: new Date(Date.now() + rules.quoteSeconds * 1000),
      }).returning()
      if (request.body.cartReminder === true) {
        await tx.insert(cartReminders).values({ cartId: cart.id, email: snapshot.email,
          dueAt: new Date(Date.now() + 4 * 60 * 60 * 1000) })
          .onConflictDoUpdate({ target: cartReminders.cartId, set: {
            email: snapshot.email, dueAt: new Date(Date.now() + 4 * 60 * 60 * 1000), createdAt: new Date(), attempts: 0,
          }, setWhere: isNull(cartReminders.sentAt) })
      } else {
        await tx.delete(cartReminders).where(and(eq(cartReminders.cartId, cart.id), isNull(cartReminders.sentAt)))
      }
      return { id: created.id, snapshot, expiresAt: created.expiresAt.toISOString() }
    })
    return reply.code(201).send(quote)
  })

  // A lookup must never submit a quote. Serialize it with the same owner's
  // writes, including a submission whose HTTP response may have been lost.
  app.post<{ Body: z.infer<typeof submit> }>('/checkout/recovery', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { tags: checkoutTag, body: json(submit), response: {
      200: json(z.object({ order: orderDetail, guestCode: z.string().nullable() })), 204: { type: 'null' },
      ...errors(400, 404, 409, 429, 503),
    } },
  }, async (request, reply) => {
    if (!secret) requirePolicy(null)
    const found = await shopping.withShopping(request, reply, async (tx, owner) => {
      const cart = await shopping.cartFor(tx, owner)
      const [quote] = await tx.select().from(quotes)
        .where(and(eq(quotes.id, request.body.quoteId), eq(quotes.cartId, cart.id)))
      if (!quote) throw new HttpError(404, 'QUOTE_NOT_FOUND', 'Cannot verify this request in this session.')
      await lockOrderWrites(tx)
      const [previous] = await tx.select().from(orders).where(eq(orders.quoteId, quote.id))
      if (previous) return { order: await detail(tx, previous), guestCode: owner.customerId ? null : guestCode(previous.reference) }
      if (quote.expiresAt.getTime() <= Date.now()) throw new HttpError(409, 'QUOTE_EXPIRED', 'No order was placed. Review a new quote.')
      return null
    })
    return found ?? reply.code(204).send()
  })

  app.post<{ Body: z.infer<typeof submit> }>('/checkout/orders', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: { tags: checkoutTag, body: json(submit), response: {
      200: json(z.object({ order: orderDetail, guestCode: z.string().nullable() })),
      201: json(z.object({ order: orderDetail, guestCode: z.string().nullable() })), ...errors(400, 404, 409, 429, 503),
    } },
  }, async (request, reply) => {
    if (!secret) requirePolicy(null)
    if ((await currentSettings(db,config)).policies.checkout) await expireOrders(db)
    const result = await shopping.withShopping(request, reply, async (tx, owner) => {
      const cart = await shopping.cartFor(tx, owner)
      await lockOrderWrites(tx)
      const { policies, intakeEnabled } = await currentSettings(tx,config)
      const [quote] = await tx.select().from(quotes).where(and(eq(quotes.id, request.body.quoteId), eq(quotes.cartId, cart.id)))
      if (!quote) {
        requirePolicy(intakeEnabled ? policies.checkout : null)
        throw new HttpError(404, 'QUOTE_NOT_FOUND', 'Review a new quote for this bag')
      }
      const [previous] = await tx.select().from(orders).where(eq(orders.quoteId, quote.id))
      if (previous) return { replay: true, order: await detail(tx, previous), guestCode: owner.customerId ? null : guestCode(previous.reference) }
      const rules = requirePolicy(intakeEnabled ? policies.checkout : null)
      if (quote.expiresAt.getTime() <= Date.now()) throw new HttpError(409, 'QUOTE_EXPIRED', 'This quote expired. Review an updated quote.')
      const snapshot = await readSnapshot(tx, cart.id, owner, quote.destination, quote.snapshot.email, rules,
        checkPaymentMethod(quote.snapshot.paymentMethod, policies), policies.delivery ?? undefined, quote.snapshot.promotion?.code, quote.snapshot.recordingMethods !== undefined ? policies : undefined)
      if (!quote.snapshot.lines.some(line => line.collection !== undefined)) {
        snapshot.lines = snapshot.lines.map(({ collection: _collection, ...line }) => line)
      }
      if (!isDeepStrictEqual(snapshot, quote.snapshot)) throw staleQuote()
      const allocation = await stockPlan(tx, snapshot, true)
      if (snapshot.promotion?.expiresAt && Date.parse(snapshot.promotion.expiresAt) <= Date.now()) {
        throw new HttpError(409, 'PROMOTION_UNAVAILABLE', 'This code expired. Review a new quote.')
      }
      if (quote.expiresAt.getTime() <= Date.now()) throw new HttpError(409, 'QUOTE_EXPIRED', 'This quote expired. Review an updated quote.')
      const order = await createOrder(tx, quote, owner, snapshot, allocation, rules.reservationSeconds)
      await tx.delete(cartReminders).where(eq(cartReminders.cartId, cart.id))
      return { replay: false, order: await detail(tx, order), guestCode: owner.customerId ? null : guestCode(order.reference) }
    })
    return reply.code(result.replay ? 200 : 201).send({ order: result.order, guestCode: result.guestCode })
  })

  app.post<{ Body: z.infer<typeof guestLookup> }>('/orders/guest', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: { tags: ['Orders'], body: json(guestLookup), response: { 200: orderResponse, ...errors(400, 404, 429, 503) } },
  }, async request => {
    verifyGuestReceipt(secret, request.body)
    const order = await readOrderDetail(db, and(eq(orders.reference, request.body.reference), isNull(orders.customerId)))
    if (!order) throw missing()
    return order
  })

  async function readPage(query: z.infer<typeof cursor>, customerId?: string) {
    if (!!query.createdAt !== !!query.before) throw new HttpError(400, 'INVALID_CURSOR', 'Use both order cursor fields')
    const after = query.createdAt && query.before ? or(lt(orders.createdAt, new Date(query.createdAt)),
      and(eq(orders.createdAt, new Date(query.createdAt)), lt(orders.reference, query.before))) : undefined
    return db.transaction(async tx => {
      const rows = await tx.select().from(orders).where(and(
        customerId ? eq(orders.customerId, customerId) : undefined,
        query.status ? eq(orders.status, query.status) : undefined, after,
      )).orderBy(...newest).limit(21)
      const visible = rows.slice(0, 20)
      const amounts = await financeForOrders(tx, visible.map(row => row.id))
      const last = rows[19]
      return { items: visible.map(row => summary(row, amounts.get(row.id))), next: rows.length > 20
        ? { createdAt: last.createdAt.toISOString(), before: last.reference } : null }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  }

  app.get<{ Querystring: z.infer<typeof cursor> }>('/customer/orders', {
    schema: { tags: ['Orders'], security: customerSecurity, querystring: json(cursor), response: { 200: page, ...errors(400, 401) } },
  }, async request => readPage(request.query, (await shopping.requireCustomer(request)).id))

  app.get<{ Params: { reference: string } }>('/customer/orders/:reference', {
    schema: { tags: ['Orders'], security: customerSecurity, params, response: { 200: orderResponse, ...errors(401, 404) } },
  }, async request => {
    const customer = await shopping.requireCustomer(request)
    const order = await readOrderDetail(db, and(eq(orders.reference, request.params.reference), eq(orders.customerId, customer.id)))
    if (!order) throw missing()
    return order
  })

  app.get<{ Querystring: z.infer<typeof cursor> }>('/staff/orders', {
    schema: { tags: ['Orders'], security: staffSecurity, querystring: json(cursor), response: { 200: page, ...errors(400, 401, 403) } },
  }, async request => { await auth.requireStaff(request, true); return readPage(request.query) })

  app.get<{ Params: { reference: string } }>('/staff/orders/:reference', {
    schema: { tags: ['Orders'], security: staffSecurity, params, response: { 200: staffDetail, ...errors(401, 403, 404) } },
  }, async request => {
    await auth.requireStaff(request, true)
    const order = await readOrderDetail(db, eq(orders.reference, request.params.reference), true)
    if (!order) throw missing()
    return order
  })

  app.post<{ Params: { reference: string }; Body: z.infer<typeof command> }>('/staff/orders/:reference/transition', {
    schema: { tags: ['Orders'], security: staffSecurity, body: json(command), params, response: { 200: staffDetail, ...errors(400, 401, 403, 404, 409) } },
  }, async request => {
    const staff = await auth.requireStaff(request, true)
    const reason = request.body.reason?.trim()
    const { action } = request.body
    if (action === 'cancel' && (!reason || reason.length < 3)) {
      throw new HttpError(400, 'REASON_REQUIRED', 'Provide a reason for cancellation')
    }
    const target: Status = action === 'confirm' ? 'confirmed' : action === 'process' ? 'processing' : 'cancelled'
    const result = await db.transaction(async tx => {
      await lockOrderWrites(tx)
      const [order] = await tx.select().from(orders).where(eq(orders.reference, request.params.reference))
      if (!order) throw missing()
      if (order.status === 'pending_confirmation' && order.reservationExpiresAt.getTime() <= Date.now()) {
        await transition(tx, order, 'expired')
        return null
      }
      if (order.status === target) return detail(tx, order, true)
      const canChange = action === 'confirm' ? order.status === 'pending_confirmation'
        : action === 'process' ? order.status === 'confirmed'
          : ['pending_confirmation', 'confirmed', 'processing'].includes(order.status)
      if (!canChange) throw new HttpError(409, 'ORDER_STATE_CONFLICT', 'This action is unavailable for the current order status')
      const changed = await transition(tx, order, target, staff.id, reason)
      return changed.status === 'expired' ? null : detail(tx, changed, true)
    })
    if (!result) throw new HttpError(409, 'RESERVATION_EXPIRED', 'The reservation has expired and the stock has been released')
    return result
  })
}
