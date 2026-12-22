import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { hashPassword } from '../auth/password.js'
import { staffUsers } from '../auth/schema.js'
import { skus } from '../catalog/schema.js'
import { loadConfig } from '../config.js'
import { connect } from '../db/index.js'
import { seedFullCatalogue } from '../db/seed-full.js'
import { stockBalances } from '../inventory/schema.js'
import type { Coupon, Fitting, Settings } from '../operations/contracts.js'
import type { OrderDetail, QuoteView } from '../orders/contracts.js'

const url = process.env.TEST_DATABASE_URL
if (!url || !/^\/lc_[a-z0-9_]*test$/.test(new URL(url).pathname) ||
  !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Use a disposable loopback lc_*test database')
const { db, pool } = connect(url)
const origin = 'https://staging.example.com'
const password = 'Boutique operations test password only'
const checkout = { deliveryPaise: 0, freeDeliveryAtPaise: null, merchandiseTaxBps: 500, deliveryTaxBps: 0, reservationSeconds: 600, quoteSeconds: 180 }
const issuer = { name: 'Original Atelier', address: ['Original Lane', 'Mumbai, India'] }
const temp = await mkdtemp(join(tmpdir(), 'boutique-operations-'))
const config = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: origin, LOG_LEVEL: 'silent', MEDIA_DIR: temp,
  LC_GUEST_ORDER_SECRET: '9'.repeat(64), LC_CHECKOUT_POLICY: JSON.stringify(checkout),
  LC_ENABLE_EXCHANGE_CREDIT: "1",
  LC_FINANCE_POLICY: JSON.stringify({ codEnabled: true, recordingMethods: ['cash'], invoice: issuer }),
  LC_FULFILLMENT_POLICY: JSON.stringify({ regions: [{ name: 'Mumbai', prefixes: ['400'], deliveryPaise: 0, cod: true }],
    returnDays: 14, exchangeDays: 10 }),
})
const app = await createApp(db, config)
let admin = '', inventory = '', skuId = '', hash: string, remote = 90
const destination = { address: { recipientName: 'Verified Buyer', phone: '9876543210', addressLine1: '18 Sample Lane', addressLine2: '',
  city: 'Mumbai', state: 'Maharashtra', pinCode: '400001' } }
const send = (path: string, method: 'GET' | 'POST' | 'PUT' = 'GET', cookie = '', payload?: object | Buffer, mime?: string) =>
  app.inject({ url: '/api/v1' + path, method, remoteAddress: '127.0.0.' + remote,
    headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { origin } : {}), ...(mime ? { 'content-type': mime } : {}) },
    ...(payload ? { payload } : {}) })
function cookieOf(result: Awaited<ReturnType<typeof send>>, name: string) {
  const raw = result.headers['set-cookie']
  const value = (Array.isArray(raw) ? raw : raw ? [raw] : []).find(part => part.startsWith('__Host-lc_' + name + '='))?.split(';')[0]
  expect(value, result.body).toBeTruthy()
  return value!
}
async function account(name: string, fullName = 'Verified Buyer') {
  return cookieOf(await send('/customer/register', 'POST', '', { email: name + '@example.test', fullName, password }), 'customer')
}
async function bag(quantity = 1, owner = '') {
  const cookie = owner || cookieOf(await send('/shop/cart'), 'guest')
  const response = await send('/shop/cart/lines', 'POST', cookie, { skuId, quantity })
  expect(response.statusCode, response.body).toBe(200)
  return cookie
}
const quote = (cookie: string, email: string, code?: string) => send('/checkout/quotes', 'POST', cookie,
  { destination, email, ...(code ? { code } : {}) })
const submit = (cookie: string, quoteId: string) => send('/checkout/orders', 'POST', cookie, { quoteId })
const transition = (ref: string, action: string) => send('/staff/orders/' + ref + '/transition', 'POST', inventory, { action })
async function promo(options: Partial<Coupon> = {}) {
  const response = await send('/staff/promotions', 'PUT', admin, { code: 'ATELIER-TEST', kind: 'fixed',
    value: 10001, minimumPaise: 0, active: true, limit: 20, products: [], collections: [],
    startsAt: new Date(Date.now() - 60000).toISOString(), endsAt: new Date(Date.now() + 86400000).toISOString(), ...options })
  expect(response.statusCode, response.body).toBe(200)
  return response.json<Coupon>()
}

beforeAll(async () => { await migrate(db, { migrationsFolder: resolve('api/db/migrations') }); hash = await hashPassword(password) })
beforeEach(async () => {
  remote++
  await db.execute(sql`truncate operations_audit, bespoke_fittings, shop_settings, promotions, fulfillment_events, aftercare_stock,
    aftercare_cases, shipment_stock, order_shipments, payment_entries, order_invoices, order_events, order_stock, customer_orders,
    cart_reminders, checkout_quotes, customer_wishlist, guest_wishlist, shop_cart_lines, shop_carts, customer_addresses, customer_sessions,
    guest_shopping_sessions, customer_users, catalog_bulk_batches, catalog_audit, media_assets, categories, stock_movements, stock_balances, stock_locations,
    staff_challenges, staff_factors, staff_sessions, staff_users, skus, products, collections`)
  await seedFullCatalogue(db)
  await db.update(stockBalances).set({ onHand: 12 })
  ;[{ id: skuId }] = await db.select({ id: skus.id }).from(skus).where(eq(skus.code, 'LC-MEHER-SAGE-M'))
  const staff = await db.insert(staffUsers).values((['admin', 'inventory'] as const).map(role => ({
    email: `boutique-${role}@example.test`, role, passwordHash: hash,
  }))).returning()
  admin = cookieOf(await send('/staff/session', 'POST', '', { email: staff[0].email, password }), 'staff')
  inventory = cookieOf(await send('/staff/session', 'POST', '', { email: staff[1].email, password }), 'staff')
})
afterAll(async () => { await app.close(); await pool.end(); await rm(temp, { recursive: true, force: true }) })

it('serializes the last coupon redemption, replays its order and rejects using it twice per email', async () => {
  const rule = await promo({ limit: 1 })
  const guests = await Promise.all([bag(), bag()])
  const emails = ['first@example.test', 'second@example.test']
  const quotes = await Promise.all(guests.map((guest, i) => quote(guest, emails[i], rule.code)))
  for (const item of quotes) expect(item.statusCode, item.body).toBe(201)
  const submitted = await Promise.all(guests.map((guest, i) => submit(guest, quotes[i].json<QuoteView>().id)))
  expect(submitted.map(result => result.statusCode).sort(), submitted.map(result => result.body).join('\n')).toEqual([201, 409])
  const winner = submitted.findIndex(result => result.statusCode === 201)
  expect((await submit(guests[winner], quotes[winner].json<QuoteView>().id)).statusCode).toBe(200)
  await promo({ ...rule, limit: 3 })
  expect((await quote(await bag(), emails[winner].toUpperCase(), rule.code)).json().code).toBe('PROMOTION_UNAVAILABLE')
  expect((await send('/staff/promotions', 'GET', admin)).json().items[0].used).toBe(1)
})

it('validates category eligibility, percentage rates, dates, minimum spend and sale stacking', async () => {
  const [variant] = await db.select().from(skus).where(eq(skus.id, skuId))
  const cart = await bag()
  const coupon = await promo({ kind: 'percentage', value: 1250, minimumPaise: variant.pricePaise, collections: ['lehengas'] })
  const valid = await quote(cart, 'buyer@example.test', coupon.code)
  expect(valid.statusCode, valid.body).toBe(201)
  expect(valid.json<QuoteView>().snapshot.totals.discountPaise).toBe(Math.floor(variant.pricePaise * .125))
  await promo({ ...coupon, minimumPaise: variant.pricePaise + 1 })
  expect((await quote(cart, 'buyer@example.test', coupon.code)).statusCode).toBe(409)
  await promo({ ...coupon, collections: ['sarees'] })
  expect((await quote(cart, 'buyer@example.test', coupon.code)).statusCode).toBe(409)
  await promo({ ...coupon, startsAt: new Date(Date.now() - 120000).toISOString(), endsAt: new Date(Date.now() - 60000).toISOString() })
  expect((await quote(cart, 'buyer@example.test', coupon.code)).json().code).toBe('PROMOTION_UNAVAILABLE')
  await promo({ ...coupon, startsAt: new Date(Date.now() + 60000).toISOString() })
  expect((await quote(cart, 'buyer@example.test', coupon.code)).json().code).toBe('PROMOTION_UNAVAILABLE')
  await promo(coupon)
  await db.update(skus).set({ salePaise: variant.pricePaise - 234 }).where(eq(skus.id, skuId))
  expect((await quote(cart, 'buyer@example.test', coupon.code)).statusCode).toBe(409)
  expect((await quote(cart, 'buyer@example.test')).json<QuoteView>().snapshot.lines[0].unitPaise).toBe(variant.pricePaise - 234)
  await promo({ ...coupon, active: false })
  const submitOld = await submit(cart, valid.json<QuoteView>().id)
  expect(submitOld.statusCode, submitOld.body).toBe(409)
})

it('freezes checkout, invoice and aftercare rules and applies a one-paise discount exactly once across cancellations', async () => {
  const buyer = await account('numeric-buyer', '=2+2')
  const cart = await bag(3, buyer)
  const coupon = await promo({ value: 1 })
  const quoted = await quote(cart, 'numeric-buyer@example.test', coupon.code)
  expect(quoted.statusCode, quoted.body).toBe(201)
  const oldQuote = quoted.json<QuoteView>()
  const placed = await submit(cart, oldQuote.id)
  expect(placed.statusCode, placed.body).toBe(201)
  const { order } = placed.json<{ order: OrderDetail }>()
  const ref = order.reference
  const settings = (await send('/staff/store-settings', 'GET', admin)).json<Settings>()
  const changed = { ...settings, business: { ...settings.business, description: 'Boutique and bridal tailoring' }, editorial: { ...settings.editorial, headline: 'Winter rehearsal' }, policies: { ...settings.policies,
    finance: { ...settings.policies.finance!, invoice: null },
    delivery: { ...settings.policies.delivery!, returnDays: 0, regions: [{ ...settings.policies.delivery!.regions[0], deliveryPaise: 222 }] },
  } }
  const writes = await Promise.all([send('/staff/store-settings', 'PUT', admin, changed), send('/staff/store-settings', 'PUT', admin, changed)])
  expect(writes.map(response => response.statusCode).sort(), writes.map(response => response.body).join('\n')).toEqual([200, 409])
  expect((await send('/storefront')).json()).toMatchObject({
    business: { description: 'Boutique and bridal tailoring' }, editorial: { headline: 'Winter rehearsal' },
    shipping: { feePaise: 222, freeAtPaise: changed.policies.checkout!.freeDeliveryAtPaise },
    aftercare: { returnDays: 0, exchangeDays: changed.policies.delivery.exchangeDays },
  })
  expect((await send('/delivery/serviceability?pin=400001')).json().region.deliveryPaise).toBe(222)
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  const invoice = await send('/staff/orders/' + ref + '/invoice', 'POST', admin, {})
  expect(invoice.statusCode, invoice.body).toBe(201)
  const { rows: [saved] } = await pool.query('select seller from order_invoices')
  expect(saved.seller).toEqual(issuer)
  const snapshot = (await send('/staff/orders/' + ref, 'GET', inventory)).json<OrderDetail>().snapshot
  expect(snapshot).toEqual(oldQuote.snapshot)
  expect(snapshot.aftercare?.returnDays).toBe(14)
  const payments = await send('/staff/orders/' + ref + '/finance', 'POST', admin, { kind: 'payment',
    operationId: randomUUID(), amountPaise: snapshot.totals.totalPaise, method: 'cash', recordReference: 'BOUTIQUE-TEST-PAID', reason: 'Synthetic payment' })
  expect(payments.statusCode, payments.body).toBe(201)
  for (let count = 0; count < 2; count++) {
    const result = await send('/customer/orders/' + ref + '/aftercare', 'POST', buyer, {
      operationId: randomUUID(), kind: 'cancellation', reason: 'Customer change', items: [{ skuId, quantity: 1 }],
    })
    expect(result.statusCode, result.body).toBe(201)
    const approve = await send('/staff/orders/' + ref + '/fulfillment', 'POST', inventory, {
      operationId: randomUUID(), action: 'approve_case', caseId: result.json().caseId, reason: 'Synthetic cancellation',
    })
    expect(approve.statusCode, approve.body).toBe(201)
  }
  const unit = snapshot.lines[0].unitPaise
  const credit = (await send('/staff/orders/' + ref, 'GET', inventory)).json<OrderDetail>()
  expect(credit.finance.refundDuePaise).toBe(unit * 2)
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', dateStyle: 'short' }).format(new Date())
  const report = await send(`/staff/growth-report?start=${day}&end=${day}`, 'GET', admin)
  expect(report.statusCode, report.body).toBe(200)
  expect(report.json()).toMatchObject({ orders: 1, salesOrders: 1, netPaise: unit - 1, collectionsPaise: unit * 3 - 1,
    refundDuePaise: unit * 2, cancelled: 1, newCustomers: 1, returningCustomers: 0,
    ranked: [{ variant: 'LC-MEHER-SAGE-M', units: 1 }], products: [{ units: 1 }], collections: [{ collection: 'lehengas', units: 1 }] })
  const directory = await send('/staff/customer-directory?search=numeric&filter=buyers', 'GET', admin)
  expect(directory.statusCode, directory.body).toBe(200)
  const [profile] = directory.json().items
  expect(profile.lifetimePaise).toBe(unit * 3 - 1)
  expect((await send('/staff/customer-directory/' + profile.id, 'GET', admin)).json().orders[0].reference).toBe(ref)
  const csv = await send('/staff/customer-directory?format=csv', 'GET', admin)
  expect(csv.body).toContain("'=2+2")
  expect(csv.body).not.toMatch(/hash|token/i)
})

it('protects measurements and only allows one concurrent booking; cancellation frees the slot', async () => {
  const first = await account('first-fitting'), second = await account('second-fitting')
  const weekday = new Date(Date.now() + 7 * 86400000)
  while (weekday.getUTCDay() !== 2) weekday.setUTCDate(weekday.getUTCDate() + 1)
  const date = weekday.toISOString().slice(0, 10)
  const slot = date + 'T05:30:00.000Z'
  const request = { name: 'Fitting Guest', phone: '9876543210', date, occasion: 'Family wedding',
    requirements: 'Silk with a simple border', measurements: { bust: 91.5, hip: null, waist: 72, length: null } }
  const requests = await Promise.all([first, second].map(cookie => send('/customer/fittings', 'POST', cookie, request)))
  for (const item of requests) expect(item.statusCode, item.body).toBe(201)
  const [one, two] = requests.map(item => item.json<Fitting>())
  expect((await send('/customer/fittings', 'GET', first)).json().items.map((item: Fitting) => item.id)).toEqual([one.id])
  expect((await send('/staff/fittings', 'GET', inventory)).statusCode).toBe(403)
  expect((await send('/staff/customer-directory', 'GET', first)).statusCode).toBe(401)
  const change = (fitting: Fitting, status: Fitting['status'], when: string | null) =>
    send('/staff/fittings/' + fitting.id, 'PUT', admin, { status, slot: when, expectedDate: date,
      revision: fitting.revision, note: 'Verified slot update' })
  const booked = await Promise.all([one, two].map(item => change(item, 'confirmed', slot)))
  expect(booked.map(item => item.statusCode).sort(), booked.map(item => item.body).join('\n')).toEqual([200, 409])
  const winner = booked.find(item => item.statusCode === 200)!.json<Fitting>()
  const other = winner.id === one.id ? two : one
  expect((await change(winner, 'cancelled', null)).statusCode).toBe(200)
  expect((await change(other, 'confirmed', slot)).statusCode).toBe(200)
  expect((await send('/staff/operations-audit', 'GET', admin)).json().items.filter((item: { action: string }) => item.action.startsWith('fitting.'))).toHaveLength(3)
})

it('credits the exact net promotional price on an inspected return, after staff disables current policies', async () => {
  const rule = await promo({ value: 10001, products: ['meher-lehenga'] })
  const cart = await bag(2)
  const quoted = await quote(cart, 'return@example.test', rule.code)
  expect(quoted.statusCode, quoted.body).toBe(201)
  const result = await submit(cart, quoted.json<QuoteView>().id)
  expect(result.statusCode, result.body).toBe(201)
  const { order, guestCode } = result.json<{ order: OrderDetail; guestCode: string }>()
  const ref = order.reference
  await promo({ ...rule, active: false })
  const settings = (await send('/staff/store-settings', 'GET', admin)).json<Settings>()
  const updated = await send('/staff/store-settings', 'PUT', admin, {
    ...settings, policies: { ...settings.policies, finance: null, delivery: null },
  })
  expect(updated.statusCode, updated.body).toBe(200)
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  const desk = '/staff/orders/' + ref + '/fulfillment'
  async function fulfill(input: object) {
    const outcome = await send(desk, 'POST', inventory, { ...input, operationId: randomUUID() })
    expect(outcome.statusCode, outcome.body).toBe(201)
    return outcome.json()
  }
  const items = [{ skuId, quantity: 2 }]
  const { shipmentId } = await fulfill({ action: 'create_shipment', courier: 'Synthetic courier', trackingNumber: 'PROMO-PICK-01', items })
  await fulfill({ action: 'dispatch', shipmentId })
  await fulfill({ action: 'deliver', shipmentId })
  const paid = await send('/staff/orders/' + ref + '/finance', 'POST', admin, { kind: 'payment', operationId: randomUUID(),
    amountPaise: order.totals.totalPaise, method: 'cash', recordReference: 'PROMO-RETURN-PAID', reason: 'Synthetic payment' })
  expect(paid.statusCode, paid.body).toBe(201)
  const request = await send('/orders/guest/aftercare', 'POST', '', { reference: ref, code: guestCode,
    request: { operationId: randomUUID(), kind: 'return', shipmentId, reason: 'Returned after receipt', items },
  })
  expect(request.statusCode, request.body).toBe(201)
  const { caseId } = request.json()
  await fulfill({ action: 'approve_case', caseId, reason: 'Return approved' })
  await fulfill({ action: 'receive_case', caseId, reason: 'Pieces received' })
  await fulfill({ action: 'inspect_case', caseId, reason: 'Checked both pieces', items: [{ skuId, sellable: 2, damaged: 0, nonSellable: 0 }] })
  const view = (await send('/staff/orders/' + ref, 'GET', inventory)).json<OrderDetail>()
  expect(view.creditPaise).toBe(order.totals.merchandisePaise)
  expect(view.finance.refundDuePaise).toBe(order.totals.merchandisePaise)
  expect((await db.select().from(stockBalances).where(eq(stockBalances.skuId, skuId)))[0]).toMatchObject({ onHand: 12, reserved: 0, allocated: 0 })
})

it('publishes an optimized campaign image and protects it from orphan cleanup', async () => {
  const { default: sharp } = await import('sharp')
  const photo = await sharp({ create: { width: 680, height: 720, channels: 3, background: '#492639' } }).png().toBuffer()
  expect((await send('/staff/media', 'POST', inventory, photo, 'image/png')).statusCode).toBe(403)
  const upload = await send('/staff/media', 'POST', admin, photo, 'image/png')
  expect(upload.statusCode, upload.body).toBe(201)
  const { id, image } = upload.json()
  expect((await app.inject(image)).statusCode).toBe(404)
  const settings = (await send('/staff/store-settings', 'GET', admin)).json<Settings>()
  const saved = await send('/staff/store-settings', 'PUT', admin, {
    ...settings, editorial: { ...settings.editorial, campaign: { image, alt: 'Wine silk panel' } },
  })
  expect(saved.statusCode, saved.body).toBe(200)
  expect((await app.inject(image)).headers['content-type']).toBe('image/webp')
  await pool.query("update media_assets set created_at=now()-interval '2 days' where id=$1", [id])
  expect((await send('/staff/media/cleanup', 'POST', admin, { dryRun: false })).json()).toEqual({ candidates: 0, removed: 0, failed: 0 })
  expect((await app.inject(image.replace('/full', '/thumb'))).statusCode).toBe(200)
})

it('keeps pre-Phase-7 invoice and manual payment paths available after store finance settings change', async () => {
  const cart = await bag()
  const pending = await quote(cart, 'legacy-policy@example.test')
  expect(pending.statusCode, pending.body).toBe(201)
  const { id } = pending.json<QuoteView>()
  // Match the Phase 6 quote shape. The normal submit path creates the order and its immutable snapshot.
  await pool.query(`update checkout_quotes set snapshot=(snapshot - 'recordingMethods' - 'invoiceSeller' - 'aftercare')
    || jsonb_build_object('lines',(select jsonb_agg(line - 'collection') from jsonb_array_elements(snapshot->'lines') line)) where id=$1`, [id])
  const placed = await submit(cart, id)
  expect(placed.statusCode, placed.body).toBe(201)
  const { order } = placed.json<{ order: OrderDetail }>()
  const ref = order.reference
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  const settings = (await send('/staff/store-settings', 'GET', admin)).json<Settings>()
  const paused = await send('/staff/store-settings', 'PUT', admin, { ...settings, policies: { ...settings.policies, finance: null } })
  expect(paused.statusCode, paused.body).toBe(200)
  const ledger = '/staff/orders/' + ref + '/finance'
  expect((await send(ledger, 'GET', admin)).json()).toMatchObject({ methods: ['cash'], invoiceEnabled: true })
  const collected = await send(ledger, 'POST', admin, { kind: 'payment', operationId: randomUUID(),
    amountPaise: 100000, method: 'cash', recordReference: 'LEGACY-SETTINGS-PAID', reason: 'Synthetic payment' })
  expect(collected.statusCode, collected.body).toBe(201)
  const invoice = await send('/staff/orders/' + ref + '/invoice', 'POST', admin)
  expect(invoice.statusCode, invoice.body).toBe(201)
  const refunded = await send(ledger, 'POST', admin, { kind: 'refund', operationId: randomUUID(),
    amountPaise: 100000, method: 'cash', recordReference: 'LEGACY-SETTINGS-REFUND', reason: 'Synthetic refund' })
  expect(refunded.statusCode, refunded.body).toBe(201)
  const saved = (await pool.query('select seller from order_invoices')).rows[0]
  expect(saved.seller).toEqual(issuer)
})

it('validates coupon timestamps by instant and fitting phone numbers by digit count', async () => {
  await promo({ startsAt: '2099-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00.500Z' })
  const buyer = await account('contact-validation')
  const payload = { occasion: 'Reception', name: 'Test Buyer', date: '2099-01-01', requirements: 'Handloom silk',
    measurements: { hip: null, bust: null, waist: null, length: null } }
  const invalid = await send('/customer/fittings', 'POST', buyer, { ...payload, phone: '--------' })
  expect(invalid.statusCode, invalid.body).toBe(400)
  const correct = await send('/customer/fittings', 'POST', buyer, { ...payload, phone: '+91 (98765) 43210' })
  expect(correct.statusCode, correct.body).toBe(201)
  expect((await send('/customer/fittings', 'GET', buyer)).json().items).toHaveLength(1)
})

it('keeps archived merchandise out of online stock warnings and reports confirmed coupon amounts separately', async () => {
  const coupon = await promo({value: 12345})
  const cart = await bag()
  const candidate = await quote(cart, 'growth-check@example.test', coupon.code)
  expect(candidate.statusCode, candidate.body).toBe(201)
  const response = await submit(cart, candidate.json<QuoteView>().id)
  expect(response.statusCode, response.body).toBe(201)
  const { order } = response.json<{order:OrderDetail}>()
  expect((await transition(order.reference, 'confirm')).statusCode).toBe(200)
  await pool.query('update stock_balances set on_hand=allocated+reserved where sku_id=$1', [skuId])
  const day = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Kolkata', dateStyle:'short'}).format(new Date())
  const path = `/staff/growth-report?start=${day}&end=${day}`
  const read = (await send(path, 'GET', admin)).json()
  expect(read.inventory.some((row:{code:string})=>row.code==='LC-MEHER-SAGE-M')).toBe(true)
  await pool.query("update products set published=false, archived=true where slug='meher-lehenga'")
  const archived = (await send(path, 'GET', admin)).json()
  expect(archived.inventory.some((row:{code:string})=>row.code==='LC-MEHER-SAGE-M')).toBe(false)
  expect(archived).toMatchObject({discountPaise:12345, netPaise:order.totals.totalPaise, trend:[{discountPaise:12345}]})
  const csvResponse = await send(path+'&format=csv', 'GET', admin)
  expect(csvResponse.body).toContain('"discountPaise","12345"')
})

it('reconciles a discounted exchange replacement and subsequent refund against the frozen order', async () => {
  const buyer = await account('discount-exchange')
  const coupon = await promo({ value: 10001 })
  const candidate = await quote(await bag(1, buyer), 'discount-exchange@example.test', coupon.code)
  expect(candidate.statusCode, candidate.body).toBe(201)
  const placed = await submit(buyer, candidate.json<QuoteView>().id)
  expect(placed.statusCode, placed.body).toBe(201)
  const { order } = placed.json<{order: OrderDetail}>()
  const ref = order.reference
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  const staff = '/staff/orders/' + ref
  const member = '/customer/orders/' + ref
  const items = [{ skuId, quantity: 1 }]
  const act = (payload: object) => send(staff + '/fulfillment', 'POST', inventory, { operationId: randomUUID(), ...payload })
  async function perform(payload: object) {
    const result = await act(payload)
    expect(result.statusCode, result.body).toBe(201)
    return result.json()
  }
  async function aftercare(kind: string, shipmentId:string) {
    const result = await send(member + '/aftercare', 'POST', buyer, { operationId: randomUUID(), kind, shipmentId, items, reason: 'Synthetic customer request' })
    expect(result.statusCode, result.body).toBe(201)
    const { caseId } = result.json()
    await perform({ action: 'approve_case', caseId, reason: 'Verified eligibility' })
    await perform({ action: 'receive_case', caseId, reason: 'Received parcel' })
    await perform({ action: 'inspect_case', caseId, reason: 'Verified condition', items: [{skuId,sellable:1,damaged:0,nonSellable:0}] })
    return caseId
  }
  const ledger = (kind: 'payment'|'refund', amountPaise: number) => send(staff + '/finance', 'POST', admin, {
    kind, amountPaise, operationId: randomUUID(), method:'cash', recordReference:'TEST-EXCHANGE-' + kind.toUpperCase(), reason:'Recorded synthetic settlement',
  })
  expect((await ledger('payment', order.totals.totalPaise)).statusCode).toBe(201)
  const { shipmentId } = await perform({ action:'create_shipment', courier:'Sample courier', trackingNumber:'VERIFIED-EXCHANGE-1', items })
  await perform({ action:'dispatch', shipmentId })
  await perform({ action:'deliver', shipmentId })
  const exchangeId = await aftercare('exchange', shipmentId)
  expect((await act({ action:'create_shipment', exchangeId, courier:'Sample courier', trackingNumber:'VERIFIED-EXCHANGE-2', items })).statusCode).toBe(409)
  await db.update(skus).set({ salePaise:order.totals.merchandisePaise }).where(eq(skus.id,skuId))
  const replacement = await perform({ action:'create_shipment', exchangeId, courier:'Sample courier', trackingNumber:'VERIFIED-EXCHANGE-2', items })
  await perform({ action:'dispatch', shipmentId:replacement.shipmentId })
  await perform({ action:'deliver', shipmentId:replacement.shipmentId })
  await aftercare('return', replacement.shipmentId)
  const unsettled = (await send(staff, 'GET', inventory)).json<OrderDetail>()
  expect(unsettled.creditPaise).toBe(order.totals.merchandisePaise)
  expect(unsettled.finance.refundDuePaise).toBe(order.totals.merchandisePaise)
  expect((await ledger('refund', order.totals.merchandisePaise + 1)).statusCode).toBe(409)
  const paidBack = await ledger('refund', order.totals.merchandisePaise)
  expect(paidBack.statusCode, paidBack.body).toBe(201)
  const settled = (await send(staff, 'GET', inventory)).json<OrderDetail>()
  expect(settled.finance).toMatchObject({ netPaise:0, refundDuePaise:0, outstandingPaise:0 })
  expect(settled.snapshot).toEqual(order.snapshot)
  expect((await db.select().from(stockBalances).where(eq(stockBalances.skuId, skuId)))[0]).toMatchObject({ onHand:12, reserved:0, allocated:0 })
})

it('pauses new quotes and orders without losing delivery, COD, tax or finance terms', async () => {
  const initial = (await send('/staff/store-settings', 'GET', admin)).json<Settings>()
  const policy = { ...initial.policies, delivery: { ...initial.policies.delivery!,
    excludedPins: ['400099'], regions: [{ name: 'Mumbai', prefixes: ['400'], deliveryPaise: 23000, cod: true }] } }
  const published = await send('/staff/store-settings', 'PUT', admin, { ...initial, policies: policy })
  expect(published.statusCode).toBe(200)
  const guest = await bag()
  const before = await quote(guest, 'pause@example.test')
  expect(before.statusCode).toBe(201)
  const submitted = await submit(guest, before.json().id)
  expect(submitted.statusCode).toBe(201)
  await send('/shop/cart/lines', 'POST', guest, { skuId, quantity: 1 })
  const unused = await quote(guest, 'pause@example.test')
  const toggle = async (state: Settings, intakeEnabled: boolean) => {
    const res = await send('/staff/store-settings', 'PUT', admin, { ...state, intakeEnabled })
    expect(res.statusCode, res.body).toBe(200)
    return res.json<Settings>()
  }
  const paused = await toggle(published.json(), false)
  expect((await quote(guest, 'pause@example.test')).statusCode).toBe(503)
  expect((await submit(guest, unused.json().id)).statusCode).toBe(503)
  expect((await submit(guest, before.json().id)).statusCode).toBe(200)
  const resumed = await toggle(paused, true)
  expect(resumed.policies).toEqual(paused.policies)
  expect(resumed.policies).toEqual(policy)
  const excluded = await send('/checkout/quotes', 'POST', guest, {
    destination: { address: { ...destination.address, pinCode: '400099' } }, email: 'pause@example.test',
  })
  expect(excluded.statusCode).toBe(409)
  expect((await quote(guest, 'pause@example.test')).json().snapshot).toEqual(before.json().snapshot)
})

it('requires a declared receiving location on a split return and credits an inspected exchange exactly once', async () => {
  const primary = (await db.select().from(stockBalances).where(eq(stockBalances.skuId, skuId)))[0]
  await db.update(stockBalances).set({ onHand: 1 }).where(eq(stockBalances.skuId, skuId))
  const [second] = await db.execute<{ id: string }>(sql`insert into stock_locations(code,name,online) values ('QA-SHELF','QA shelf',true) returning id`).then(result => result.rows)
  await db.insert(stockBalances).values({ skuId, locationId: second.id, onHand: 1 })
  const buyer = await account('split-exchange')
  const candidate = await quote(await bag(2, buyer), 'split-exchange@example.test')
  const ref = (await submit(buyer, candidate.json().id)).json().order.reference
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  const staff = '/staff/orders/' + ref
  const items = [{ skuId, quantity: 2 }]
  const act = (body: object, operationId = randomUUID()) => send(staff + '/fulfillment', 'POST', inventory, { operationId, ...body })
  const ok = async (body: object) => {
    const result = await act(body)
    expect(result.statusCode, result.body).toBe(201)
    return result.json()
  }
  const { shipmentId } = await ok({ action: 'create_shipment', courier: 'QA courier', trackingNumber: 'QA-SPLIT-001', items })
  await ok({ action: 'dispatch', shipmentId })
  await ok({ action: 'deliver', shipmentId })
  const requested = await send('/customer/orders/' + ref + '/aftercare', 'POST', buyer, {
    operationId: randomUUID(), kind: 'exchange', shipmentId, items, reason: 'Synthetic request',
  })
  expect(requested.statusCode, requested.body).toBe(201)
  const { caseId } = requested.json()
  await ok({ action: 'approve_case', caseId, reason: 'Approved for review' })
  await ok({ action: 'receive_case', caseId, reason: 'Parcel received' })
  const [receiving] = await db.execute<{ id: string }>(sql`insert into stock_locations(code,name,online)
    values ('QA-RETURNS','QA returns shelf',false) returning id`).then(result => result.rows)
  const inspection = { skuId, sellable: 2, damaged: 0, nonSellable: 0 }
  expect((await act({ action: 'inspect_case', caseId, reason: 'Ambiguous return', items: [inspection] })).statusCode).toBe(409)
  await ok({ action: 'inspect_case', caseId, reason: 'Received at QA returns shelf', items: [{ ...inspection, locationId: receiving.id }] })
  const operationId = randomUUID()
  const resolution = { action: 'resolve_exchange_credit', caseId, reason: 'No matching replacement' }
  const attempts = await Promise.all([act(resolution, operationId), act(resolution, operationId)])
  expect(attempts.map(result => result.statusCode).sort()).toEqual([200, 201])
  expect((await act(resolution)).statusCode).toBe(409)
  expect((await act({ action: 'create_shipment', exchangeId: caseId, courier: 'QA courier', trackingNumber: 'QA-SPLIT-002', items })).statusCode).toBe(409)
  const state = (await send(staff, 'GET', inventory)).json<OrderDetail>()
  expect(state.creditPaise).toBe(state.snapshot.totals.merchandisePaise)
  const counts = await db.select().from(stockBalances).where(eq(stockBalances.skuId, skuId))
  expect(counts.find(row => row.locationId === primary.locationId)).toMatchObject({ onHand: 0, allocated: 0 })
  expect(counts.find(row => row.locationId === second.id)).toMatchObject({ onHand: 0, allocated: 0 })
  expect(counts.find(row => row.locationId === receiving.id)).toMatchObject({ onHand: 2, allocated: 0 })
  const events = (await send(staff + '/fulfillment', 'GET', inventory)).json().events as { action: string }[]
  expect(events.filter(event => event.action === 'resolve_exchange_credit')).toHaveLength(1)
})

it('starts the connected production profile paused and preserves issued invoice identity across profiles', async () => {
  const production = loadConfig({
    RAILWAY_ENVIRONMENT_NAME: 'production', DATABASE_URL: url, PUBLIC_ORIGIN: origin, SERVE_STOREFRONT: '1', MEDIA_DIR: temp, LOG_LEVEL: 'silent',
    LC_DEPLOYMENT_PROFILE: 'production', LC_STAFF_MFA_KEY: '1'.repeat(64), LC_GUEST_ORDER_SECRET: '9'.repeat(64),
    LC_CHECKOUT_POLICY: JSON.stringify(checkout), LC_FINANCE_POLICY: JSON.stringify(config.LC_FINANCE_POLICY),
    LC_FULFILLMENT_POLICY: JSON.stringify(config.LC_FULFILLMENT_POLICY), LC_INVOICE_PREFIX: 'LC-QA-LIVE',
  })
  const local = await createApp(db, { ...production, SERVE_STOREFRONT: '0' })
  try {
    expect((await local.inject('/api/v1/ready')).statusCode).toBe(200)
    expect((await local.inject('/api/v1/storefront')).json()).toMatchObject({ registrationEnabled: false })
    expect((await app.inject('/api/v1/storefront')).json()).toMatchObject({ registrationEnabled: true })
    const email = 'blocked-registration@example.test'
    for (const payload of [{ email, fullName: 'Synthetic Example', password }, '{']) {
      const registration = await local.inject({ method: 'POST', url: '/api/v1/customer/register',
        headers: { origin, 'content-type': 'application/json' }, payload })
      expect(registration.statusCode).toBe(503)
      expect(registration.json()).toMatchObject({ code: 'REGISTRATION_UNAVAILABLE' })
      expect(registration.headers['set-cookie']).toBeUndefined()
    }
    expect((await pool.query('select id from customer_users where email = $1', [email])).rowCount).toBe(0)
    expect((await local.inject('/api/v1/checkout/status')).json()).toEqual({ enabled: false, codEnabled: false })
    expect((await local.inject({ method: 'POST', url: '/api/v1/checkout/quotes', headers: { origin }, payload: {
      destination, email: 'production-gate@example.test',
    } })).statusCode).toBe(503)
    expect((await local.inject({ method: 'GET', url: '/api/v1/staff/session' })).statusCode).toBe(401)
    const staffSession = await local.inject({ method: 'GET', url: '/api/v1/staff/session', headers: { cookie: admin } })
    expect(staffSession.statusCode).toBe(200)
    expect(staffSession.json()).toMatchObject({ role: 'admin' })
    const { issueInvoice } = await import('../finance/service.js')
    const references = []
    for (const name of ['invoice-original', 'invoice-prospective']) {
      const buyer = await bag()
      const candidate = await quote(buyer, name + '@example.test')
      const order = (await submit(buyer, candidate.json().id)).json().order
      expect((await transition(order.reference, 'confirm')).statusCode).toBe(200)
      references.push(order.reference as string)
    }
    const [actor] = await db.select().from(staffUsers).where(eq(staffUsers.role, 'admin'))
    const [historic, prospective] = references
    const old = await issueInvoice(db, historic, issuer, actor.id, { prefix: 'LC-STG', sample: true })
    const next = await issueInvoice(db, prospective, issuer, actor.id, { prefix: 'LC-QA-LIVE', sample: false })
    expect(old.invoiceNumber).toMatch(/^LC-STG-/)
    expect(next.invoiceNumber).toMatch(/^LC-QA-LIVE-/)
    expect(await issueInvoice(db, historic, issuer, actor.id, { prefix: 'LC-QA-LIVE', sample: false }))
      .toEqual({ ...old, replay: true })
    for (const [ref, expected] of [[historic, old], [prospective, next]] as const) {
      const detail = (await send('/staff/orders/' + ref, 'GET', inventory)).json()
      expect(detail).toMatchObject({ invoiceNumber: expected.invoiceNumber, invoiceSample: ref === historic })
      const response = await send('/staff/orders/' + ref + '/invoice', 'GET', admin)
      expect(response.headers['content-disposition']).toContain(expected.invoiceNumber + '.pdf')
    }
    const rows = await pool.query('select prefix,sample from order_invoices order by number')
    expect(rows.rows).toEqual([{ prefix: 'LC-STG', sample: true }, { prefix: 'LC-QA-LIVE', sample: false }])
  } finally { await local.close() }
})

it('applies India COD and the ₹2,500 delivery threshold to the discounted subtotal', async () => {
  const current = (await send('/staff/store-settings', 'GET', admin)).json<Settings>()
  const region = { name: 'India', prefixes: [...'123456789'], deliveryPaise: 25000, cod: true }
  const saved = await send('/staff/store-settings', 'PUT', admin, {
    ...current,
    policies: {
      ...current.policies,
      checkout: { ...checkout, deliveryPaise: 25000, freeDeliveryAtPaise: 250000, merchandiseTaxBps: 0 },
      delivery: { regions: [region], excludedPins: [], returnDays: 0, exchangeDays: 0 },
    },
  })
  expect(saved.statusCode, saved.body).toBe(200)
  for (const prefix of region.prefixes) {
    const response = await send('/delivery/serviceability?pin=' + prefix + '00001')
    expect(response.json()).toMatchObject({ serviceable: true, cod: true, region: { deliveryPaise: 25000 } })
  }
  const discount = await promo({ value: 1 })
  for (const [price, useCoupon, fee] of [
    [249999, false, 25000], [250000, false, 0], [250001, false, 0], [250000, true, 25000],
  ] as const) {
    await db.update(skus).set({ pricePaise: price, salePaise: null }).where(eq(skus.id, skuId))
    const cookie = await bag()
    const quoted = await send('/checkout/quotes', 'POST', cookie, {
      destination, email: 'india@example.test', paymentMethod: 'cod', ...(useCoupon ? { code: discount.code } : {}),
    })
    expect(quoted.statusCode, quoted.body).toBe(201)
    const totalPaise = price - Number(useCoupon) + fee
    expect(quoted.json().snapshot).toMatchObject({ paymentMethod: 'cod', totals: { deliveryPaise: fee, totalPaise } })
    const placed = await submit(cookie, quoted.json().id)
    expect(placed.statusCode, placed.body).toBe(201)
    expect(placed.json().order).toMatchObject({ paymentMethod: 'cod', paymentState: 'unpaid', totals: { totalPaise } })
  }
})

it('audits disabled returns and exchanges and enforces the original zero-day terms after delivery', async () => {
  const settings = '/staff/store-settings'
  const setWindows = async (days: number) => {
    const current = (await send(settings, 'GET', admin)).json<Settings>()
    const result = await send(settings, 'PUT', admin, {
      ...current, policies: { ...current.policies, delivery: {
        ...current.policies.delivery!, returnDays: days, exchangeDays: days,
      } },
    })
    expect(result.statusCode, result.body).toBe(200)
  }
  await setWindows(0)
  const buyer = await account('zero-window')
  const candidate = await quote(await bag(1, buyer), 'zero-window@example.test')
  expect(candidate.json().snapshot.aftercare).toMatchObject({ returnDays: 0, exchangeDays: 0 })
  const ref = (await submit(buyer, candidate.json().id)).json().order.reference
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  const items = [{ skuId, quantity: 1 }]
  const fulfill = async (body: object) => {
    const result = await send('/staff/orders/' + ref + '/fulfillment', 'POST', inventory, {
      operationId: randomUUID(), ...body,
    })
    expect(result.statusCode, result.body).toBe(201)
    return result.json()
  }
  const { shipmentId } = await fulfill({
    action: 'create_shipment', courier: 'QA courier', trackingNumber: 'QA-ZERO-001', items,
  })
  await fulfill({ action: 'dispatch', shipmentId })
  await fulfill({ action: 'deliver', shipmentId })
  await setWindows(7)
  for (const kind of ['return', 'exchange']) {
    const result = await send('/customer/orders/' + ref + '/aftercare', 'POST', buyer, {
      operationId: randomUUID(), kind, shipmentId, items, reason: 'Synthetic request',
    })
    expect(result.statusCode, result.body).toBe(409)
    expect(result.body).toContain('outside the aftercare window')
  }
  expect((await pool.query('select count(*) from aftercare_cases')).rows[0].count).toBe('0')
  const history = (await send('/staff/operations-audit', 'GET', admin)).json()
  expect(history.items.filter((row: {action: string}) => row.action === 'store.settings')).toHaveLength(2)
})
