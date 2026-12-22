import { randomUUID } from 'node:crypto'
import { expireOrders } from '../orders/service.js'
import { resolve } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createApp } from '../app.js'
import { hashPassword } from '../auth/password.js'
import { staffUsers } from '../auth/schema.js'
import { skus } from '../catalog/schema.js'
import { loadConfig } from '../config.js'
import { connect } from '../db/index.js'
import { seedFullCatalogue } from '../db/seed-full.js'
import { paymentEntries } from '../finance/schema.js'
import { stockBalances, stockMovements } from '../inventory/schema.js'
import { aftercareCases, fulfillmentEvents } from '../fulfillment/schema.js'
import type { FulfillmentView } from '../fulfillment/contracts.js'
import type { CheckoutPolicy, OrderDetail } from '../orders/contracts.js'

const url = process.env.TEST_DATABASE_URL
if (!url || !/^\/lc_[a-z0-9_]*test$/.test(new URL(url).pathname) ||
    !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Use a disposable loopback lc_*test database')
const { db, pool } = connect(url)
const origin = 'https://staging.example.com'
const password = 'finance integration test password only'
const secret = '7'.repeat(64)
const policy = { codEnabled: true, recordingMethods: ['cash', 'bank_transfer'], invoice: { name: 'Sample Atelier', address: ['18 Sample Lane', 'Mumbai, India'] } }
const checkout = { deliveryPaise: 25000, freeDeliveryAtPaise: 3000000, merchandiseTaxBps: 500, deliveryTaxBps: 1800,
  reservationSeconds: 600, quoteSeconds: 180 }
const config = (finance: typeof policy | undefined, rules: CheckoutPolicy = checkout) => loadConfig({
  DATABASE_URL: url, PUBLIC_ORIGIN: origin, LOG_LEVEL: 'silent', LC_GUEST_ORDER_SECRET: secret,
  LC_CHECKOUT_POLICY: JSON.stringify(rules), LC_FULFILLMENT_POLICY: JSON.stringify({
    regions: [{ name: 'Mumbai', prefixes: ['400'], deliveryPaise: 25000, cod: true },
      { name: 'Metro select', prefixes: ['400002', '110'], deliveryPaise: 33333, cod: false }], excludedPins: ['400099'], returnDays: 14, exchangeDays: 10,
  }), ...(finance ? { LC_FINANCE_POLICY: JSON.stringify(finance) } : {}),
})
const app = await createApp(db, config(policy))
let admin = ''
let inventory = ''
let skuId = ''
let hash: string
let remote = 40
const destination = { address: { recipientName: 'Mira शर्मा', phone: '9876543210', addressLine1: '18 Sample Lane', addressLine2: '',
  city: 'Mumbai', state: 'Maharashtra', pinCode: '400001' } }
const quoteInput = { destination, email: 'finance-guest@example.test', paymentMethod: 'cod' }
const send = (path: string, method: 'GET' | 'POST' = 'GET', cookie = '', body?: object, target = app) => target.inject({
  url: '/api/v1' + path, method, remoteAddress: '127.0.0.' + remote, headers: {
    ...(cookie ? { cookie } : {}), ...(method === 'POST' ? { origin } : {}),
  }, ...(body ? { payload: body } : {}),
})
function cookieOf(result: Awaited<ReturnType<typeof send>>, name: string) {
  const raw = result.headers['set-cookie']
  const value = (Array.isArray(raw) ? raw : raw ? [raw] : []).find(value => value.startsWith('__Host-lc_' + name + '='))?.split(';')[0]
  expect(value, result.body).toBeTruthy()
  return value!
}
async function shopper(name: string) {
  return cookieOf(await send('/customer/register', 'POST', '', { email: `${name}@example.test`, fullName: 'Sample Shopper', password }), 'customer')
}
async function bag(owner: string, quantity = 1) {
  const cookie = owner || cookieOf(await send('/shop/cart'), 'guest')
  const response = await send('/shop/cart/lines', 'POST', cookie, { skuId, quantity })
  expect(response.statusCode, response.body).toBe(200)
  return cookie
}
async function createOrder(owner = '', quantity = 1, confirm = true) {
  const cookie = await bag(owner, quantity)
  const quote = await send('/checkout/quotes', 'POST', cookie, quoteInput)
  expect(quote.statusCode, quote.body).toBe(201)
  expect(quote.json().snapshot.paymentMethod).toBe('cod')
  const placed = await send('/checkout/orders', 'POST', cookie, { quoteId: quote.json().id })
  expect(placed.statusCode, placed.body).toBe(201)
  const data = placed.json<{ order: OrderDetail; guestCode: string }>()
  if (confirm) expect((await transition(data.order.reference, 'confirm')).statusCode).toBe(200)
  return data
}
const financePath = (ref: string) => `/staff/orders/${ref}/finance`
const transition = (ref: string, action: string) => send(`/staff/orders/${ref}/transition`, 'POST', inventory,
  { action, ...(action === 'cancel' ? { reason: 'Synthetic order cancelled' } : {}) })
const orderDetail = async (ref: string) => (await send(`/staff/orders/${ref}`, 'GET', inventory)).json<OrderDetail>()
const entry = (kind: 'payment' | 'refund', amountPaise: number, recordReference = randomUUID().toUpperCase()) =>
  ({ kind, amountPaise, recordReference, operationId: randomUUID(), method: 'cash', reason: 'Verified external receipt' })
const record = (ref: string, input: object, target = app) => send(financePath(ref), 'POST', admin, input, target)
const currentStock = () => db.select().from(stockBalances).where(eq(stockBalances.skuId, skuId))

beforeAll(async () => {
  await migrate(db, { migrationsFolder: resolve('api/db/migrations') })
  hash = await hashPassword(password)
})
beforeEach(async () => {
  remote++
  await db.execute(sql`truncate operations_audit, bespoke_fittings, shop_settings, promotions, fulfillment_events, aftercare_stock, aftercare_cases, shipment_stock, order_shipments, payment_entries, order_invoices, order_events, order_stock, customer_orders, cart_reminders, checkout_quotes,
    customer_wishlist, guest_wishlist, shop_cart_lines, shop_carts, customer_addresses, customer_sessions, guest_shopping_sessions,
    customer_users, catalog_bulk_batches, catalog_audit, media_assets, categories, stock_movements, stock_balances, stock_locations, staff_challenges, staff_factors, staff_sessions,
    staff_users, skus, products, collections`)
  await seedFullCatalogue(db)
  await db.update(stockBalances).set({ onHand: 8 })
  ;[{ id: skuId }] = await db.select({ id: skus.id }).from(skus).where(eq(skus.code, 'LC-MEHER-SAGE-M'))
  const staff = await db.insert(staffUsers).values((['admin', 'inventory'] as const).map(role => ({
    email: `finance-${role}@example.test`, role, passwordHash: hash,
  }))).returning()
  admin = cookieOf(await send('/staff/session', 'POST', '', { email: staff[0].email, password }), 'staff')
  inventory = cookieOf(await send('/staff/session', 'POST', '', { email: staff[1].email, password }), 'staff')
})
afterAll(async () => { await app.close(); await pool.end() })


const desk = (ref: string) => `/staff/orders/${ref}/fulfillment`
const run = (ref: string, body: object, operationId: string = randomUUID()) => send(desk(ref), 'POST', inventory, { operationId, ...body })
const view = async (ref: string) => (await send(desk(ref), 'GET', inventory)).json<FulfillmentView>()
const request = (ref: string, code: string, kind: string, quantity: number, shipmentId?: string) =>
  send('/orders/guest/aftercare', 'POST', '', { reference: ref, code, request: {
    operationId: randomUUID(), kind, items: [{ skuId, quantity }], shipmentId, reason: 'Synthetic customer request',
  } })
const balance = async () => (await currentStock())[0]
async function draft(ref: string, quantity: number) {
  const result = await run(ref, { action: 'create_shipment', courier: 'Sample Courier', trackingNumber: 'LC-' + randomUUID(), items: [{ skuId, quantity }] })
  expect(result.statusCode, result.body).toBe(201)
  return result.json().shipmentId as string
}
async function stage(ref: string, shipmentId: string, action: string) {
  const result = await run(ref, { action, shipmentId, reason: 'Synthetic courier update' })
  expect(result.statusCode, result.body).toBe(201)
  return result.json()
}
async function caseAction(ref: string, caseId: string, action: string, items?: object[], operationId?: string) {
  const result = await run(ref, { action, caseId, reason: 'Synthetic aftercare update', items }, operationId)
  expect(result.statusCode, result.body).toBe(201)
  return result
}

it('uses the most specific region, rejects excluded destinations, and enforces regional COD and delivery pricing in quotes', async () => {
  expect((await send('/delivery/serviceability?pin=400099')).json()).toMatchObject({ serviceable: false, cod: false })
  expect((await send('/delivery/serviceability?pin=400002')).json()).toMatchObject({ serviceable: true, cod: false,
    region: { name: 'Metro select', deliveryPaise: 33333 } })
  const cookie = await bag('')
  const withPin = (pinCode: string, paymentMethod = 'cod') => ({ ...quoteInput, paymentMethod,
    destination: { address: { ...destination.address, pinCode } } })
  expect((await send('/checkout/quotes', 'POST', cookie, withPin('400002'))).json().code).toBe('COD_UNAVAILABLE')
  expect((await send('/checkout/quotes', 'POST', cookie, withPin('400099', 'manual'))).json().code).toBe('DELIVERY_UNAVAILABLE')
  const quote = await send('/checkout/quotes', 'POST', cookie, withPin('400002', 'manual'))
  expect(quote.statusCode, quote.body).toBe(201)
  expect(quote.json().snapshot.totals.deliveryPaise).toBe(33333)
  const placed = await send('/checkout/orders', 'POST', cookie, { quoteId: quote.json().id })
  expect(placed.statusCode, placed.body).toBe(201)
  expect(placed.json().order.totals.deliveryPaise).toBe(33333)
})

it('dispatches partial quantities exactly once and releases only the remaining pieces on cancellation', async () => {
  const { order, guestCode } = await createOrder('', 3)
  const ref = order.reference
  const total = order.totals.totalPaise
  expect((await record(ref, entry('payment', total))).statusCode).toBe(201)
  const first = await draft(ref, 1)
  expect((await view(ref)).shipments[0].lines[0].quantity).toBe(1)
  expect(await balance()).toMatchObject({ onHand: 8, allocated: 3 })
  const operationId = randomUUID()
  const dispatch = { action: 'dispatch', shipmentId: first }
  const res = await Promise.all([run(ref, dispatch, operationId), run(ref, dispatch, operationId), run(ref, dispatch)])
  expect(res.map(result => result.statusCode).sort(), res.map(result => result.body).join('\n')).toEqual([200, 201, 409])
  expect((await db.select().from(stockMovements)).filter(row => row.kind === 'dispatch')).toHaveLength(1)
  expect(await balance()).toMatchObject({ onHand: 7, allocated: 2, reserved: 0 })
  expect((await transition(ref, 'cancel')).json().code).toBe('ORDER_ALREADY_DISPATCHED')
  const publicTracking = await send('/orders/guest/fulfillment', 'POST', '', { reference: ref, code: guestCode })
  expect(publicTracking.json().shipments[0].lines[0].quantity).toBe(1)
  const keptDraft = await draft(ref, 1)
  const cancel = await request(ref, guestCode, 'cancellation', 1)
  expect(cancel.statusCode, cancel.body).toBe(201)
  await caseAction(ref, cancel.json().caseId, 'approve_case')
  const update = await view(ref)
  expect(update.shipments.find(item => item.id === keptDraft)?.status).toBe('draft')
  expect(update.cases.find(ticket => ticket.id === cancel.json().caseId)?.lines[0].quantity).toBe(1)
  expect(update.cancellationItems[0]).toMatchObject({ dispatched: 1, cancelled: 1, pickable: 0 })
  expect(await balance()).toMatchObject({ onHand: 7, allocated: 1 })
  const price = order.snapshot.lines[0].unitPaise
  expect(await orderDetail(ref)).toMatchObject({ creditPaise: price, finance: { refundDuePaise: price, refundedPaise: 0 } })
  expect((await record(ref, entry('payment', 1))).json().code).toBe('OVERPAYMENT')
  expect((await record(ref, entry('refund', price))).statusCode).toBe(201)
  await stage(ref, keptDraft, 'dispatch')
  await stage(ref, first, 'deliver')
  expect(await orderDetail(ref)).toMatchObject({ status: 'processing', inventoryState: 'fulfilled', finance: { refundDuePaise: 0 } })
  expect(await balance()).toMatchObject({ onHand: 6, allocated: 0 })
})

it('serializes competing picks and dispatch against cancellation approval without losing stock', async () => {
  const { order, guestCode } = await createOrder()
  const ref = order.reference
  const res = await Promise.all(['PICK-ONE','PICK-TWO'].map(trackingNumber => run(ref, { action: 'create_shipment', courier: 'Sample Courier', trackingNumber,
    items: [{ skuId, quantity: 1 }] })))
  expect(res.map(result => result.statusCode).sort()).toEqual([201, 409])
  const shipmentId = res.find(result => result.statusCode === 201)!.json().shipmentId
  const cancel = await request(ref, guestCode, 'cancellation', 1)
  expect(cancel.statusCode, cancel.body).toBe(201)
  const [dispatched, cancelled] = await Promise.all([run(ref, { action: 'dispatch', shipmentId }),
    run(ref, { action: 'approve_case', caseId: cancel.json().caseId, reason: 'Synthetic cancellation' })])
  expect([dispatched.statusCode, cancelled.statusCode].sort()).toEqual([201, 409])
  expect(await balance()).toMatchObject({ onHand: dispatched.statusCode === 201 ? 7 : 8, allocated: 0, reserved: 0 })
  expect(await orderDetail(ref)).toMatchObject({ inventoryState: dispatched.statusCode === 201 ? 'fulfilled' : 'released' })
})

it('requires approved inspection and restocks only sellable pieces once across overlapping returns and refunds', async () => {
  const { order, guestCode } = await createOrder('', 3)
  const ref = order.reference
  expect((await record(ref, entry('payment', order.totals.totalPaise))).statusCode).toBe(201)
  const shipmentId = await draft(ref, 3)
  await stage(ref, shipmentId, 'dispatch')
  await stage(ref, shipmentId, 'deliver')
  const attempts = await Promise.all([request(ref, guestCode, 'return', 3, shipmentId), request(ref, guestCode, 'return', 2, shipmentId)])
  expect(attempts.map(result => result.statusCode).sort()).toEqual([201, 409])
  const { caseId } = attempts.find(result => result.statusCode === 201)!.json()
  const ticket = (await view(ref)).cases.find(row => row.id === caseId)!
  const quantity = ticket.lines[0].quantity
  const inspected = [{ skuId, sellable: 1, damaged: 1, nonSellable: quantity - 2 }]
  const issue = { action: 'inspect_case', caseId, items: inspected, reason: 'Approved synthetic inspection' }
  expect((await run(ref, issue)).statusCode).toBe(409)
  await caseAction(ref, caseId, 'approve_case')
  await caseAction(ref, caseId, 'receive_case')
  expect(await balance()).toMatchObject({ onHand: 5, allocated: 0 })
  const operationId = randomUUID()
  const jobs = await Promise.all([run(ref, issue, operationId), run(ref, issue, operationId), run(ref, issue)])
  expect(jobs.map(result => result.statusCode).sort()).toEqual([200, 201, 409])
  expect(await balance()).toMatchObject({ onHand: 6, allocated: 0 })
  const price = quantity * order.snapshot.lines[0].unitPaise
  expect(await orderDetail(ref)).toMatchObject({ finance: { refundDuePaise: price, refundedPaise: 0 } })
  const refunds = await Promise.all([record(ref, entry('refund', price)), record(ref, entry('refund', price))])
  expect(refunds.map(row => row.statusCode).sort()).toEqual([201, 409])
  expect(await db.select().from(paymentEntries)).toHaveLength(2)
  expect(await orderDetail(ref)).toMatchObject({ finance: { refundDuePaise: 0, outstandingPaise: 0 } })
  expect((await db.select().from(stockMovements)).filter(row => row.kind === 'return')).toHaveLength(1)
})

it('reserves and dispatches a replacement independently, then handles failed delivery and RTO inspection', async () => {
  const { order, guestCode } = await createOrder()
  const ref = order.reference
  const original = await draft(ref, 1)
  await stage(ref, original, 'dispatch')
  await stage(ref, original, 'deliver')
  const exchange = await request(ref, guestCode, 'exchange', 1, original)
  expect(exchange.statusCode, exchange.body).toBe(201)
  const caseId = exchange.json().caseId
  await caseAction(ref, caseId, 'approve_case')
  await caseAction(ref, caseId, 'receive_case')
  await caseAction(ref, caseId, 'inspect_case', [{ skuId, sellable: 0, damaged: 1, nonSellable: 0 }])
  const [target] = await db.select().from(skus).where(eq(skus.code, 'LC-FIXTURE-2-SAGE-GREEN-S'))
  const replacement = { action: 'create_shipment', exchangeId: caseId, courier: 'Sample Courier', trackingNumber: 'EXCHANGE-1',
    items: [{ skuId: target.id, quantity: 1 }] }
  await db.update(stockBalances).set({ onHand: 0 }).where(eq(stockBalances.skuId, target.id))
  expect((await run(ref, replacement)).statusCode).toBe(409)
  await db.update(stockBalances).set({ onHand: 1 }).where(eq(stockBalances.skuId, target.id))
  const attempts = await Promise.all([run(ref, replacement), run(ref, { ...replacement, trackingNumber: 'EXCHANGE-2' })])
  expect(attempts.map(row => row.statusCode).sort(), attempts.map(row => row.body).join('\n')).toEqual([201, 409])
  const shipmentId = attempts.find(row => row.statusCode === 201)!.json().shipmentId
  const targetBalance = async () => (await db.select().from(stockBalances).where(eq(stockBalances.skuId, target.id)))[0]
  expect(await targetBalance()).toMatchObject({ onHand: 1, allocated: 1 })
  await stage(ref, shipmentId, 'dispatch')
  expect(await targetBalance()).toMatchObject({ onHand: 0, allocated: 0 })
  await stage(ref, shipmentId, 'fail')
  const rto = await stage(ref, shipmentId, 'start_rto')
  await stage(ref, shipmentId, 'receive_rto')
  expect(await targetBalance()).toMatchObject({ onHand: 0, allocated: 0 })
  await caseAction(ref, rto.caseId, 'inspect_case', [{ skuId: target.id, sellable: 1, damaged: 0, nonSellable: 0 }])
  expect(await targetBalance()).toMatchObject({ onHand: 1, allocated: 0 })
  expect(await balance()).toMatchObject({ onHand: 7 })
  expect(await orderDetail(ref)).toMatchObject({ creditPaise: order.snapshot.lines[0].unitPaise })
})

it('scopes tracking and requests to the receipt owner and protects shipment PDFs and audit records', async () => {
  const owner = await shopper('fulfillment-owner')
  const outsider = await shopper('fulfillment-outsider')
  const { order } = await createOrder(owner)
  const ref = order.reference
  const shipmentId = await draft(ref, 1)
  const customerPath = `/customer/orders/${ref}/fulfillment`
  expect((await send(customerPath, 'GET', outsider)).statusCode).toBe(404)
  expect((await send(desk(ref), 'GET', owner)).statusCode).toBe(401)
  expect((await send(customerPath, 'GET', owner)).json().shipments).toHaveLength(0)
  const pdfPath = desk(ref) + '/' + shipmentId
  for (const file of ['packing', 'picking']) {
    expect((await send(pdfPath + '/' + file, 'GET', owner)).statusCode).toBe(401)
    const print = await send(pdfPath + '/' + file, 'GET', inventory)
    expect(print.statusCode, print.body.slice(0,150)).toBe(200)
    expect(print.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')
    expect(print.headers['cache-control']).toBe('no-store')
  }
  await stage(ref, shipmentId, 'dispatch')
  const tracking = (await send(customerPath, 'GET', owner)).json()
  expect(tracking.shipments[0].status).toBe('dispatched')
  expect(tracking.shipments[0].lines[0].location).toBeUndefined()
  expect(tracking.events[0].staffId).toBeUndefined()
  const guest = await createOrder()
  expect((await send('/orders/guest/fulfillment', 'POST', '', { reference: guest.order.reference, code: 'x'.repeat(43) })).statusCode).toBe(404)
  expect((await send('/orders/guest/fulfillment', 'POST', '', { reference: guest.order.reference, code: guest.guestCode })).statusCode).toBe(200)
  const [ticket] = await db.select().from(aftercareCases).where(eq(aftercareCases.kind, 'rto'))
  expect(ticket).toBeUndefined()
  await expect(db.delete(fulfillmentEvents)).rejects.toMatchObject({ cause: { code: '23514' } })
})

it('serializes a dispatch against a physical count of the same stock location', async () => {
  const { order } = await createOrder()
  const ref = order.reference
  const shipmentId = await draft(ref, 1)
  const initial = await balance()
  const [dispatch, count] = await Promise.all([run(ref, { action: 'dispatch', shipmentId }),
    send('/staff/inventory/reconciliations', 'POST', inventory, { operationId: randomUUID(), skuId,
      locationId: initial.locationId, expected: initial.onHand, counted: initial.onHand, reason: 'Synthetic simultaneous count' })])
  expect(dispatch.statusCode, dispatch.body).toBe(201)
  expect([201, 409]).toContain(count.statusCode)
  if (count.statusCode === 409) expect(count.json().code).toBe('STALE_BALANCE')
  expect(await balance()).toMatchObject({ onHand: initial.onHand - 1, reserved: 0, allocated: 0 })
})

it('releases a partial cancellation from a reservation before confirming the remainder', async () => {
  const { order, guestCode } = await createOrder('', 2, false)
  const ref = order.reference
  expect(await balance()).toMatchObject({ onHand: 8, reserved: 2, allocated: 0 })
  const cancellation = await request(ref, guestCode, 'cancellation', 1)
  expect(cancellation.statusCode, cancellation.body).toBe(201)
  await caseAction(ref, cancellation.json().caseId, 'approve_case')
  expect(await balance()).toMatchObject({ onHand: 8, reserved: 1, allocated: 0 })
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  expect(await balance()).toMatchObject({ onHand: 8, reserved: 0, allocated: 1 })
  expect((await view(ref)).cancellationItems[0]).toMatchObject({ pickable: 1, cancelled: 1 })
})

it('keeps drafted pieces available when cancelling only the unpicked remainder', async () => {
  const { order, guestCode } = await createOrder('', 2)
  const ref = order.reference
  const shipmentId = await draft(ref, 1)
  const item = await request(ref, guestCode, 'cancellation', 1)
  expect(item.statusCode, item.body).toBe(201)
  await caseAction(ref, item.json().caseId, 'approve_case')
  const current = await view(ref)
  expect(current.shipments[0]).toMatchObject({ id: shipmentId, status: 'draft' })
  expect(current.cancellationItems[0]).toMatchObject({ pickable: 0, cancelled: 1 })
  await stage(ref, shipmentId, 'dispatch')
  expect(await balance()).toMatchObject({ onHand: 7, allocated: 0 })
})

it('shows no stock allocations after staff releases an entire order', async () => {
  const { order } = await createOrder()
  const cancelled = await transition(order.reference, 'cancel')
  expect(cancelled.statusCode, cancelled.body).toBe(200)
  expect(await balance()).toMatchObject({ onHand: 8, reserved: 0, allocated: 0 })
  expect(cancelled.json().allocations).toEqual([])
  expect(await orderDetail(order.reference)).toMatchObject({ inventoryState: 'released', allocations: [] })
})

it('rejects a stale repeatable-read payment after an inspection changes the balance', async () => {
  const { order, guestCode } = await createOrder('', 2)
  const ref = order.reference
  const shipmentId = await draft(ref, 1)
  await stage(ref, shipmentId, 'dispatch')
  await stage(ref, shipmentId, 'deliver')
  const { rows: [{ order_id: orderId, staff_id: staffId }] } = await pool.query(`select o.id order_id, s.id staff_id
    from customer_orders o cross join staff_users s where o.reference=$1 and s.role='admin'`, [ref])
  const receipt = await pool.connect()
  try {
    await receipt.query('begin isolation level repeatable read')
    await receipt.query('select credit_paise from fulfillment_credits where order_id=$1', [orderId])
    const aftercare = await request(ref, guestCode, 'return', 1, shipmentId)
    expect(aftercare.statusCode, aftercare.body).toBe(201)
    const ticket = aftercare.json().caseId
    await caseAction(ref, ticket, 'approve_case')
    await caseAction(ref, ticket, 'receive_case')
    await caseAction(ref, ticket, 'inspect_case', [{ skuId, sellable: 0, damaged: 1, nonSellable: 0 }])
    await expect(receipt.query(`insert into payment_entries(order_id, operation_id, kind, amount_paise, method, record_reference, reason, staff_id)
      values ($1, $2, 'payment', $3, 'cash', 'AUDIT-STALE', 'Test aftercare synchronization', $4)`,
    [orderId, randomUUID(), order.totals.totalPaise, staffId])).rejects.toMatchObject({ code: '40001' })
  } finally { await receipt.query('rollback'); receipt.release() }
  expect(await db.select().from(paymentEntries)).toHaveLength(0)
  expect((await record(ref, entry('payment', order.totals.totalPaise))).json().code).toBe('OVERPAYMENT')
})

it('does not approve a cancellation after waiting on a stock lock past the reservation deadline', async () => {
  const short = await createApp(db, config(policy, { ...checkout, reservationSeconds: 3 }))
  const cookie = await bag('', 2)
  const offer = await send('/checkout/quotes', 'POST', cookie, quoteInput, short)
  const placed = await send('/checkout/orders', 'POST', cookie, { quoteId: offer.json().id }, short)
  expect(placed.statusCode, placed.body).toBe(201)
  const { order, guestCode } = placed.json<{ order: OrderDetail; guestCode: string }>()
  const ask = await request(order.reference, guestCode, 'cancellation', 1)
  expect(ask.statusCode, ask.body).toBe(201)
  const scout = await pool.connect()
  let pending: ReturnType<typeof run> | undefined
  try {
    await scout.query('begin')
    await scout.query('select sku_id from stock_balances where sku_id=$1 for update', [skuId])
    pending = run(order.reference, { action: 'approve_case', caseId: ask.json().caseId, reason: 'Audit timed cancellation' })
    let waiting = false
    for (let step = 0; step < 30 && !waiting; step++) {
      const result = await pool.query(`select 1 from pg_stat_activity where datname=current_database()
        and query like '%stock_balances%' and wait_event_type='Lock'`)
      waiting = !!result.rowCount
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(waiting, 'cancellation should be blocked on the balance row').toBe(true)
    await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(order.reservationExpiresAt) - Date.now()) + 30))
    await scout.query('commit')
    const outcome = await pending
    expect(outcome.statusCode, outcome.body).toBe(409)
    expect((await view(order.reference)).cases[0].status).toBe('requested')
    expect((await orderDetail(order.reference)).creditPaise).toBe(0)
    await expireOrders(db)
    expect((await orderDetail(order.reference)).status).toBe('expired')
    expect(await balance()).toMatchObject({ onHand: 8, reserved: 0, allocated: 0 })
  } finally { await scout.query('rollback'); scout.release(); await pending; await short.close() }
})

it('prefers unpicked stock across locations and preserves an eligible picking list', async () => {
  const firstId = '00000000-0000-4000-8000-000000000001'
  const primary = await balance()
  await db.update(stockBalances).set({ onHand: 1 }).where(eq(stockBalances.skuId, skuId))
  await pool.query('insert into stock_locations (id, code, name, online) values ($1,$2,$3,true)', [firstId, 'AUDIT-SOURCE', 'Audit source'])
  await db.insert(stockBalances).values({ locationId: firstId, skuId, onHand: 1 })
  const { order, guestCode } = await createOrder('', 2)
  const ref = order.reference
  const parcel = await draft(ref, 1)
  expect((await view(ref)).shipments[0].lines[0]).toMatchObject({ location: 'Audit source', quantity: 1 })
  const ask = await request(ref, guestCode, 'cancellation', 1)
  expect(ask.statusCode, ask.body).toBe(201)
  await caseAction(ref, ask.json().caseId, 'approve_case')
  const latest = await view(ref)
  expect(latest.shipments[0]).toMatchObject({ id: parcel, status: 'draft' })
  expect((await currentStock()).find(row => row.locationId === primary.locationId)).toMatchObject({ onHand: 1, allocated: 0 })
  expect((await currentStock()).find(row => row.locationId === firstId)).toMatchObject({ onHand: 1, allocated: 1 })
  await stage(ref, parcel, 'dispatch')
  expect((await currentStock()).find(row => row.locationId === firstId)).toMatchObject({ onHand: 0, allocated: 0 })
  expect((await currentStock()).find(row => row.locationId === primary.locationId)).toMatchObject({ onHand: 1, allocated: 0 })
})

it('reconciles an original-total payment racing a partial credit and serializes conflicting courier outcomes', async () => {
  const { order, guestCode } = await createOrder('', 2)
  const ref = order.reference
  const parcel = await draft(ref, 1)
  const ask = await request(ref, guestCode, 'cancellation', 1)
  expect(ask.statusCode, ask.body).toBe(201)
  const credit = order.snapshot.lines[0].unitPaise
  const payment = entry('payment', order.totals.totalPaise)
  const [approval, posting] = await Promise.all([run(ref, { action: 'approve_case', caseId: ask.json().caseId, reason: 'Audit concurrent credit' }), record(ref, payment)])
  expect(approval.statusCode, approval.body).toBe(201)
  expect([201, 409]).toContain(posting.statusCode)
  const charged = posting.statusCode === 201
  const response = await orderDetail(ref)
  expect(response.creditPaise).toBe(credit)
  expect(response.finance).toMatchObject({ refundedPaise: 0, refundDuePaise: charged ? credit : 0,
    outstandingPaise: charged ? 0 : order.totals.totalPaise - credit })
  if (charged) {
    expect((await record(ref, payment)).statusCode).toBe(200)
    expect((await record(ref, entry('refund', credit))).statusCode).toBe(201)
  } else {
    expect(posting.json().code).toBe('OVERPAYMENT')
    expect((await record(ref, entry('payment', order.totals.totalPaise - credit))).statusCode).toBe(201)
  }
  expect((await orderDetail(ref)).finance).toMatchObject({ outstandingPaise: 0, refundDuePaise: 0 })
  await stage(ref, parcel, 'dispatch')
  const outcomes = await Promise.all([run(ref, { action: 'deliver', shipmentId: parcel }),
    run(ref, { action: 'fail', shipmentId: parcel, reason: 'Audit competing courier event' })])
  expect(outcomes.map(outcome => outcome.statusCode).sort()).toEqual([201, 409])
  expect((await view(ref)).shipments[0].status).toBe(outcomes[0].statusCode === 201 ? 'delivered' : 'failed')
  expect(await balance()).toMatchObject({ onHand: 7, reserved: 0, allocated: 0 })
})

it('returns rejected quantities to eligibility and keeps a repeated request idempotent', async () => {
  const owner = await shopper('aftercare-owner')
  const outsider = await shopper('aftercare-outsider')
  const { order } = await createOrder(owner, 2)
  const ref = order.reference
  const id = await draft(ref, 2)
  await stage(ref, id, 'dispatch')
  await stage(ref, id, 'deliver')
  const path = `/customer/orders/${ref}/aftercare`
  const input = { operationId: randomUUID(), kind: 'return', shipmentId: id, reason: 'Audit customer aftercare', items: [{ skuId, quantity: 2 }] }
  expect((await send(path, 'POST', outsider, input)).statusCode).toBe(404)
  const outcomes = await Promise.all([send(path, 'POST', owner, input), send(path, 'POST', owner, input)])
  expect(outcomes.map(result => result.statusCode).sort()).toEqual([200, 201])
  const { caseId } = outcomes[0].json()
  const repeated = { ...input, operationId: randomUUID(), items: [{ skuId, quantity: 1 }] }
  expect((await send(path, 'POST', owner, repeated)).statusCode).toBe(409)
  await caseAction(ref, caseId, 'reject_case')
  expect((await send(path, 'POST', owner, repeated)).statusCode).toBe(201)
  expect((await send(path, 'POST', owner, input)).json()).toMatchObject({ caseId, replay: true })
  await db.insert(staffUsers).values({ email: 'aftercare-viewer@example.test', role: 'viewer', passwordHash: hash })
  const viewer = cookieOf(await send('/staff/session', 'POST', '', { email: 'aftercare-viewer@example.test', password }), 'staff')
  expect((await send(desk(ref), 'GET', viewer)).statusCode).toBe(403)
  expect((await send(`${desk(ref)}/${id}/packing`, 'GET', viewer)).statusCode).toBe(403)
})

it.each(['return', 'exchange'])('applies a three-day %s window from delivery', async kind => {
  const settings = (await send('/staff/store-settings', 'GET', admin)).json()
  Object.assign(settings.policies.delivery, { returnDays: 3, exchangeDays: 3 })
  const saved = await app.inject({
    method: 'PUT', url: '/api/v1/staff/store-settings', headers: { origin, cookie: admin }, payload: settings,
  })
  expect(saved.statusCode, saved.body).toBe(200)
  const owner = await shopper('three-day-' + kind)
  const { order } = await createOrder(owner)
  const shipmentId = await draft(order.reference, 1)
  await stage(order.reference, shipmentId, 'dispatch')
  await stage(order.reference, shipmentId, 'deliver')
  const path = '/customer/orders/' + order.reference + '/aftercare'
  const start = Date.now()
  const clock = vi.spyOn(Date, 'now')
  try {
    // Try the expired request first so an accepted request cannot mask the time check.
    for (const minutes of [4321, 4319]) {
      clock.mockReturnValue(start + minutes * 60000)
      const result = await send(path, 'POST', owner, {
        operationId: randomUUID(), kind, shipmentId, reason: 'Test delivery window', items: [{ skuId, quantity: 1 }],
      })
      expect(result.statusCode, result.body).toBe(minutes > 4320 ? 409 : 201)
      if (minutes > 4320) expect(result.body).toContain('outside the aftercare window')
    }
  } finally {
    clock.mockRestore()
  }
})
