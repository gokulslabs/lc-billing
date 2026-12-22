import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { hashPassword } from '../auth/password.js'
import { staffUsers } from '../auth/schema.js'
import { products, skus } from '../catalog/schema.js'
import { loadConfig } from '../config.js'
import { addresses, customers } from '../customer/schema.js'
import { connect } from '../db/index.js'
import { seedFullCatalogue } from '../db/seed-full.js'
import { stockBalances, stockLocations } from '../inventory/schema.js'
import { orderEvents, orders, quotes } from '../orders/schema.js'
import { cartReminders } from '../orders/schema.js'
import { deliverCartReminder } from '../orders/cart-mail.js'
import { expireOrders, transition } from '../orders/service.js'
import type { OrderDetail, QuoteView } from '../orders/contracts.js'

const url = process.env.TEST_DATABASE_URL
if (!url || !/^\/lc_[a-z0-9_]*test$/.test(new URL(url).pathname) ||
    !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Use a disposable loopback lc_*test database')
const { db, pool } = connect(url)
const origin = 'https://staging.example.com'
const password = 'phase four integration test only'
const rules = { deliveryPaise: 25000, freeDeliveryAtPaise: 3000000,
  merchandiseTaxBps: 500, deliveryTaxBps: 1800, reservationSeconds: 600, quoteSeconds: 180 }
const config = (policy = rules) => loadConfig({
  DATABASE_URL: url, PUBLIC_ORIGIN: origin, LOG_LEVEL: 'silent', LC_GUEST_ORDER_SECRET: '4'.repeat(64),
  LC_CHECKOUT_POLICY: JSON.stringify(policy),
})
const app = await createApp(db, config())
let inventory = ''
let viewer = ''
let sku: typeof skus.$inferSelect
let location: string
let shopperHash: string
let loginSequence = 10
let clientSequence = 60
const destination = { address: { recipientName: 'Mira Shopper', phone: '9876543210',
  addressLine1: '12 Sample Lane', addressLine2: '', city: 'Mumbai', state: 'Maharashtra', pinCode: '400001' } }
const quoteBody = { destination, email: 'guest@example.test' }
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'

function send(path: string, method: Method = 'GET', cookie = '', body?: object, target = app) {
  return target.inject({ url: '/api/v1' + path, method, remoteAddress: '127.0.0.' + clientSequence, headers: {
    ...(cookie ? { cookie } : {}), ...(method === 'GET' ? {} : { origin }),
  }, ...(body ? { payload: body } : {}) })
}
function cookieOf(result: Awaited<ReturnType<typeof send>>, name: string) {
  const raw = result.headers['set-cookie']
  return (Array.isArray(raw) ? raw : raw ? [raw] : []).find(value => value.startsWith(name + '='))?.split(';')[0] ?? ''
}
async function guest(quantity = 1) {
  const bag = cookieOf(await send('/shop/cart'), '__Host-lc_guest')
  const result = await send('/shop/cart/lines', 'POST', bag, { skuId: sku.id, quantity })
  expect(result.statusCode, result.body).toBe(200)
  return bag
}
async function quote(cookie: string, body: object = quoteBody, target = app) {
  const response = await send('/checkout/quotes', 'POST', cookie, body, target)
  expect(response.statusCode, response.body).toBe(201)
  return response.json<QuoteView>()
}
const place = (cookie: string, quoteId: string, target = app) => send('/checkout/orders', 'POST', cookie, { quoteId }, target)
const action = (ref: string, action: string, reason?: string, cookie = inventory) =>
  send('/staff/orders/' + ref + '/transition', 'POST', cookie, { action, reason })
const asOrder = (result: Awaited<ReturnType<typeof place>>) => result.json<{ order: OrderDetail; guestCode: string }>()
const balanceWhere = () => and(eq(stockBalances.skuId, sku.id), eq(stockBalances.locationId, location))
const balance = async () => (await db.select().from(stockBalances).where(balanceWhere()))[0]
const adjustment = (delta: number) => send('/staff/inventory/adjustments', 'POST', inventory,
  { skuId: sku.id, locationId: location, delta, reason: 'Verification adjustment', operationId: randomUUID() })

beforeAll(async () => {
  await migrate(db, { migrationsFolder: resolve('api/db/migrations') })
  shopperHash = await hashPassword(password)
})
beforeEach(async () => {
  clientSequence++
  await db.execute(sql`truncate catalog_bulk_batches, operations_audit, bespoke_fittings, shop_settings, promotions, fulfillment_events, aftercare_stock, aftercare_cases, shipment_stock, order_shipments, payment_entries, order_invoices, order_events, order_stock, customer_orders, cart_reminders, checkout_quotes, customer_wishlist, guest_wishlist,
    shop_cart_lines, shop_carts, customer_addresses, customer_sessions, guest_shopping_sessions, customer_users,
    catalog_audit, media_assets, categories, stock_movements, stock_balances, stock_locations, staff_challenges, staff_factors, staff_sessions, staff_users, skus, products, collections`)
  await seedFullCatalogue(db)
  ;[sku] = await db.select().from(skus).where(eq(skus.code, 'LC-MEHER-SAGE-M'))
  ;[{ id: location }] = await db.select({ id: stockLocations.id }).from(stockLocations).where(eq(stockLocations.online, true))
  await db.insert(staffUsers).values([
    { email: 'orders-inventory@example.test', role: 'inventory', passwordHash: shopperHash },
    { email: 'orders-viewer@example.test', role: 'viewer', passwordHash: shopperHash },
  ])
  for (const role of ['inventory', 'viewer']) {
    const session = await app.inject({ url: '/api/v1/staff/session', method: 'POST',
      remoteAddress: '127.0.0.' + loginSequence++,
      headers: { origin }, payload: { email: 'orders-' + role + '@example.test', password } })
    expect(session.statusCode, session.body).toBe(200)
    if (role === 'inventory') inventory = cookieOf(session, '__Host-lc_staff')
    else viewer = cookieOf(session, '__Host-lc_staff')
  }
}, 25000)
afterAll(async () => { await app.close(); await pool.end() })

it('sends one opted-in cart reminder and cancels it when checkout completes or consent is removed', async () => {
  const shopper = await guest()
  await quote(shopper, { ...quoteBody, cartReminder: true })
  expect(await db.select().from(cartReminders)).toHaveLength(1)
  await pool.query("update cart_reminders set due_at = now() - interval '1 minute'")
  const sent: string[] = []
  const sendMail = async (email: string, _subject: string, body: string) => { sent.push(email); expect(body).toContain('/checkout') }
  expect(await deliverCartReminder(pool, origin, sendMail)).toBe(true)
  expect(await deliverCartReminder(pool, origin, sendMail)).toBe(false)
  expect(sent).toEqual(['guest@example.test'])
  await quote(shopper, { ...quoteBody, cartReminder: true })
  expect((await db.select().from(cartReminders))[0].sentAt).not.toBeNull()

  const optedOut = await guest()
  await quote(optedOut, { ...quoteBody, cartReminder: true })
  await quote(optedOut, quoteBody)
  expect(await db.select().from(cartReminders)).toHaveLength(1)

  const ordered = await guest()
  const priced = await quote(ordered, { ...quoteBody, cartReminder: true })
  expect((await place(ordered, priced.id)).statusCode).toBe(201)
  expect(await db.select().from(cartReminders)).toHaveLength(1)
})

it('revalidates last-unit contention across guests and permits only one order', async () => {
  await db.update(stockBalances).set({ onHand: 1 }).where(balanceWhere())
  const first = await guest()
  const second = await guest()
  const a = await quote(first)
  const b = await quote(second)
  const responses = await Promise.all([place(first, a.id), place(second, b.id)])
  expect(responses.map(row => row.statusCode).sort()).toEqual([201, 409])
  expect(responses.find(row => row.statusCode === 409)?.json().code).toBe('STOCK_UNAVAILABLE')
  expect(await balance()).toMatchObject({ onHand: 1, reserved: 1, allocated: 0 })
  expect(await db.select().from(orders)).toHaveLength(1)
  const product = await send('/products/meher-lehenga')
  expect(product.json().skus.find((row: { id: string }) => row.id === sku.id).available).toBe(false)
})

it('replays one quote, keeps existing receipts readable during a checkout pause, and prevents duplicate holds', async () => {
  const customer = await guest()
  const priced = await quote(customer)
  expect(priced.snapshot.totals).toEqual({
    merchandisePaise: 2450000, deliveryPaise: 25000, totalPaise: 2475000, includedTaxPaise: 120481, currency: 'INR',
  })
  const responses = await Promise.all([place(customer, priced.id), place(customer, priced.id), place(customer, priced.id)])
  expect(responses.map(row => row.statusCode).sort()).toEqual([200, 200, 201])
  const result = asOrder(responses[0])
  expect(new Set(responses.map(response => asOrder(response).guestCode)).size).toBe(1)
  expect(result.order).toMatchObject({ status: 'pending_confirmation', paymentState: 'unpaid', inventoryState: 'reserved' })
  expect(await balance()).toMatchObject({ onHand: 3, reserved: 1 })
  expect(await db.select().from(orderEvents)).toHaveLength(1)
  expect((await send('/shop/cart', 'GET', customer)).json().items).toEqual([])
  expect((await place(await guest(), priced.id)).statusCode).toBe(404)
  expect((await send('/orders/guest', 'POST', '', { reference: result.order.reference, code: 'z'.repeat(43) })).statusCode).toBe(404)
  const accessed = await send('/orders/guest', 'POST', '', { reference: result.order.reference, code: result.guestCode })
  expect(accessed.json().snapshot).toEqual(priced.snapshot)
  const paused = await createApp(db, { ...config(), LC_CHECKOUT_POLICY: undefined })
  try {
    expect((await send('/checkout/quotes', 'POST', customer, quoteBody, paused)).statusCode).toBe(503)
    expect((await send('/orders/guest', 'POST', '', {
      reference: result.order.reference, code: result.guestCode,
    }, paused)).statusCode).toBe(200)
  } finally { await paused.close() }
})

it('rejects tampered totals, expired quotes, new prices, and a merged cart that exceeds stock', async () => {
  const client = await guest(2)
  const original = await quote(client)
  expect((await send('/checkout/orders', 'POST', client, { quoteId: original.id, totalPaise: 1 })).statusCode).toBe(400)
  await db.update(skus).set({ pricePaise: sku.pricePaise + 100 }).where(eq(skus.id, sku.id))
  expect((await place(client, original.id)).json().code).toBe('QUOTE_CHANGED')
  const newest = await quote(client)
  await db.update(quotes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(quotes.id, newest.id))
  expect((await place(client, newest.id)).json().code).toBe('QUOTE_EXPIRED')
  const account = await send('/customer/register', 'POST', client, { fullName: 'Mira Shopper', email: 'mira@example.test', password })
  const auth = cookieOf(account, '__Host-lc_customer')
  const another = await guest(2)
  const login = await send('/customer/session', 'POST', another + '; ' + auth, { email: 'mira@example.test', password })
  const signed = cookieOf(login, '__Host-lc_customer')
  expect((await send('/shop/cart', 'GET', signed)).json().items[0].quantity).toBe(4)
  expect((await send('/checkout/quotes', 'POST', signed, { destination })).json().code).toBe('STOCK_UNAVAILABLE')
  expect(await db.select().from(orders)).toHaveLength(0)
})

it('limits saved addresses and histories to the customer and keeps the snapshots immutable', async () => {
  const signed = await send('/customer/register', 'POST', await guest(), { email: 'owner@example.test', password, fullName: 'Mira Owner' })
  const cookie = cookieOf(signed, '__Host-lc_customer')
  const [other] = await db.insert(customers).values({ email: 'other@example.test', fullName: 'Other Customer', passwordHash: shopperHash }).returning()
  const [privateAddress] = await db.insert(addresses).values({ customerId: other.id, ...destination.address }).returning()
  expect((await send('/checkout/quotes', 'POST', cookie, { destination: { addressId: privateAddress.id } })).statusCode).toBe(404)
  expect((await send('/checkout/quotes', 'POST', cookie, { destination: { address: { ...destination.address, pinCode: '040001' } } })).statusCode).toBe(400)
  const own = await send('/customer/addresses', 'POST', cookie, destination.address)
  const priced = await quote(cookie, { destination: { addressId: own.json().id } })
  const result = asOrder(await place(cookie, priced.id))
  expect(result.guestCode).toBeNull()
  expect((await send('/customer/orders', 'GET', cookie)).json().items).toHaveLength(1)
  await db.update(addresses).set({ addressLine1: 'Updated after ordering' }).where(eq(addresses.id, own.json().id))
  await db.update(products).set({ name: 'Renamed after ordering' }).where(eq(products.id, sku.productId))
  const path = '/customer/orders/' + result.order.reference
  expect((await send(path, 'GET', cookie)).json().snapshot).toEqual(priced.snapshot)
  const otherLogin = await send('/customer/session', 'POST', '', { email: other.email, password })
  expect((await send(path, 'GET', cookieOf(otherLogin, '__Host-lc_customer'))).statusCode).toBe(404)
  expect((await send(path)).statusCode).toBe(401)
  await expect(db.update(orders).set({ snapshot: { ...priced.snapshot, email: 'changed@example.test' } }))
    .rejects.toMatchObject({ cause: { code: '23514' } })
  expect((await send(path, 'GET', cookie)).json().paymentState).toBe('unpaid')
  await expect(db.delete(orderEvents)).rejects.toMatchObject({ cause: { code: '23514' } })
})

it('confirms and processes once, protects committed counts, and releases an allocation once on cancellation', async () => {
  const guestCookie = await guest(2)
  const result = asOrder(await place(guestCookie, (await quote(guestCookie)).id))
  const ref = result.order.reference
  expect((await send('/staff/orders', 'GET', guestCookie)).statusCode).toBe(401)
  expect((await action(ref, 'confirm', undefined, viewer)).statusCode).toBe(403)
  expect((await action(ref, 'process')).statusCode).toBe(409)
  expect((await adjustment(-2)).json().code).toBe('STOCK_COMMITTED')
  const confirm = await Promise.all([action(ref, 'confirm'), action(ref, 'confirm')])
  expect(confirm.map(row => row.statusCode)).toEqual([200, 200])
  expect(await balance()).toMatchObject({ onHand: 3, reserved: 0, allocated: 2 })
  const reconciliation = await send('/staff/inventory/reconciliations', 'POST', inventory, {
    skuId: sku.id, locationId: location, expected: 3, counted: 1, reason: 'Count below allocation', operationId: randomUUID(),
  })
  expect(reconciliation.json().code).toBe('STOCK_COMMITTED')
  expect((await action(ref, 'process')).json().status).toBe('processing')
  const cancels = await Promise.all([action(ref, 'cancel', 'Customer request'), action(ref, 'cancel', 'Customer request')])
  expect(cancels.map(row => row.statusCode)).toEqual([200, 200])
  expect(cancels[0].json().events.map((event: { status: string }) => event.status)).toEqual(['pending_confirmation', 'confirmed', 'processing', 'cancelled'])
  expect(cancels[0].json().paymentState).toBe('unpaid')
  expect(await balance()).toMatchObject({ onHand: 3, reserved: 0, allocated: 0 })
  expect((await adjustment(-2)).statusCode).toBe(201)
})

it('expires an unconfirmed reservation once and prevents a late confirmation', async () => {
  const short = await createApp(db, config({ ...rules, reservationSeconds: 1 }))
  try {
    const customer = await guest()
    const result = asOrder(await place(customer, (await quote(customer, quoteBody, short)).id, short))
    await new Promise(resolve => setTimeout(resolve, 1100))
    await Promise.all([expireOrders(db), expireOrders(db), action(result.order.reference, 'confirm')])
    expect(await balance()).toMatchObject({ onHand: 3, reserved: 0, allocated: 0 })
    const current = await send('/staff/orders/' + result.order.reference, 'GET', inventory)
    expect(current.json()).toMatchObject({ status: 'expired', paymentState: 'unpaid', inventoryState: 'released' })
    expect(current.json().events.map((event: { status: string }) => event.status)).toEqual(['pending_confirmation', 'expired'])
    expect((await action(result.order.reference, 'cancel', 'Late cancellation')).statusCode).toBe(409)
  } finally { await short.close() }
})

it('splits an online allocation across locations and cancels pending stock without inventory drift', async () => {
  const [second] = await db.insert(stockLocations).values({ code: 'WEB-2', name: 'Second location', online: true }).returning()
  const [offline] = await db.insert(stockLocations).values({ code: 'OFF', name: 'Offline', online: false }).returning()
  await db.insert(stockBalances).values([{ skuId: sku.id, locationId: second.id, onHand: 1 }, { skuId: sku.id, locationId: offline.id, onHand: 10 }])
  const customer = await guest(4)
  const result = asOrder(await place(customer, (await quote(customer)).id))
  const committed = await db.select().from(stockBalances).where(eq(stockBalances.skuId, sku.id))
  expect(committed.map(row => row.reserved).sort()).toEqual([0, 1, 3])
  expect(committed.find(row => row.locationId === offline.id)?.reserved).toBe(0)
  expect((await action(result.order.reference, 'cancel', 'Staging verification complete')).json().status).toBe('cancelled')
  expect((await db.select().from(stockBalances).where(eq(stockBalances.skuId, sku.id))).map(row => row.reserved)).toEqual([0, 0, 0])
})

async function waitForDatabaseLock(table: 'stock_balances' | 'order_events') {
  for (let attempt = 0; attempt < 120; attempt++) {
    const result = await pool.query(
      "select pid from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like $1",
      ['%"' + table + '"%'],
    )
    if (result.rowCount) return result.rows[0].pid as number
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  throw new Error('The expected PostgreSQL lock wait was not observed')
}

it('checks the reservation deadline after waiting for competing inventory work', async () => {
  const short = await createApp(db, config({ ...rules, reservationSeconds: 3 }))
  try {
    const cookie = await guest()
    const submitted = asOrder(await place(cookie, (await quote(cookie, quoteBody, short)).id, short))
    let confirmation: ReturnType<typeof action> | undefined
    await db.transaction(async tx => {
      await tx.select().from(stockBalances).where(balanceWhere()).for('update')
      confirmation = action(submitted.order.reference, 'confirm')
      await waitForDatabaseLock('stock_balances')
      const expires = new Date(submitted.order.reservationExpiresAt).getTime()
      await new Promise(resolve => setTimeout(resolve, Math.max(0, expires - Date.now()) + 40))
    })
    const result = await confirmation!
    expect(result.statusCode, result.body).toBe(409)
    expect(result.json().code).toBe('RESERVATION_EXPIRED')
    const read = (await send('/staff/orders/' + submitted.order.reference, 'GET', inventory)).json()
    expect(read.events.map((event: { status: string }) => event.status)).toEqual(['pending_confirmation', 'expired'])
    expect(await balance()).toMatchObject({ onHand: 3, reserved: 0, allocated: 0 })
  } finally { await short.close() }
})

it('reads a receipt and its event history from one database snapshot during confirmation', async () => {
  const cookie = await guest()
  const submitted = asOrder(await place(cookie, (await quote(cookie)).id))
  let reading: ReturnType<typeof send> | undefined
  await db.transaction(async tx => {
    await tx.execute(sql`lock table order_events in access exclusive mode`)
    reading = send('/orders/guest', 'POST', '', { reference: submitted.order.reference, code: submitted.guestCode })
    await waitForDatabaseLock('order_events')
    const [order] = await tx.select().from(orders).where(eq(orders.reference, submitted.order.reference))
    const [actor] = await tx.select().from(staffUsers).where(eq(staffUsers.role, 'inventory'))
    await transition(tx, order, 'confirmed', actor.id)
  })
  const receipt = (await reading!).json<OrderDetail>()
  expect(receipt.events.at(-1)?.status).toBe(receipt.status)
  const latest = (await send('/staff/orders/' + submitted.order.reference, 'GET', inventory)).json<OrderDetail>()
  expect(latest.status).toBe('confirmed')
  expect(latest.events.at(-1)?.status).toBe('confirmed')
})

it('recovers the committed guest receipt after a lost response and restart with checkout paused', async () => {
  const guestCookie = await guest()
  const committed = await quote(guestCookie)
  const unsubmitted = await quote(guestCookie)
  const receipt = asOrder(await place(guestCookie, committed.id))
  const connection = connect(url)
  const paused = await createApp(connection.db, { ...config(), LC_CHECKOUT_POLICY: undefined })
  try {
    expect((await place(guestCookie, unsubmitted.id, paused)).statusCode).toBe(503)
    const replay = await place(guestCookie, committed.id, paused)
    expect(replay.statusCode, replay.body).toBe(200)
    expect(asOrder(replay)).toEqual(receipt)
    expect(await balance()).toMatchObject({ onHand: 3, reserved: 1, allocated: 0 })
  } finally { await paused.close(); await connection.pool.end() }
})

it('invalidates other quotes from a completed checkout even if the same SKU is added back', async () => {
  const cookie = await guest()
  const selected = await quote(cookie)
  const other = await quote(cookie)
  expect((await place(cookie, selected.id)).statusCode).toBe(201)
  expect((await send('/shop/cart/lines', 'POST', cookie, { skuId: sku.id, quantity: 1 })).statusCode).toBe(200)
  const stale = await place(cookie, other.id)
  expect(stale.statusCode, stale.body).toBe(409)
  expect(stale.json().code).toBe('QUOTE_EXPIRED')
  expect(await db.select().from(orders)).toHaveLength(1)
  expect((await send('/shop/cart', 'GET', cookie)).json().items[0].quantity).toBe(1)
})

it('rolls back the order, counters and audit if PostgreSQL rejects the final bag write, then retries the same quote', async () => {
  const cookie = await guest()
  const priced = await quote(cookie)
  await db.execute(sql`create function test_reject_checkout_cart() returns trigger language plpgsql as $$
    begin raise exception 'test rollback at the final checkout write'; end; $$`)
  try {
    await db.execute(sql`create trigger test_reject_checkout_cart before delete on shop_cart_lines
      for each row execute function test_reject_checkout_cart()`)
    expect((await place(cookie, priced.id)).statusCode).toBe(500)
    expect(await db.select().from(orders)).toHaveLength(0)
    expect(await db.select().from(orderEvents)).toHaveLength(0)
    expect(await db.execute(sql`select 1 from order_stock`).then(result => result.rowCount)).toBe(0)
    expect(await balance()).toMatchObject({ onHand: 3, reserved: 0, allocated: 0 })
    expect((await send('/shop/cart', 'GET', cookie)).json().items).toHaveLength(1)
  } finally { await db.execute(sql`drop function test_reject_checkout_cart() cascade`) }
  expect((await place(cookie, priced.id)).statusCode).toBe(201)
  expect((await place(cookie, priced.id)).statusCode).toBe(200)
  expect(await balance()).toMatchObject({ onHand: 3, reserved: 1, allocated: 0 })
})

it('recovers after the real PostgreSQL connection is terminated midway through submission', async () => {
  const cookie = await guest()
  const priced = await quote(cookie)
  let interrupted: ReturnType<typeof place> | undefined
  await db.transaction(async tx => {
    await tx.execute(sql`lock table order_events in share mode`)
    interrupted = place(cookie, priced.id)
    const pid = await waitForDatabaseLock('order_events')
    const killed = await tx.execute<{ terminated: boolean }>(sql`select pg_terminate_backend(${pid}) as terminated`)
    expect(killed.rows[0].terminated).toBe(true)
  })
  expect((await interrupted!).statusCode).toBe(500)
  expect(await db.select().from(orders)).toHaveLength(0)
  expect(await balance()).toMatchObject({ onHand: 3, reserved: 0, allocated: 0 })
  expect((await send('/shop/cart', 'GET', cookie)).json().items[0].quantity).toBe(1)
  const retry = await place(cookie, priced.id)
  expect(retry.statusCode, retry.body).toBe(201)
  expect(await db.select().from(orderEvents)).toHaveLength(1)
})

it('serializes cancellation and confirmation against a concurrent reconciliation', async () => {
  const cookie = await guest(2)
  const { order } = asOrder(await place(cookie, (await quote(cookie)).id))
  const [confirmed, cancelled, counted] = await Promise.all([
    action(order.reference, 'confirm'),
    action(order.reference, 'cancel', 'Concurrent count verification'),
    send('/staff/inventory/reconciliations', 'POST', inventory, {
      skuId: sku.id, locationId: location, expected: 3, counted: 1, reason: 'Concurrent physical count', operationId: randomUUID(),
    }),
  ])
  expect([200, 409]).toContain(confirmed.statusCode)
  expect(cancelled.statusCode).toBe(200)
  expect([201, 409]).toContain(counted.statusCode)
  const current = (await send('/staff/orders/' + order.reference, 'GET', inventory)).json<OrderDetail>()
  expect(current).toMatchObject({ status: 'cancelled', paymentState: 'unpaid', inventoryState: 'released' })
  expect(current.events.filter(event => event.status === 'cancelled')).toHaveLength(1)
  expect(current.events.filter(event => event.status === 'confirmed')).toHaveLength(confirmed.statusCode === 200 ? 1 : 0)
  expect(await balance()).toMatchObject({ onHand: counted.statusCode === 201 ? 1 : 3, reserved: 0, allocated: 0 })
  expect((await action(order.reference, 'cancel', 'Repeated after physical count')).statusCode).toBe(200)
  expect(await balance()).toMatchObject({ reserved: 0, allocated: 0 })
})

it('rejects quote submissions after bag edits, guest-to-account changes, or catalog archival', async () => {
  const guestCookie = await guest()
  const first = await quote(guestCookie)
  expect((await send('/shop/cart/lines/' + sku.id, 'PUT', guestCookie, { quantity: 2 })).statusCode).toBe(200)
  expect((await place(guestCookie, first.id)).json().code).toBe('QUOTE_CHANGED')
  const beforeLogin = await quote(guestCookie)
  const registered = await send('/customer/register', 'POST', guestCookie, {
    email: 'transition@example.test', password, fullName: 'Checkout Owner',
  })
  const signed = cookieOf(registered, '__Host-lc_customer')
  expect((await place(signed, beforeLogin.id)).statusCode).toBe(404)
  expect((await place(guestCookie, beforeLogin.id)).json().code).toBe('SHOP_SESSION_CHANGED')
  const current = await quote(signed, { destination })
  await db.update(products).set({ published: false, archived: true }).where(eq(products.id, sku.productId))
  expect((await place(signed, current.id)).json().code).toBe('STOCK_UNAVAILABLE')
  expect(await balance()).toMatchObject({ onHand: 3, reserved: 0, allocated: 0 })
  expect(await db.select().from(orders)).toHaveLength(0)
})

it('uses integer paise and rounds inclusive tax at the exact free-delivery boundary', async () => {
  const configured = await createApp(db, config({
    ...rules, deliveryPaise: 1, freeDeliveryAtPaise: 297, merchandiseTaxBps: 10000, deliveryTaxBps: 10000,
  }))
  try {
    const cookie = await guest(3)
    expect((await send('/checkout/quotes', 'POST', cookie, { ...quoteBody, totalPaise: 1 }, configured)).statusCode).toBe(400)
    await db.update(skus).set({ pricePaise: 99 }).where(eq(skus.id, sku.id))
    const atThreshold = await quote(cookie, quoteBody, configured)
    expect(atThreshold.snapshot.totals).toEqual({
      merchandisePaise: 297, deliveryPaise: 0, includedTaxPaise: 149, totalPaise: 297, currency: 'INR',
    })
    await db.update(skus).set({ pricePaise: 98 }).where(eq(skus.id, sku.id))
    const below = await quote(cookie, quoteBody, configured)
    expect(below.snapshot.totals).toEqual({
      merchandisePaise: 294, deliveryPaise: 1, includedTaxPaise: 148, totalPaise: 295, currency: 'INR',
    })
    expect((await place(cookie, below.id)).json().code).toBe('QUOTE_CHANGED')
    const confirmed = await place(cookie, below.id, configured)
    expect(confirmed.statusCode, confirmed.body).toBe(201)
    expect(asOrder(confirmed).order.totals).toEqual(below.snapshot.totals)
  } finally { await configured.close() }
})

it('rechecks quote expiry after a stock row lock blocks submission', async () => {
  const cookie = await guest()
  const priced = await quote(cookie)
  const expiresAt = new Date(Date.now() + 1500)
  await db.update(quotes).set({ expiresAt }).where(eq(quotes.id, priced.id))
  let submitted: ReturnType<typeof place> | undefined
  await db.transaction(async tx => {
    await tx.select().from(stockBalances).where(balanceWhere()).for('update')
    submitted = place(cookie, priced.id)
    await waitForDatabaseLock('stock_balances')
    await new Promise(resolve => setTimeout(resolve, Math.max(0, expiresAt.getTime() - Date.now()) + 30))
  })
  const response = await submitted!
  expect(response.statusCode, response.body).toBe(409)
  expect(response.json().code).toBe('QUOTE_EXPIRED')
  expect(await db.select().from(orders)).toHaveLength(0)
  expect(await balance()).toMatchObject({ onHand: 3, reserved: 0, allocated: 0 })
})

it('keeps an allocation intact if the cancellation event fails to write', async () => {
  const cookie = await guest()
  const { order } = asOrder(await place(cookie, (await quote(cookie)).id))
  expect((await action(order.reference, 'confirm')).statusCode).toBe(200)
  await db.execute(sql`create function test_reject_cancel_event() returns trigger language plpgsql as $$
    begin raise exception 'test abort of cancellation'; end; $$`)
  try {
    await db.execute(sql`create trigger test_reject_cancel_event before insert on order_events
      for each row when (new.status = 'cancelled') execute function test_reject_cancel_event()`)
    expect((await action(order.reference, 'cancel', 'Inject a write failure')).statusCode).toBe(500)
    expect(await balance()).toMatchObject({ onHand: 3, reserved: 0, allocated: 1 })
    const read = (await send('/staff/orders/' + order.reference, 'GET', inventory)).json<OrderDetail>()
    expect(read.status).toBe('confirmed')
    expect(read.events.map(event => event.status)).toEqual(['pending_confirmation', 'confirmed'])
  } finally { await db.execute(sql`drop function test_reject_cancel_event() cascade`) }
  expect((await action(order.reference, 'cancel', 'Retry after recovery')).statusCode).toBe(200)
  expect(await balance()).toMatchObject({ onHand: 3, reserved: 0, allocated: 0 })
})

for (const signedIn of [false, true]) {
  it('recovers only the owner’s completed quote without replay effects, account=' + signedIn, async () => {
    let cookie = await guest()
    if (signedIn) {
      cookie = cookieOf(await send('/customer/register','POST',cookie,
        {email:'retry@example.test',password,fullName:'Retry Shopper'}),'__Host-lc_customer')
    }
    const {id} = await quote(cookie, signedIn ? { destination } : quoteBody)
    const check = (session:string) => send('/checkout/recovery','POST',session,{quoteId:id})
    expect((await check(cookie)).statusCode).toBe(204)
    expect(await db.select().from(orders)).toHaveLength(0)
    expect((await balance()).reserved).toBe(0)
    const first = await place(cookie,id) // Discard the first HTTP response after commit.
    expect(first.statusCode).toBe(201)
    const [retry,lookup,other] = await Promise.all([place(cookie,id),check(cookie),check(await guest())])
    expect(retry.statusCode).toBe(200)
    expect(lookup.json()).toEqual(first.json())
    expect(other.statusCode).toBe(404)
    expect(other.body).not.toContain(asOrder(first).order.reference)
    expect(!!asOrder(lookup).guestCode).toBe(!signedIn)
    expect(await db.select().from(orders)).toHaveLength(1)
    expect(await db.select().from(orderEvents)).toHaveLength(1)
    expect((await balance()).reserved).toBe(1)
    expect((await pool.query('select count(*)::int n from order_stock')).rows[0].n).toBe(1)
    expect((await pool.query('select count(*)::int n from payment_entries')).rows[0].n).toBe(0)
    expect(asOrder(lookup).order.paymentState).toBe('unpaid')
    expect(asOrder(lookup).order.finance.outstandingPaise).toBe(asOrder(lookup).order.totals.totalPaise)
  })
}

it('does not submit or reserve a lapsed request during recovery', async () => {
  const cookie = await guest()
  const {id} = await quote(cookie)
  await db.update(quotes).set({expiresAt:new Date(0)}).where(eq(quotes.id,id))
  expect((await send('/checkout/recovery','POST',cookie,{quoteId:id})).json().code).toBe('QUOTE_EXPIRED')
  expect((await balance()).reserved).toBe(0)
  expect(await db.select().from(orders)).toHaveLength(0)
})
