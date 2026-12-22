import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { addresses, cartLines, carts, customers, customerSessions, guestSessions } from '../customer/schema.js'
import { products, skus } from '../catalog/schema.js'
import { staffUsers } from '../auth/schema.js'
import { hashPassword } from '../auth/password.js'
import { loadConfig } from '../config.js'
import { connect } from '../db/index.js'
import { seedFullCatalogue } from '../db/seed-full.js'
import { stockBalances, stockMovements } from '../inventory/schema.js'

const url = process.env.TEST_DATABASE_URL
if (!url || !/^\/lc_[a-z0-9_]*test$/.test(new URL(url).pathname) || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  throw new Error('Use a disposable loopback lc_*test database')
}
const { db, pool } = connect(url)
const origin = 'https://staging.example.com'
const config = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: origin, LOG_LEVEL: 'silent', LC_ENABLE_CUSTOMER_CLOSURE: '1' })
const app = await createApp(db, config)
const prefix = '/api/v1'
const credentials = 'customer test-only secret phrase'
async function request(path: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET', cookie = '', payload?: Record<string, unknown>, remoteAddress = '127.0.0.1') {
  return await app.inject({
    url: prefix + path, method, remoteAddress,
    headers: { ...(cookie ? { cookie } : {}), ...(method === 'GET' ? {} : { origin }), ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(payload === undefined ? {} : { payload }),
  })
}
const cookieFrom = (response: Awaited<ReturnType<typeof request>>, name: string) => {
  const values = response.headers['set-cookie']
  const header = (Array.isArray(values) ? values : [values]).filter(Boolean).join(';')
  const match = new RegExp('(?:^|[,; ]+)' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;,]+)').exec(header)
  return match?.[1] ? `${name}=${match[1]}` : ''
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: resolve('api/db/migrations') })
  await db.execute(sql`truncate operations_audit, bespoke_fittings, shop_settings, promotions, fulfillment_events, aftercare_stock, aftercare_cases, shipment_stock, order_shipments, payment_entries, order_invoices, order_events, order_stock, customer_orders, cart_reminders, checkout_quotes, customer_wishlist, guest_wishlist, shop_cart_lines, shop_carts, customer_addresses, customer_sessions, guest_shopping_sessions, customer_users, catalog_bulk_batches, catalog_audit, media_assets, categories, stock_movements, stock_balances, stock_locations, staff_challenges, staff_factors, staff_sessions, staff_users, skus, products, collections`)
  await seedFullCatalogue(db)
}, 25000)

afterAll(async () => { await app.close(); await pool.end() })

it('persists a guest bag and wishlist, merges both at registration, and keeps current SKU price authoritative', async () => {
  const guestResponse = await request('/shop/cart')
  expect(guestResponse.statusCode).toBe(200)
  const guest = cookieFrom(guestResponse, '__Host-lc_guest')
  expect(guest).toContain('__Host-lc_guest=')
  const [sku] = await db.select().from(skus).where(eq(skus.code, 'LC-MEHER-SAGE-M'))
  const [stockBefore] = await db.select({ quantity: sql<number>`sum(${stockBalances.onHand})::int` }).from(stockBalances).where(eq(stockBalances.skuId, sku.id))
  const added = await request('/shop/cart/lines', 'POST', guest, { skuId: sku.id, quantity: 2 })
  expect(added.statusCode, added.body).toBe(200)
  expect(added.json().items[0]).toMatchObject({ slug: 'meher-lehenga', quantity: 2, currentPricePaise: sku.pricePaise, availability: 'available' })
  const [stockAfter] = await db.select({ quantity: sql<number>`sum(${stockBalances.onHand})::int` }).from(stockBalances).where(eq(stockBalances.skuId, sku.id))
  expect(stockAfter.quantity).toBe(stockBefore.quantity)
  expect((await request('/shop/cart/lines', 'POST', guest, { skuId: sku.id, quantity: 2 })).statusCode).toBe(409)
  expect((await request('/shop/wishlist', 'PUT', guest, { products: ['meher-lehenga'] })).statusCode).toBe(200)

  const registered = await request('/customer/register', 'POST', guest, { email: 'Asha@Example.COM', password: credentials, fullName: 'Asha Mehta', phone: '9876543210' })
  expect(registered.statusCode, registered.body).toBe(201)
  const customerCookie = cookieFrom(registered, '__Host-lc_customer')
  expect(customerCookie).toContain('__Host-lc_customer=')
  const setCookie = (Array.isArray(registered.headers['set-cookie']) ? registered.headers['set-cookie'].join(';') : registered.headers['set-cookie']) ?? ''
  expect(setCookie).toContain('__Host-lc_guest=;')
  expect(setCookie).toContain('HttpOnly')
  expect(setCookie).toContain('Secure')
  expect(setCookie).toContain('SameSite=Strict')
  expect(setCookie).toContain('Path=/')
  const storedCustomer = (await db.select().from(customers).where(eq(customers.email, 'asha@example.com')))[0]
  expect(storedCustomer.passwordHash).toMatch(/^scrypt1:/)
  expect(storedCustomer.passwordHash).not.toContain(credentials)
  const cart = await request('/shop/cart', 'GET', customerCookie)
  expect(cart.json().items).toHaveLength(1)
  expect(cart.json().items[0]).toMatchObject({ skuId: sku.id, quantity: 2, slug: 'meher-lehenga' })
  expect((await request('/shop/wishlist', 'GET', customerCookie)).json().items).toEqual(['meher-lehenga'])

  await db.update(skus).set({ pricePaise: sku.pricePaise + 25000 }).where(eq(skus.id, sku.id))
  const changed = await request('/shop/cart', 'GET', customerCookie)
  expect(changed.json().items[0]).toMatchObject({ currentPricePaise: sku.pricePaise + 25000, priceAtAddPaise: sku.pricePaise, priceChanged: true })
  const [product] = await db.select().from(products).where(eq(products.slug, 'meher-lehenga'))
  await db.update(products).set({ archived: true, published: false, name: 'Staff-only draft name' }).where(eq(products.id, product.id))
  expect((await request('/shop/cart', 'GET', customerCookie)).json().items[0]).toMatchObject({
    availability: 'archived', productName: 'Unavailable piece', image: '', currentPricePaise: sku.pricePaise,
  })
  const newSave = await request('/shop/wishlist/gulabi-organza-saree', 'PUT', customerCookie)
  expect(newSave.json().items).toEqual(['gulabi-organza-saree', 'meher-lehenga'])
  await db.update(products).set({ archived: false, published: true, name: product.name }).where(eq(products.id, product.id))
  await request('/shop/wishlist/gulabi-organza-saree', 'DELETE', customerCookie)
})

it('isolates profiles, addresses, carts and sessions between customers; logout preserves the account cart', async () => {
  const first = await db.select({ id: customers.id, email: customers.email }).from(customers).where(eq(customers.email, 'asha@example.com'))
  const [sku] = await db.select().from(skus).where(eq(skus.code, 'LC-MEHER-SAGE-M'))
  const firstSession = await request('/customer/session', 'POST', '', { email: first[0].email, password: credentials })
  const firstCookie = cookieFrom(firstSession, '__Host-lc_customer')
  const address = await request('/customer/addresses', 'POST', firstCookie, {
    recipientName: 'Asha Mehta', phone: '9876543210', addressLine1: '12 Sample Lane', addressLine2: '',
    city: 'Mumbai', state: 'Maharashtra', pinCode: '400001', isDefault: true,
  })
  expect(address.statusCode, address.body).toBe(201)
  const secondSession = await request('/customer/register', 'POST', '', { email: 'riya@example.com', password: credentials, fullName: 'Riya Shah' })
  const secondCookie = cookieFrom(secondSession, '__Host-lc_customer')
  expect((await request('/customer/addresses', 'GET', secondCookie)).json().items).toEqual([])
  expect((await request('/customer/addresses/' + address.json().id, 'DELETE', secondCookie)).statusCode).toBe(404)
  expect((await request('/customer/profile', 'PATCH', secondCookie, { fullName: 'Riya Shah Updated', phone: '' })).json().fullName).toBe('Riya Shah Updated')
  expect((await request('/customer/session', 'GET', firstCookie)).json().fullName).toBe('Asha Mehta')
  expect((await request('/shop/cart', 'GET', secondCookie)).json().items).toEqual([])

  expect((await request('/shop/cart/lines', 'POST', firstCookie, { skuId: sku.id, quantity: 1 })).statusCode).toBe(200)
  const guest = await request('/shop/cart')
  const guestCookie = cookieFrom(guest, '__Host-lc_guest')
  expect((await request('/shop/cart/lines', 'POST', guestCookie, { skuId: sku.id, quantity: 1 })).statusCode).toBe(200)
  expect((await request('/shop/wishlist', 'PUT', guestCookie, { products: ['meher-lehenga'] })).statusCode).toBe(200)
  const mergedLogin = await request('/customer/session', 'POST', guestCookie, { email: first[0].email, password: credentials })
  const mergedCookie = cookieFrom(mergedLogin, '__Host-lc_customer')
  expect((await request('/shop/cart', 'GET', mergedCookie)).json().items[0]).toMatchObject({ quantity: 4, quantityAvailable: false })
  expect((await request('/shop/wishlist', 'GET', mergedCookie)).json().items).toEqual(['meher-lehenga'])
  const wrongPassword = await request('/customer/session', 'POST', '', { email: first[0].email, password: 'incorrect secret' })
  expect(wrongPassword.statusCode).toBe(401)
  const logout = await request('/customer/session', 'DELETE', mergedCookie)
  expect(logout.statusCode).toBe(204)
  const loggedOutGuestCookie = cookieFrom(await request('/shop/cart'), '__Host-lc_guest')
  expect((await request('/shop/cart', 'GET', loggedOutGuestCookie)).json().items).toEqual([])
  expect((await request('/customer/session', 'GET', mergedCookie)).statusCode).toBe(401)
  const relogin = await request('/customer/session', 'POST', '', { email: first[0].email, password: credentials })
  const reloginCookie = cookieFrom(relogin, '__Host-lc_customer')
  expect((await request('/shop/cart', 'GET', reloginCookie)).json().items[0].quantity).toBe(4)
  expect((await request('/customer/addresses', 'GET', reloginCookie)).json().items[0].id).toBe(address.json().id)
})

it('keeps customer authentication separate from staff and rejects cross-site account mutations', async () => {
  const session = await request('/customer/session', 'POST', '', { email: 'asha@example.com', password: credentials })
  const cookie = cookieFrom(session, '__Host-lc_customer')
  expect((await request('/staff/session', 'GET', cookie)).statusCode).toBe(401)
  const csrf = await app.inject({ url: prefix + '/customer/profile', method: 'PATCH', headers: { cookie, origin: 'https://attacker.invalid', 'content-type': 'application/json' }, payload: { fullName: 'Asha Mehta', phone: '' } })
  expect(csrf.statusCode).toBe(403)
})

it('enforces the stock limit during concurrent additions to the same bag', async () => {
  const [sku] = await db.select().from(skus).where(eq(skus.code, 'LC-MEHER-SAGE-M'))
  const guest = cookieFrom(await request('/shop/cart'), '__Host-lc_guest')
  const attempts = await Promise.all(Array.from({ length: 4 }, () =>
    request('/shop/cart/lines', 'POST', guest, { skuId: sku.id, quantity: 1 })))
  expect(attempts.map(result => result.statusCode).sort()).toEqual([200, 200, 200, 409])
  expect((await request('/shop/cart', 'GET', guest)).json().items[0].quantity).toBe(3)
})

it('handles duplicate customer registration without a server error', async () => {
  const result = await request('/customer/register', 'POST', '', {
    fullName: 'Asha Mehta', email: 'ASHA@example.com', password: credentials,
  })
  expect(result.statusCode, result.body).toBe(409)
})

it('consumes a guest bag once when two login requests overlap', async () => {
  const [sku] = await db.select().from(skus).where(eq(skus.code, 'LC-MEHER-SAGE-M'))
  const guest = cookieFrom(await request('/shop/cart'), '__Host-lc_guest')
  await request('/shop/cart/lines', 'POST', guest, { skuId: sku.id, quantity: 1 })
  await request('/shop/wishlist', 'PUT', guest, { products: ['meher-lehenga'] })
  const results = await Promise.all(Array.from({ length: 2 }, () =>
    request('/customer/session', 'POST', guest, { email: 'riya@example.com', password: credentials })))
  expect(results.map(result => result.statusCode)).toEqual([200, 200])
  const customer = cookieFrom(results[0], '__Host-lc_customer')
  expect((await request('/shop/cart', 'GET', customer)).json().items[0].quantity).toBe(1)
  expect((await request('/shop/wishlist', 'GET', customer)).json().items).toEqual(['meher-lehenga'])
})

it('promotes a remaining address when the default is removed', async () => {
  const session = await request('/customer/session', 'POST', '', { email: 'riya@example.com', password: credentials })
  const customer = cookieFrom(session, '__Host-lc_customer')
  const body = { recipientName: 'Riya Shah', phone: '9876543210', addressLine1: '12 Sample Lane',
    city: 'Mumbai', state: 'Maharashtra', pinCode: '400001' }
  for (const input of [{ phone: 'abcdefghi' }, { city: '   ' }, { pinCode: '040001' }]) {
    expect((await request('/customer/addresses', 'POST', customer, { ...body, ...input })).statusCode).toBe(400)
  }
  const first = await request('/customer/addresses', 'POST', customer, body)
  const second = await request('/customer/addresses', 'POST', customer, { ...body, addressLine1: '13 Sample Lane' })
  expect(first.statusCode).toBe(201)
  expect(second.statusCode).toBe(201)
  const concurrentDefaults = await Promise.all(['14 Sample Lane', '15 Sample Lane'].map(addressLine1 =>
    request('/customer/addresses', 'POST', customer, { ...body, addressLine1, isDefault: true })))
  expect(concurrentDefaults.map(result => result.statusCode)).toEqual([201, 201])
  expect((await request('/customer/addresses', 'GET', customer)).json().items.filter((item: { isDefault: boolean }) => item.isDefault)).toHaveLength(1)
  for (const added of concurrentDefaults) await request('/customer/addresses/' + added.json().id, 'DELETE', customer)
  expect((await request('/customer/addresses/' + first.json().id, 'DELETE', customer)).statusCode).toBe(204)
  expect((await request('/customer/addresses', 'GET', customer)).json().items)
    .toEqual([expect.objectContaining({ id: second.json().id, isDefault: true })])
})

it('saves concurrent distinct wishlist edits, replays item updates safely, and retains the bag on repeated logout', async () => {
  const guest = cookieFrom(await request('/shop/cart'), '__Host-lc_guest')
  const paths = ['meher-lehenga', 'gulabi-organza-saree'].map(slug => '/shop/wishlist/' + slug)
  const actions = await Promise.all([...paths, paths[0]].map(path => request(path, 'PUT', guest)))
  expect(actions.map(result => result.statusCode)).toEqual([200, 200, 200])
  expect((await request('/customer/session', 'DELETE', guest)).statusCode).toBe(204)
  expect((await request('/shop/wishlist', 'GET', guest)).json().items).toEqual(['gulabi-organza-saree', 'meher-lehenga'])
  for (let replay = 0; replay < 2; replay++) {
    expect((await request(paths[0], 'DELETE', guest)).json().items).toEqual(['gulabi-organza-saree'])
  }
})

it('rejects stale guest writes after login and admits only one guest merge across two accounts', async () => {
  const ip = '127.0.0.2'
  const [sku] = await db.select().from(skus).where(eq(skus.code, 'LC-MEHER-SAGE-M'))
  const guest = cookieFrom(await request('/shop/cart'), '__Host-lc_guest')
  await request('/shop/cart/lines', 'POST', guest, { skuId: sku.id, quantity: 1 })
  await request('/shop/wishlist/aara-bespoke-lehenga', 'PUT', guest)
  const [before] = await db.select({ sum: sql<number>`sum(${cartLines.quantity})::int` }).from(cartLines)
    .innerJoin(carts, eq(cartLines.cartId, carts.id)).where(sql`${carts.customerId} is not null`)
  const results = await Promise.all(['riya@example.com', 'asha@example.com'].map(email =>
    request('/customer/session', 'POST', guest, { email, password: credentials }, ip)))
  expect(results.map(result => result.statusCode)).toEqual([200, 200])
  const [after] = await db.select({ sum: sql<number>`sum(${cartLines.quantity})::int` }).from(cartLines)
    .innerJoin(carts, eq(cartLines.cartId, carts.id)).where(sql`${carts.customerId} is not null`)
  expect(after.sum - before.sum).toBe(1)
  const wishlists = await Promise.all(results.map(result =>
    request('/shop/wishlist', 'GET', cookieFrom(result, '__Host-lc_customer'))))
  expect(wishlists.filter(result => result.json().items.includes('aara-bespoke-lehenga'))).toHaveLength(1)
  expect((await request('/shop/cart/lines', 'POST', guest, { skuId: sku.id }, ip)).json().code).toBe('SHOP_SESSION_CHANGED')
  expect((await request('/shop/wishlist/meher-lehenga', 'PUT', guest)).statusCode).toBe(409)
})

it('rolls back a new account and session when guest merging fails', async () => {
  const guest = cookieFrom(await request('/shop/cart'), '__Host-lc_guest')
  await request('/shop/wishlist/meher-lehenga', 'PUT', guest)
  await db.execute(sql`create function test_reject_wishlist_merge() returns trigger language plpgsql as $$
    begin raise exception 'test rollback'; end; $$`)
  try {
    await db.execute(sql`create trigger test_reject_wishlist_merge before insert on customer_wishlist
      for each row execute function test_reject_wishlist_merge()`)
    const email = 'failed-merge@example.com'
    const result = await request('/customer/register', 'POST', guest, { email, password: credentials, fullName: 'Guest Shopper' })
    expect(result.statusCode).toBe(500)
    expect(result.headers['set-cookie']).toBeUndefined()
    expect(await db.select().from(customers).where(eq(customers.email, email))).toEqual([])
    expect((await request('/shop/wishlist', 'GET', guest)).json().items).toEqual(['meher-lehenga'])
  } finally {
    await db.execute(sql`drop function test_reject_wishlist_merge() cascade`)
  }
})

it('uses only online stock and database prices, handles stale lines, and never writes inventory', async () => {
  const ip = '127.0.0.3'
  const [sku] = await db.select().from(skus).where(eq(skus.code, 'LC-MEHER-SAGE-M'))
  const guest = cookieFrom(await request('/shop/cart'), '__Host-lc_guest')
  const inventory = await db.select().from(stockBalances).where(eq(stockBalances.skuId, sku.id))
  const movements = await db.select().from(stockMovements).where(eq(stockMovements.skuId, sku.id))
  const linePath = '/shop/cart/lines/' + sku.id
  expect((await request('/shop/cart/lines', 'POST', guest, { skuId: sku.id, pricePaise: 1 }, ip)).statusCode).toBe(400)
  expect((await request('/shop/cart/lines', 'POST', guest, { skuId: sku.id, quantity: 3 }, ip)).json().items[0].currentPricePaise).toBe(sku.pricePaise)
  await db.update(stockBalances).set({ onHand: 1 }).where(eq(stockBalances.skuId, sku.id))
  expect((await request('/shop/cart', 'GET', guest)).json().items[0]).toMatchObject({ quantity: 3, quantityAvailable: false })
  for (const quantity of [2, 2, 1]) {
    expect((await request(linePath, 'PUT', guest, { quantity })).json().items[0].quantity).toBe(quantity)
  }
  expect((await request(linePath, 'PUT', guest, { quantity: 2 })).statusCode).toBe(409)
  await db.update(stockBalances).set({ onHand: 0 }).where(eq(stockBalances.skuId, sku.id))
  expect((await request('/shop/cart', 'GET', guest)).json().items[0].availability).toBe('out_of_stock')
  expect((await request('/shop/cart/lines', 'POST', guest, { skuId: sku.id }, ip)).json().code).toBe('OUT_OF_STOCK')
  await db.update(skus).set({ active: false }).where(eq(skus.id, sku.id))
  expect((await request('/shop/cart', 'GET', guest)).json().items[0].availability).toBe('unavailable')
  expect((await request('/shop/cart/lines', 'POST', guest, { skuId: sku.id }, ip)).json().code).toBe('SKU_UNAVAILABLE')
  const other = cookieFrom(await request('/shop/cart'), '__Host-lc_guest')
  expect((await request(linePath, 'DELETE', other)).statusCode).toBe(204)
  expect((await request('/shop/cart', 'GET', guest)).json().items).toHaveLength(1)
  for (let replay = 0; replay < 2; replay++) expect((await request(linePath, 'DELETE', guest)).statusCode).toBe(204)
  expect(await db.select().from(stockBalances).where(eq(stockBalances.skuId, sku.id)))
    .toEqual(inventory.map(row => ({ ...row, onHand: 0 })))
  expect(await db.select().from(stockMovements).where(eq(stockMovements.skuId, sku.id))).toEqual(movements)
})

it('checks cookie expiry and digests, reverse staff isolation, and address database constraints', async () => {
  const staffEmail = 'phase3-staff-test@example.com'
  await db.insert(staffUsers).values({ email: staffEmail, role: 'admin', passwordHash: await hashPassword(credentials) })
  const staffResult = await request('/staff/session', 'POST', '', { email: staffEmail, password: credentials })
  const staff = cookieFrom(staffResult, '__Host-lc_staff')
  expect(staffResult.statusCode).toBe(200)
  expect((await request('/customer/addresses', 'GET', staff)).statusCode).toBe(401)
  expect((await request('/customer/session', 'POST', '', { email: staffEmail, password: credentials }, '127.0.0.4')).statusCode).toBe(401)

  const login = await request('/customer/session', 'POST', '', { email: 'riya@example.com', password: credentials }, '127.0.0.4')
  const cookie = cookieFrom(login, '__Host-lc_customer')
  const [owner] = await db.select().from(customers).where(eq(customers.email, 'riya@example.com'))
  const raw = cookie.slice(cookie.indexOf('=') + 1)
  const hash = createHash('sha256').update(raw).digest('hex')
  expect((await db.select().from(customerSessions).where(eq(customerSessions.tokenHash, hash)))[0].customerId).toBe(owner.id)
  expect(await db.select().from(customerSessions).where(eq(customerSessions.tokenHash, raw))).toEqual([])
  await db.update(customerSessions).set({ expiresAt: new Date(0) }).where(eq(customerSessions.tokenHash, hash))
  expect((await request('/customer/session', 'GET', cookie)).statusCode).toBe(401)
  expect((await request('/customer/profile', 'PATCH', cookie, { fullName: 'Expired', phone: '' })).statusCode).toBe(401)

  const guest = cookieFrom(await request('/shop/cart'), '__Host-lc_guest')
  const guestHash = createHash('sha256').update(guest.slice(guest.indexOf('=') + 1)).digest('hex')
  await db.update(guestSessions).set({ expiresAt: new Date(0) }).where(eq(guestSessions.tokenHash, guestHash))
  expect((await request('/shop/wishlist/meher-lehenga', 'PUT', guest)).statusCode).toBe(409)
  expect(cookieFrom(await request('/shop/cart', 'GET', guest), '__Host-lc_guest')).not.toBe(guest)

  const [defaultAddress] = await db.select().from(addresses).where(eq(addresses.customerId, owner.id))
  const { id: _, ...address } = defaultAddress
  await expect(db.insert(addresses).values({ ...address, pinCode: '000000', isDefault: false }))
    .rejects.toMatchObject({ cause: { code: '23514' } })
  await expect(db.insert(addresses).values({ ...address, isDefault: true }))
    .rejects.toMatchObject({ cause: { code: '23505' } })
  await expect(db.insert(carts).values({})).rejects.toMatchObject({ cause: { code: '23514' } })
})

it('changes a password across devices and retires a confirmed closed account', async () => {
  const email = 'account-closure@example.test'
  const local = '127.0.0.60'
  const key = '__Host-lc_customer'
  const create = await request('/customer/register', 'POST', '', { fullName: 'Closure fixture', email, password: credentials }, local)
  expect(create.statusCode).toBe(201)
  const first = cookieFrom(create, key)
  const second = cookieFrom(await request('/customer/session', 'POST', '', { email, password: credentials }, local), key)
  const nextPassword = 'new synthetic passphrase for account'
  const updated = await request('/customer/password', 'PUT', first, { currentPassword: credentials, newPassword: nextPassword }, local)
  expect(updated.statusCode, updated.body).toBe(204)
  for (const previous of [first, second]) expect((await request('/customer/session', 'GET', previous)).statusCode).toBe(401)
  expect((await request('/customer/session', 'POST', '', { email, password: credentials }, local)).statusCode).toBe(401)
  const current = cookieFrom(await request('/customer/session', 'POST', '', { email, password: nextPassword }, local), key)
  const saved = await request('/customer/addresses', 'POST', current, {
    recipientName: 'Closure fixture', phone: '9876543210', addressLine1: '18 Synthetic Lane',
    city: 'Mumbai', state: 'Maharashtra', pinCode: '400001',
  }, local)
  expect(saved.statusCode, saved.body).toBe(201)
  await request('/shop/wishlist/meher-lehenga', 'PUT', current, {}, local)
  const closed = await request('/customer/closure', 'POST', current, { currentPassword: nextPassword, confirmation: 'CLOSE' }, local)
  expect(closed.statusCode, closed.body).toBe(204)
  const id = create.json().id
  expect(await db.select().from(addresses).where(eq(addresses.customerId, id))).toEqual([])
  const [row] = await db.select().from(customers).where(eq(customers.id, id))
  expect(row).toMatchObject({ fullName: 'Closed account', phone: '', passwordHash: '', email: id + '@closed.invalid' })
  expect(row.closedAt).toBeInstanceOf(Date)
  expect((await request('/customer/session', 'GET', current)).statusCode).toBe(401)
})

it('restricts recovery to verified customers, rotates tokens and revokes all sessions on one atomic reset', async () => {
  const email = 'reset@example.test'
  const local = 'http://127.0.0.1:4891'
  const inbox: string[] = []
  let failing = false
  const sandbox = await createApp(db, {...config,PUBLIC_ORIGIN:local}, {
    mode:'test', async deliver(to,link) {
      if (to !== email) throw Error('unexpected destination')
      inbox.push(link)
      if (failing) throw Error('test transport unavailable')
    },
  })
  const post = (path:string, payload:object, ip='127.0.0.170') => sandbox.inject({
    url:prefix+'/customer/'+path,method:'POST',headers:{origin:local},payload,remoteAddress:ip,
  })
  const ask = (email:string) => post('recovery',{email})
  const replacement = 'correct horse velvet morning'
  const reset = (token:string) => post('reset',{token,password:replacement})
  const customerRow = async () => (await db.select().from(customers).where(eq(customers.email,email)))[0]
  const currentToken = () => new URL(inbox.at(-1)!).hash.slice(1)
  try {
    expect((await request('/customer/recovery','POST','',{email})).statusCode).toBe(503)
    const staffHash = await hashPassword(credentials)
    await db.insert(staffUsers).values({email,role:'admin',passwordHash:staffHash})
    const first = cookieFrom(await post('register',{fullName:'Recovery test',email,password:credentials}),'lc_customer')
    const second = cookieFrom(await post('session',{email,password:credentials}),'lc_customer')
    const session = (cookie:string)=>sandbox.inject({url:prefix+'/customer/session',headers:{cookie}})
    expect((await session(first)).statusCode).toBe(200)
    expect((await session(second)).statusCode).toBe(200)
    const unknown = await ask('missing@example.test')
    expect(unknown.statusCode).toBe(202)
    expect((await ask(email)).body).toBe(unknown.body)
    await pool.query('select 1')
    expect(inbox).toHaveLength(0)
    await db.update(customers).set({emailVerifiedAt:new Date()}).where(eq(customers.email,email))
    expect((await ask(email)).body).toBe(unknown.body)
    await expect.poll(()=>inbox.length).toBe(1)
    const expired = currentToken()
    expect((await customerRow()).resetDigest).toBe(createHash('sha256').update(expired).digest('hex'))
    expect((await reset('x'.repeat(43))).statusCode).toBe(400)
    await db.update(customers).set({resetExpiresAt:new Date(0)}).where(eq(customers.email,email))
    expect((await reset(expired)).statusCode).toBe(400)
    failing=true
    await ask(email)
    await expect.poll(()=>inbox.length).toBe(2)
    await expect.poll(async ()=>(await customerRow()).resetDigest).toBeNull()
    expect((await reset(currentToken())).statusCode).toBe(400)
    failing=false
    await ask(email)
    await expect.poll(()=>inbox.length).toBe(3)
    expect((await ask(email)).statusCode).toBe(429)
    const token = currentToken()
    expect((await post('reset',{token,password:'short'})).statusCode).toBe(400)
    expect((await Promise.all([reset(token),reset(token)])).map(r=>r.statusCode).sort()).toEqual([204,400])
    expect((await reset(token)).statusCode).toBe(400)
    expect((await customerRow()).resetDigest).toBeNull()
    expect((await session(first)).statusCode).toBe(401)
    expect((await session(second)).statusCode).toBe(401)
    expect((await post('session',{email,password:replacement})).statusCode).toBe(200)
    expect((await db.select().from(staffUsers).where(eq(staffUsers.email,email)))[0].passwordHash).toBe(staffHash)
    await reset(token)
    expect((await reset(token)).statusCode).toBe(429)
  } finally { await sandbox.close() }
})

it('verifies ownership before issuing a one-time password reset', async () => {
  const local = 'http://127.0.0.1:4891'
  const email = 'verify-buyer@example.test'
  let code = '', link = ''
  const instance = await createApp(db, { ...config, PUBLIC_ORIGIN: local }, {
    mode: 'test',
    async verifyAddress(to, value) { expect(to).toBe(email); code = value },
    async deliver(to, value) { expect(to).toBe(email); link = value },
  })
  const post = (path: string, payload: object, cookie = '') => instance.inject({
    url: prefix + '/customer/' + path, method: 'POST', headers: { origin: local, cookie }, payload,
  })
  try {
    const cookie = cookieFrom(await post('register', { email, password: credentials, fullName: 'Test Buyer' }), 'lc_customer')
    expect(cookie).toBeTruthy()
    const verify = (payload: object) => post('email-verification', payload, cookie)
    expect((await post('email-verification', {})).statusCode).toBe(401)
    expect((await verify({})).statusCode).toBe(204)
    expect(code).toMatch(/^[a-f0-9]{12}$/)
    expect((await verify({})).statusCode).toBe(409)
    expect((await verify({ code: code === '000000000000' ? '111111111111' : '000000000000' })).statusCode).toBe(400)
    expect((await verify({ code })).statusCode).toBe(204)
    expect((await verify({ code })).statusCode).toBe(400)
    expect((await post('recovery', { email })).statusCode).toBe(202)
    await expect.poll(() => link).toContain(local + '/account/reset#')
    const input = { token: new URL(link).hash.slice(1), password: 'new customer password test' }
    expect((await post('reset', input)).statusCode).toBe(204)
    expect((await post('reset', input)).statusCode).toBe(400)
    expect((await post('session', { email, password: input.password })).statusCode).toBe(200)
  } finally { await instance.close() }
})
