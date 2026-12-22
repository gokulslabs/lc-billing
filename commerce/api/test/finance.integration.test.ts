import { createHmac, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { hashPassword } from '../auth/password.js'
import { staffUsers } from '../auth/schema.js'
import { skus } from '../catalog/schema.js'
import { loadConfig } from '../config.js'
import { connect } from '../db/index.js'
import { seedFullCatalogue } from '../db/seed-full.js'
import { paymentEntries, invoices } from '../finance/schema.js'
import { stockBalances } from '../inventory/schema.js'
import { orders } from '../orders/schema.js'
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
  LC_CHECKOUT_POLICY: JSON.stringify(rules), ...(finance ? { LC_FINANCE_POLICY: JSON.stringify(finance) } : {}),
})
const app = await createApp(db, config(policy))
const closed = await createApp(db, config(undefined))
const alternate = await createApp(db, config({ ...policy, codEnabled: false,
  invoice: { name: 'Different Seller', address: ['New Address'] } }, { ...checkout, merchandiseTaxBps: 0, deliveryTaxBps: 0 }))
let admin = ''
let inventory = ''
let staffId = ''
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
async function bag(owner: string) {
  const cookie = owner || cookieOf(await send('/shop/cart'), 'guest')
  const response = await send('/shop/cart/lines', 'POST', cookie, { skuId, quantity: 1 })
  expect(response.statusCode, response.body).toBe(200)
  return cookie
}
async function createOrder(owner = '', confirm = true) {
  const cookie = await bag(owner)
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
const invoicePath = (ref: string) => `/staff/orders/${ref}/invoice`
const transition = (ref: string, action: string) => send(`/staff/orders/${ref}/transition`, 'POST', inventory,
  { action, ...(action === 'cancel' ? { reason: 'Synthetic order cancelled' } : {}) })
const orderDetail = async (ref: string) => (await send(`/staff/orders/${ref}`, 'GET', inventory)).json<OrderDetail>()
const entry = (kind: 'payment' | 'refund', amountPaise: number, recordReference = randomUUID().toUpperCase()) =>
  ({ kind, amountPaise, recordReference, operationId: randomUUID(), method: 'cash', reason: 'Verified external receipt' })
const reverse = (reversesId: string) => ({ kind: 'reversal', operationId: randomUUID(), reversesId, reason: 'Corrected offline record' })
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
  ;[{ id: skuId }] = await db.select({ id: skus.id }).from(skus).where(eq(skus.code, 'LC-MEHER-SAGE-M'))
  const staff = await db.insert(staffUsers).values((['admin', 'inventory'] as const).map(role => ({
    email: `finance-${role}@example.test`, role, passwordHash: hash,
  }))).returning()
  staffId = staff[0].id
  admin = cookieOf(await send('/staff/session', 'POST', '', { email: staff[0].email, password }), 'staff')
  inventory = cookieOf(await send('/staff/session', 'POST', '', { email: staff[1].email, password }), 'staff')
})
afterAll(async () => { await app.close(); await closed.close(); await alternate.close(); await pool.end() })

it('binds COD to the quote, rejects disabled COD and preserves an already submitted order on replay', async () => {
  const cookie = await bag('')
  expect((await send('/checkout/status')).json()).toEqual({ enabled: true, codEnabled: true })
  expect((await send('/checkout/status', 'GET', '', undefined, closed)).json()).toEqual({ enabled: true, codEnabled: false })
  expect((await send('/checkout/quotes', 'POST', cookie, quoteInput, closed)).json().code).toBe('COD_UNAVAILABLE')
  const offer = (await send('/checkout/quotes', 'POST', cookie, quoteInput)).json()
  const submit = { quoteId: offer.id }
  expect((await send('/checkout/orders', 'POST', cookie, submit, alternate)).json().code).toBe('COD_UNAVAILABLE')
  const first = await send('/checkout/orders', 'POST', cookie, submit)
  expect(first.statusCode, first.body).toBe(201)
  const again = await send('/checkout/orders', 'POST', cookie, submit, closed)
  expect(again.statusCode, again.body).toBe(200)
  expect(again.json().order).toMatchObject({ paymentMethod: 'cod', paymentState: 'unpaid', status: 'pending_confirmation' })
  expect(await db.select().from(paymentEntries)).toHaveLength(0)
})

it('records exact partial payments and idempotent replays without moving stock', async () => {
  const { order } = await createOrder()
  const stock = await currentStock()
  const { reference, totals } = order
  const operation = entry('payment', 123457, 'CASH-PARTIAL')
  const responses = await Promise.all([record(reference, operation), record(reference, operation), record(reference, operation)])
  expect(responses.map(row => row.statusCode).sort(), responses.map(row => row.body).join('\n')).toEqual([200, 200, 201])
  expect(new Set(responses.map(row => row.json().id)).size).toBe(1)
  expect((await record(reference, { ...operation, amountPaise: 1 })).json().code).toBe('PAYMENT_REPLAY_CONFLICT')
  expect((await orderDetail(reference)).finance).toEqual({ collectedPaise: 123457, refundedPaise: 0,
    netPaise: 123457, outstandingPaise: totals.totalPaise - 123457, refundDuePaise: 0 })
  expect((await orderDetail(reference)).paymentState).toBe('partially_paid')
  expect((await record(reference, entry('payment', 1, 'CASH-PARTIAL'))).json().code).toBe('DUPLICATE_RECORD_REFERENCE')
  expect((await record(reference, { ...entry('payment', 1), method: 'other' })).json().code).toBe('METHOD_DISABLED')
  expect((await record(reference, { ...entry('payment', 1), reason: '   ' })).statusCode).toBe(400)
  expect((await record(reference, entry('payment', totals.totalPaise - 123457))).statusCode).toBe(201)
  expect(await orderDetail(reference)).toMatchObject({ status: 'confirmed', paymentState: 'paid', finance: { outstandingPaise: 0 } })
  expect(await currentStock()).toEqual(stock)
})

it('rejects competing overpayments, duplicate references on different orders and excessive concurrent refunds', async () => {
  const { order } = await createOrder()
  const ref = order.reference
  const total = order.totals.totalPaise
  const receipts = [entry('payment', total), entry('payment', total)]
  const results = await Promise.all(receipts.map(item => record(ref, item)))
  expect(results.map(result => result.statusCode).sort(), results.map(result => result.body).join('\n')).toEqual([201, 409])
  expect(results.find(result => result.statusCode === 409)?.json().code).toBe('OVERPAYMENT')
  const other = await createOrder()
  const sameRef = receipts[results.findIndex(result => result.statusCode === 201)].recordReference
  expect((await record(other.order.reference, entry('payment', 1, sameRef))).json().code).toBe('DUPLICATE_RECORD_REFERENCE')
  const refunds = await Promise.all([record(ref, entry('refund', total)), record(ref, entry('refund', total))])
  expect(refunds.map(result => result.statusCode).sort()).toEqual([201, 409])
  expect(refunds.find(result => result.statusCode === 409)?.json().code).toBe('INSUFFICIENT_FUNDS')
  expect(await orderDetail(ref)).toMatchObject({ paymentState: 'refunded', finance: { refundedPaise: total, outstandingPaise: total } })
  expect(await db.select().from(paymentEntries)).toHaveLength(2)
})

it('keeps cancellations and refunds independent and settles a closed order in partial refunds', async () => {
  const { order } = await createOrder('', false)
  const ref = order.reference
  expect((await record(ref, entry('payment', 10))).json().code).toBe('PAYMENT_ORDER_STATUS')
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  expect((await record(ref, entry('payment', 10001))).statusCode).toBe(201)
  const stock = await currentStock()
  expect((await transition(ref, 'cancel')).statusCode).toBe(200)
  expect(await orderDetail(ref)).toMatchObject({ status: 'cancelled', inventoryState: 'released', paymentState: 'partially_paid',
    finance: { outstandingPaise: 0, refundDuePaise: 10001 } })
  expect((await currentStock())[0]).toMatchObject({ onHand: stock[0].onHand, allocated: 0, reserved: 0 })
  expect((await record(ref, entry('payment', 1))).json().code).toBe('PAYMENT_ORDER_STATUS')
  const first = entry('refund', 1)
  expect((await record(ref, first)).statusCode).toBe(201)
  expect((await record(ref, first, closed)).statusCode).toBe(200)
  expect(await orderDetail(ref)).toMatchObject({ paymentState: 'partially_refunded', finance: { refundDuePaise: 10000 } })
  expect((await record(ref, entry('refund', 10000))).statusCode).toBe(201)
  expect(await orderDetail(ref)).toMatchObject({ paymentState: 'refunded', finance: { refundDuePaise: 0, outstandingPaise: 0 } })
})

it('reverses one original entry once and retains the immutable audit trail', async () => {
  const { order } = await createOrder()
  const ref = order.reference
  const received = (await record(ref, entry('payment', 10000))).json().id
  const refunded = (await record(ref, entry('refund', 6000))).json().id
  expect((await record(ref, reverse(received))).json().code).toBe('INSUFFICIENT_FUNDS')
  const attempts = await Promise.all([record(ref, reverse(refunded)), record(ref, reverse(refunded))])
  expect(attempts.map(result => result.statusCode).sort()).toEqual([201, 409])
  expect(attempts.find(result => result.statusCode === 409)?.json().code).toBe('ALREADY_REVERSED')
  expect((await record(ref, reverse(attempts.find(result => result.statusCode === 201)?.json().id))).json().code).toBe('INVALID_REVERSAL')
  const other = await createOrder()
  expect((await record(other.order.reference, reverse(received))).json().code).toBe('INVALID_REVERSAL')
  expect((await record(ref, reverse(received))).statusCode).toBe(201)
  const ledger = (await send(financePath(ref), 'GET', admin)).json().entries
  expect(ledger).toHaveLength(4)
  expect(ledger.every((row: { staffId: string }) => row.staffId === staffId)).toBe(true)
  expect(await orderDetail(ref)).toMatchObject({ paymentState: 'unpaid', finance: { collectedPaise: 0, refundedPaise: 0 } })
  await expect(db.update(paymentEntries).set({ amountPaise: 1 }).where(eq(paymentEntries.id, received))).rejects.toMatchObject({ cause: { code: '23514' } })
  await expect(db.delete(paymentEntries).where(eq(paymentEntries.id, received))).rejects.toMatchObject({ cause: { code: '23514' } })
})

it('serializes cancellation with recording and rolls back an interrupted payment transaction', async () => {
  const { order } = await createOrder()
  const ref = order.reference
  const [orderRow] = await db.select().from(orders).where(eq(orders.reference, ref))
  await expect(db.transaction(async tx => {
    await tx.insert(paymentEntries).values({ ...entry('payment', 123), method: 'cash', orderId: orderRow.id, staffId })
    throw new Error('Interrupted before commit')
  })).rejects.toThrow('Interrupted before commit')
  expect(await db.select().from(paymentEntries)).toHaveLength(0)
  const [cancelled, paid] = await Promise.all([transition(ref, 'cancel'), record(ref, entry('payment', 123))])
  expect(cancelled.statusCode).toBe(200)
  expect([201, 409]).toContain(paid.statusCode)
  const retained = paid.statusCode === 201 ? 123 : 0
  expect(await orderDetail(ref)).toMatchObject({ status: 'cancelled', inventoryState: 'released',
    finance: { collectedPaise: retained, outstandingPaise: 0, refundDuePaise: retained } })
})

it('rejects a direct concurrent repeatable-read writer with a stale balance', async () => {
  const { order } = await createOrder()
  const [{ id }] = await db.select({ id: orders.id }).from(orders).where(eq(orders.reference, order.reference))
  const intent = { orderId: id, staffId, amountPaise: order.totals.totalPaise, method: 'cash' as const }
  const earlier = await pool.connect()
  const stale = await pool.connect()
  try {
    await earlier.query('begin isolation level repeatable read')
    await stale.query('begin isolation level repeatable read')
    await stale.query('select * from payment_entries where order_id = $1', [id])
    const insert = `insert into payment_entries (order_id, staff_id, kind, amount_paise, method, record_reference, operation_id, reason)
      values ($1, $2, 'payment', $3, $4, $5, gen_random_uuid(), 'Direct concurrency check')`
    await earlier.query(insert, [id, staffId, intent.amountPaise, intent.method, 'DIRECT-ONE'])
    await earlier.query('commit')
    await expect(stale.query(insert, [id, staffId, intent.amountPaise, intent.method, 'DIRECT-TWO'])).rejects.toMatchObject({ code: '40001' })
  } finally { await earlier.query('rollback'); await stale.query('rollback'); earlier.release(); stale.release() }
  expect(await db.select().from(paymentEntries)).toHaveLength(1)
})

it('issues one immutable staging invoice and limits access to its owner, guest receipt or admin', async () => {
  const owner = await shopper('invoice-owner')
  const outsider = await shopper('invoice-outsider')
  const { order } = await createOrder(owner, false)
  const ref = order.reference
  expect((await send(invoicePath(ref), 'POST', admin)).json().code).toBe('INVOICE_ORDER_STATUS')
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  expect((await send(financePath(ref), 'GET', inventory)).statusCode).toBe(403)
  expect((await send(financePath(ref), 'POST', outsider, entry('payment', 1))).statusCode).toBe(401)
  expect((await send(invoicePath(ref), 'POST', inventory)).statusCode).toBe(403)
  const results = await Promise.all([send(invoicePath(ref), 'POST', admin), send(invoicePath(ref), 'POST', admin)])
  expect(results.map(result => result.statusCode).sort()).toEqual([200, 201])
  const number = results[0].json().invoiceNumber
  expect(number).toMatch(/^LC-STG-\d{8}$/)
  const [stored] = await db.select().from(invoices)
  expect(stored.seller).toEqual(policy.invoice)
  expect((await send(invoicePath(ref), 'POST', admin, undefined, alternate)).json().invoiceNumber).toBe(number)
  expect(await orderDetail(ref)).toMatchObject({ invoiceNumber: number, paymentState: 'unpaid' })
  const ownPath = `/customer/orders/${ref}/invoice`
  expect((await send(ownPath)).statusCode).toBe(401)
  expect((await send(ownPath, 'GET', outsider)).statusCode).toBe(404)
  const fakeGuest = createHmac('sha256', secret).update('guest-order:' + ref).digest('base64url')
  expect((await send('/orders/guest/invoice', 'POST', '', { reference: ref, code: fakeGuest })).statusCode).toBe(404)
  const pdf = await send(ownPath, 'GET', owner, undefined, alternate)
  expect(pdf.statusCode, pdf.body.slice(0, 100)).toBe(200)
  expect(pdf.headers).toMatchObject({ 'content-type': 'application/pdf', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${number}.pdf"` })
  expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')
  expect(pdf.rawPayload.toString('latin1')).toMatch(/\/Count 1\b/)
  expect((await transition(ref, 'cancel')).statusCode).toBe(200)
  expect((await send(ownPath, 'GET', owner)).statusCode).toBe(200)
  await expect(db.update(invoices).set({ seller: { ...policy.invoice, name: 'Changed' } })).rejects.toMatchObject({ cause: { code: '23514' } })
  const guest = await createOrder()
  expect((await send(invoicePath(guest.order.reference), 'POST', admin)).statusCode).toBe(201)
  expect((await send('/orders/guest/invoice', 'POST', '', { reference: guest.order.reference, code: 'X'.repeat(43) })).statusCode).toBe(404)
  expect((await send('/orders/guest/invoice', 'POST', '', { reference: guest.order.reference, code: guest.guestCode })).statusCode).toBe(200)
})

it('reconciles signed correction flows and current balances at India-local report boundaries', async () => {
  const active = await createOrder()
  const closedOrder = await createOrder()
  const [{ id }] = await db.select({ id: orders.id }).from(orders).where(eq(orders.reference, closedOrder.order.reference))
  await db.insert(paymentEntries).values({ ...entry('payment', 90001), method: 'cash', orderId: id, staffId,
    recordedAt: new Date('2025-06-30T18:29:59Z') })
  const [{ id: refund }] = await db.insert(paymentEntries).values({ ...entry('refund', 2222), method: 'cash', orderId: id, staffId,
    recordedAt: new Date('2025-06-30T18:30:00Z') }).returning({ id: paymentEntries.id })
  await db.insert(paymentEntries).values({ ...reverse(refund), amountPaise: 2222, kind: 'reversal', orderId: id, staffId,
    recordedAt: new Date('2025-07-01T18:30:00Z') })
  expect((await transition(closedOrder.order.reference, 'cancel')).statusCode).toBe(200)
  const report = (day: string, who = admin) => send(`/staff/finance/report?start=${day}&end=${day}`, 'GET', who)
  expect((await report('2025-06-30')).json()).toMatchObject({ collectionsPaise: 90001, refundsPaise: 0 })
  expect((await report('2025-07-01')).json()).toMatchObject({ collectionsPaise: 0, refundsPaise: 2222 })
  expect((await report('2025-07-02')).json()).toMatchObject({ collectionsPaise: 0, refundsPaise: -2222,
    outstandingPaise: active.order.totals.totalPaise, refundDuePaise: 90001, salesCount: 0 })
  const localDay = active.order.createdAt && new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', dateStyle: 'short' }).format(new Date(active.order.createdAt))
  expect((await report(localDay)).json()).toMatchObject({ salesCount: 1, salesPaise: active.order.totals.totalPaise })
  expect((await report('2025-07-01', inventory)).statusCode).toBe(403)
  expect((await report('0000-01-01')).statusCode).toBe(400)
  expect((await send('/staff/finance/report?start=2025-07-02&end=2025-07-01', 'GET', admin)).statusCode).toBe(400)
  const rows = await db.select().from(paymentEntries).where(and(eq(paymentEntries.orderId, id), eq(paymentEntries.staffId, staffId)))
  expect(rows).toHaveLength(3)
})

it('reports a settled balance after recollection and rejects a competing refund reversal', async () => {
  const { order } = await createOrder()
  const ref = order.reference
  const total = order.totals.totalPaise
  const allocated = await currentStock()
  expect((await record(ref, entry('payment', total))).statusCode).toBe(201)
  const refund = await record(ref, entry('refund', 1234))
  expect(refund.statusCode).toBe(201)
  expect(await orderDetail(ref)).toMatchObject({ paymentState: 'partially_refunded', finance: { outstandingPaise: 1234 } })
  expect((await transition(ref, 'process')).statusCode).toBe(200)
  const replacement = await record(ref, entry('payment', 1234))
  expect(replacement.statusCode).toBe(201)
  const blocked = await record(ref, reverse(refund.json().id))
  expect(blocked.json().code).toBe('OVERPAYMENT')
  expect(await db.select().from(paymentEntries)).toHaveLength(3)
  expect(await currentStock()).toEqual(allocated)
  expect(await orderDetail(ref)).toMatchObject({ status: 'processing', paymentState: 'paid',
    finance: { collectedPaise: total + 1234, refundedPaise: 1234, netPaise: total, outstandingPaise: 0 } })
})

it('commits exactly one coverage-consuming operation when cancellation, refund and reversal contend', async () => {
  const { order } = await createOrder()
  const ref = order.reference
  expect((await transition(ref, 'process')).statusCode).toBe(200)
  const paid = await record(ref, entry('payment', 12345))
  expect(paid.statusCode).toBe(201)
  const commands = await Promise.all([
    transition(ref, 'cancel'), record(ref, entry('refund', 12345)), record(ref, reverse(paid.json().id)),
  ])
  expect(commands[0].statusCode).toBe(200)
  expect(commands.slice(1).map(row => row.statusCode).sort()).toEqual([201, 409])
  expect(commands.slice(1).find(row => row.statusCode === 409)?.json().code).toBe('INSUFFICIENT_FUNDS')
  expect(await orderDetail(ref)).toMatchObject({ status: 'cancelled', inventoryState: 'released',
    finance: { netPaise: 0, outstandingPaise: 0, refundDuePaise: 0 } })
  expect(await db.select().from(paymentEntries)).toHaveLength(2)
  expect((await currentStock())[0]).toMatchObject({ reserved: 0, allocated: 0 })
})

it('allocates distinct invoice numbers and retains exact PDF content after seller and SKU policy changes', async () => {
  const first = (await createOrder()).order
  const second = (await createOrder()).order
  const responses = await Promise.all([first, second].map(order => send(invoicePath(order.reference), 'POST', admin)))
  expect(responses.map(result => result.statusCode)).toEqual([201, 201])
  expect(new Set(responses.map(result => result.json().invoiceNumber)).size).toBe(2)
  const oldPdf = await send(invoicePath(first.reference), 'GET', admin)
  expect(oldPdf.statusCode).toBe(200)
  await db.update(skus).set({ pricePaise: 17, color: 'Updated shade' }).where(eq(skus.id, skuId))
  expect((await transition(first.reference, 'cancel')).statusCode).toBe(200)
  const freshPdf = await send(invoicePath(first.reference), 'GET', admin, undefined, alternate)
  expect(freshPdf.statusCode).toBe(200)
  expect(freshPdf.rawPayload.equals(oldPdf.rawPayload)).toBe(true)
  expect((await send(invoicePath(first.reference), 'POST', admin, undefined, alternate)).json()).toEqual({
    invoiceNumber: responses[0].json().invoiceNumber, replay: true,
  })
})

it('rounds merchandise and delivery independently at half a paise and preserves the snapshot on issue', async () => {
  const half = await createApp(db, config(policy, {
    ...checkout, deliveryPaise: 1, freeDeliveryAtPaise: null, merchandiseTaxBps: 10000, deliveryTaxBps: 10000,
  }))
  try {
    await db.update(skus).set({ pricePaise: 3 }).where(eq(skus.id, skuId))
    const cookie = await bag('')
    const offer = await send('/checkout/quotes', 'POST', cookie, quoteInput, half)
    expect(offer.statusCode, offer.body).toBe(201)
    // 3 × 1/2 rounds to 2 paise and 1 × 1/2 rounds to 1 paise.
    const expected = { merchandisePaise: 3, deliveryPaise: 1, includedTaxPaise: 3, totalPaise: 4, currency: 'INR' }
    expect(offer.json().snapshot.totals).toEqual(expected)
    const placed = await send('/checkout/orders', 'POST', cookie, { quoteId: offer.json().id }, half)
    expect(placed.statusCode, placed.body).toBe(201)
    expect(placed.json().order.totals).toEqual(expected)
    const ref = placed.json().order.reference
    expect((await transition(ref, 'confirm')).statusCode).toBe(200)
    expect((await send(invoicePath(ref), 'POST', admin)).statusCode).toBe(201)
    expect((await record(ref, entry('payment', 5))).json().code).toBe('OVERPAYMENT')
    expect((await record(ref, entry('payment', 4))).statusCode).toBe(201)
    const receipt = await orderDetail(ref)
    expect(receipt.totals).toEqual(expected)
    expect(receipt.snapshot.tax).toEqual({ merchandiseTaxBps: 10000, deliveryTaxBps: 10000, inclusive: true })
  } finally { await half.close() }
})

it('rolls back every ledger row in a rejected multi-row write', async () => {
  const { order } = await createOrder()
  const [{ id }] = await db.select({ id: orders.id }).from(orders).where(eq(orders.reference, order.reference))
  const total = order.totals.totalPaise
  const initial = await currentStock()
  await expect(db.insert(paymentEntries).values([
    { ...entry('payment', total), orderId: id, staffId, method: 'cash' },
    { ...entry('payment', 1), orderId: id, staffId, method: 'cash' },
  ])).rejects.toMatchObject({ cause: { constraint: 'payment_order_total' } })
  expect(await db.select().from(paymentEntries)).toHaveLength(0)
  expect(await currentStock()).toEqual(initial)
  expect(await orderDetail(order.reference)).toMatchObject({ paymentState: 'unpaid', finance: { outstandingPaise: total } })
})
