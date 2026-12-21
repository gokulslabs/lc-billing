import { recoveryRoutes, type RecoveryDelivery } from './recovery.js'
import { createHash, randomBytes } from 'node:crypto'
import { and, asc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { customerRegistrationEnabled, type Config } from '../config.js'
import type { Database } from '../db/index.js'
import { productVisible } from '../catalog/routes.js'
import { categories, collections, products, skus } from '../catalog/schema.js'
import { errors, HttpError, json, slug, uuid } from '../http.js'
import { stockBalances, stockLocations } from '../inventory/schema.js'
import { hashPassword, verifyPassword } from '../auth/password.js'
import { lockOrderWrites } from '../orders/service.js'
import { fittings } from '../operations/schema.js'
import { addresses, cartLines, carts, customerSessions, customerWishlist, customers, guestSessions, guestWishlist } from './schema.js'

const sessionSeconds = 60 * 60 * 24 * 30
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const email = z.email().max(254)
const password = z.string().min(12).max(128)
const credentials = z.strictObject({ email, password })
const profileInput = z.strictObject({ fullName: z.string().trim().min(2).max(100), phone: z.string().trim().max(24) })
const deliveryPhone = z.string().trim().min(8).max(24).regex(/^(?=(?:\D*\d){8,15}\D*$)\+?[0-9 ()-]+$/)
const addressInput = z.strictObject({
  recipientName: z.string().trim().min(2).max(100), phone: deliveryPhone,
  addressLine1: z.string().trim().min(3).max(200), addressLine2: z.string().trim().max(200).default(''),
  city: z.string().trim().min(2).max(100), state: z.string().trim().min(2).max(100),
  pinCode: z.string().regex(/^[1-9][0-9]{5}$/), isDefault: z.boolean().default(false),
})
const addLine = z.strictObject({ skuId: uuid, quantity: z.number().int().min(1).max(99).default(1) })
const quantityInput = z.strictObject({ quantity: z.number().int().min(1).max(99) })
const wishlistInput = z.strictObject({ products: z.array(z.string().min(1).max(120)).max(100) })
const customerOutput = z.object({ id: uuid, email, fullName: z.string(), phone: z.string() })
const addressOutput = z.object({
  id: uuid, recipientName: z.string(), phone: z.string(), addressLine1: z.string(), addressLine2: z.string(),
  city: z.string(), state: z.string(), pinCode: z.string(), isDefault: z.boolean(),
})

export type Owner = { customerId: string; guestHash?: never } | { customerId?: never; guestHash: string }
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

const customerFields = { id: customers.id, email: customers.email, fullName: customers.fullName, phone: customers.phone }
const wishlistResponse = json(z.object({ items: z.array(z.string()) }))
const expiry = () => new Date(Date.now() + sessionSeconds * 1000)
const validToken = (token: string | undefined): token is string => !!token && /^[A-Za-z0-9_-]{43}$/.test(token)

function validated<T>(schema: z.ZodType<T>, value: unknown): T {
  const input = schema.safeParse(value)
  if (!input.success) throw new HttpError(400, 'INVALID_DETAILS', 'Check the details and try again')
  return input.data
}

export function customerRoutes(app: FastifyInstance, db: Database, config: Config, recovery?: RecoveryDelivery) {
  const secure = config.PUBLIC_ORIGIN.startsWith('https:')
  const customerCookie = secure ? '__Host-lc_customer' : 'lc_customer'
  const guestCookie = secure ? '__Host-lc_guest' : 'lc_guest'
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'strict' as const, secure }

  let pendingPasswords = 0
  async function checkPassword<T>(work: () => Promise<T>) {
    if (pendingPasswords >= 2) throw new HttpError(503, 'LOGIN_BUSY', 'Please retry in a moment')
    pendingPasswords++
    try { return await work() }
    finally { pendingPasswords-- }
  }

  recoveryRoutes(app, db, config, recovery, password, value => checkPassword(() => hashPassword(value)), requireCustomer)

  async function customerFor(request: FastifyRequest, tx: Database | Transaction = db, lock = false) {
    const token = request.cookies[customerCookie]
    if (!validToken(token)) return null
    const query = tx.select(customerFields)
      .from(customerSessions).innerJoin(customers, eq(customerSessions.customerId, customers.id))
      .where(and(eq(customerSessions.tokenHash, digest(token)), gt(customerSessions.expiresAt, new Date()), isNull(customers.closedAt)))
    const [row] = await (lock ? query.for('update', { of: customers }) : query)
    return row ?? null
  }

  async function requireCustomer(request: FastifyRequest) {
    const customer = await customerFor(request)
    if (!customer) throw new HttpError(401, 'CUSTOMER_AUTH_REQUIRED', 'Sign in to your account')
    return customer
  }

  async function lockGuest(tx: Transaction, token: string) {
    const hash = digest(token)
    const [session] = await tx.select({ hash: guestSessions.tokenHash }).from(guestSessions)
      .where(and(eq(guestSessions.tokenHash, hash), gt(guestSessions.expiresAt, new Date()))).for('update')
    return session?.hash
  }

  async function createGuest(tx: Transaction) {
    const token = randomBytes(32).toString('base64url')
    const hash = digest(token)
    await tx.execute(sql`delete from guest_shopping_sessions where token_hash in (
      select token_hash from guest_shopping_sessions where expires_at <= now()
      order by expires_at limit 50 for update skip locked
    )`)
    await tx.insert(guestSessions).values({ tokenHash: hash, expiresAt: expiry() })
    return { token, hash }
  }

  // A shopping write and its readback share the same owner lock as login's merge.
  // A request carrying a consumed cookie must retry using the current browser session.
  async function withShopping<T>(request: FastifyRequest, reply: FastifyReply,
    work: (tx: Transaction, owner: Owner) => Promise<T>) {
    let newToken: string | undefined
    const result = await db.transaction(async tx => {
      const customer = await customerFor(request, tx, true)
      if (customer) return work(tx, { customerId: customer.id })
      const guest = request.cookies[guestCookie]
      const hash = validToken(guest) ? await lockGuest(tx, guest) : undefined
      if (hash) return work(tx, { guestHash: hash })
      if (request.method !== 'GET' && (guest || request.cookies[customerCookie])) {
        throw new HttpError(409, 'SHOP_SESSION_CHANGED', 'Your shopping session changed. Refresh the page and try again.')
      }
      const fresh = await createGuest(tx)
      newToken = fresh.token
      return work(tx, { guestHash: fresh.hash })
    })
    if (newToken) reply.setCookie(guestCookie, newToken, { ...cookieOptions, maxAge: sessionSeconds })
    return result
  }

  async function cartFor(tx: Transaction, owner: Owner) {
    const condition = owner.customerId ? eq(carts.customerId, owner.customerId) : eq(carts.guestTokenHash, owner.guestHash!)
    const [cart] = await tx.select().from(carts).where(condition)
    if (cart) return cart
    const [created] = await tx.insert(carts).values(owner.customerId
      ? { customerId: owner.customerId } : { guestTokenHash: owner.guestHash! }).returning()
    return created
  }

  async function mergeGuest(tx: Transaction, customerId: string, guestHash: string) {
    const [guestCart] = await tx.select().from(carts).where(eq(carts.guestTokenHash, guestHash))
    if (guestCart) {
      const target = await cartFor(tx, { customerId })
      const lines = await tx.select().from(cartLines).where(eq(cartLines.cartId, guestCart.id))
      if (lines.length) await tx.insert(cartLines).values(lines.map(line => ({ ...line, cartId: target.id })))
        .onConflictDoUpdate({
          target: [cartLines.cartId, cartLines.skuId],
          set: { quantity: sql`least(99, ${cartLines.quantity} + excluded.quantity)` },
        })
    }
    const saved = await tx.select().from(guestWishlist).where(eq(guestWishlist.guestTokenHash, guestHash))
    if (saved.length) await tx.insert(customerWishlist).values(saved.map(row => ({ customerId, productId: row.productId }))).onConflictDoNothing()
    await tx.delete(guestSessions).where(eq(guestSessions.tokenHash, guestHash))
  }

  async function startSession(request: FastifyRequest, reply: FastifyReply,
    getCustomer: (tx: Transaction) => Promise<z.infer<typeof customerOutput>>) {
    const token = randomBytes(32).toString('base64url')
    const previous = request.cookies[customerCookie]
    const guest = request.cookies[guestCookie]
    const customer = await db.transaction(async tx => {
      // Always lock guest before account so two requests cannot consume the same bag.
      const hash = validToken(guest) ? await lockGuest(tx, guest) : undefined
      const user = await getCustomer(tx)
      if (hash) await mergeGuest(tx, user.id, hash)
      if (validToken(previous)) await tx.delete(customerSessions).where(eq(customerSessions.tokenHash, digest(previous)))
      await tx.delete(customerSessions).where(lte(customerSessions.expiresAt, new Date()))
      await tx.insert(customerSessions).values({ tokenHash: digest(token), customerId: user.id, expiresAt: expiry() })
      return user
    })
    reply.setCookie(customerCookie, token, { ...cookieOptions, maxAge: sessionSeconds })
    if (guest) reply.clearCookie(guestCookie, cookieOptions)
    return customer
  }

  async function publicCart(tx: Transaction, cartId: string) {
    const rows = await tx.select({
      skuId: skus.id, slug: products.slug, productName: products.name, color: skus.color, size: skus.size,
      image: sql<string>`coalesce((select g.value->>'image' from jsonb_array_elements(${products.gallery}) g(value) where g.value->>'color' is null or g.value->>'color' = ${skus.color} order by case when g.value->>'color' = ${skus.color} then 0 else 1 end limit 1), '')`,
      quantity: cartLines.quantity, currentPricePaise: sql<number>`coalesce(${skus.salePaise},${skus.pricePaise})`, priceAtAddPaise: cartLines.pricePaiseAtAdd,
      active: skus.active, published: products.published, archived: products.archived,
      collectionPublished: collections.published, categoryPublished: sql<boolean>`coalesce(${categories.published}, true)`,
      available: sql<number>`coalesce((select sum(b.on_hand - b.reserved - b.allocated) from ${stockBalances} b join ${stockLocations} l on l.id = b.location_id where b.sku_id = ${skus.id} and l.online), 0)::float8`,
    }).from(cartLines).innerJoin(skus, eq(cartLines.skuId, skus.id)).innerJoin(products, eq(skus.productId, products.id))
      .innerJoin(collections, eq(products.collectionId, collections.id)).leftJoin(categories, eq(products.categoryId, categories.id))
      .where(eq(cartLines.cartId, cartId)).orderBy(asc(products.name), asc(skus.color), asc(skus.size))
    return { items: rows.map(row => {
      const visible = row.published && !row.archived && row.collectionPublished && row.categoryPublished
      const sellable = visible && row.active
      return {
        skuId: row.skuId, slug: row.slug, productName: visible ? row.productName : 'Unavailable piece',
        color: visible ? row.color : '', size: visible ? row.size : '', image: visible ? row.image : '',
        quantity: row.quantity, currentPricePaise: visible ? row.currentPricePaise : row.priceAtAddPaise,
        priceAtAddPaise: row.priceAtAddPaise, available: sellable ? row.available : 0,
        availability: row.archived ? 'archived' : !sellable ? 'unavailable' : row.available < 1 ? 'out_of_stock' : 'available',
        priceChanged: visible && row.currentPricePaise !== row.priceAtAddPaise,
        quantityAvailable: sellable && row.available >= row.quantity,
      }
    }) }
  }

  async function usableSku(tx: Transaction, skuId: string) {
    const [row] = await tx.select({
      skuId: skus.id, price: sql<number>`coalesce(${skus.salePaise},${skus.pricePaise})`, active: skus.active, published: products.published, archived: products.archived,
      collectionPublished: collections.published, categoryPublished: sql<boolean>`coalesce(${categories.published}, true)`,
      available: sql<number>`coalesce((select sum(b.on_hand - b.reserved - b.allocated) from ${stockBalances} b join ${stockLocations} l on l.id = b.location_id where b.sku_id = ${skus.id} and l.online), 0)::float8`,
    }).from(skus).innerJoin(products, eq(skus.productId, products.id)).innerJoin(collections, eq(products.collectionId, collections.id))
      .leftJoin(categories, eq(products.categoryId, categories.id)).where(eq(skus.id, skuId))
    if (!row || !row.active || !row.published || row.archived || !row.collectionPublished || !row.categoryPublished) {
      throw new HttpError(409, 'SKU_UNAVAILABLE', 'This piece is no longer available')
    }
    if (row.available < 1) throw new HttpError(409, 'OUT_OF_STOCK', 'This size is currently out of stock')
    return row
  }

  app.post<{ Body: z.infer<typeof credentials> & { fullName: string; phone?: string } }>('/customer/register', {
    onRequest: async () => {
      if (!customerRegistrationEnabled(config)) {
        throw new HttpError(503, 'REGISTRATION_UNAVAILABLE', 'Customer registration is currently closed')
      }
    },
    config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
    schema: { tags: ['Customer'], body: json(z.strictObject({ ...credentials.shape, fullName: profileInput.shape.fullName, phone: profileInput.shape.phone.optional() })), response: { 201: json(customerOutput), ...errors(400, 409, 429, 503) } },
  }, async (request, reply) => {
    const details = validated(profileInput, { fullName: request.body.fullName, phone: request.body.phone ?? '' })
    const passwordHash = await checkPassword(() => hashPassword(request.body.password))
    const customer = await startSession(request, reply, async tx => {
      const [created] = await tx.insert(customers).values({
        ...details, email: request.body.email.toLowerCase(), passwordHash,
      }).onConflictDoNothing({ target: customers.email }).returning(customerFields)
      if (!created) throw new HttpError(409, 'EMAIL_IN_USE', 'An account already exists for this email')
      return created
    })
    return reply.code(201).send(customer)
  })

  app.post<{ Body: z.infer<typeof credentials> }>('/customer/session', {
    config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
    schema: { tags: ['Customer'], body: json(credentials), response: { 200: json(customerOutput), ...errors(400, 401, 429, 503) } },
  }, async (request, reply) => {
    const denied = () => new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect')
    const [customer] = await db.select().from(customers).where(and(eq(customers.email, request.body.email.toLowerCase()), isNull(customers.closedAt)))
    const valid = await checkPassword(() => verifyPassword(request.body.password, customer?.passwordHash))
    if (!customer || !valid) throw denied()
    return startSession(request, reply, async tx => {
      const [current] = await tx.select().from(customers).where(eq(customers.id, customer.id)).for('update')
      if (!current || current.closedAt || current.passwordHash !== customer.passwordHash) throw denied()
      return { id: current.id, email: current.email, fullName: current.fullName, phone: current.phone }
    })
  })

  app.get('/customer/session', { schema: { tags: ['Customer'], security: [{ customerSession: [] }], response: { 200: json(customerOutput), ...errors(401) } } }, async request => requireCustomer(request))
  app.delete('/customer/session', { schema: { tags: ['Customer'], response: { 204: { type: 'null' } } } }, async (request, reply) => {
    const token = request.cookies[customerCookie]
    if (validToken(token)) await db.delete(customerSessions).where(eq(customerSessions.tokenHash, digest(token)))
    // A repeated logout should leave the current guest bag available.
    return reply.clearCookie(customerCookie, cookieOptions).code(204).send()
  })

  const security = [{ customerSession: [] }]
  const passwordChange = z.strictObject({ currentPassword: password, newPassword: password })
  const closure = z.strictObject({ currentPassword: password, confirmation: z.literal('CLOSE') })
  const wrongPassword = () => new HttpError(401, 'INVALID_PASSWORD', 'The current password is incorrect')

  async function confirmedPassword(request: FastifyRequest, currentPassword: string) {
    const owner = await requireCustomer(request)
    const [row] = await db.select().from(customers).where(eq(customers.id, owner.id))
    if (!(await checkPassword(() => verifyPassword(currentPassword, row?.passwordHash))) || !row || row.closedAt) throw wrongPassword()
    return row
  }
  async function validateCurrent(request: FastifyRequest, tx: Transaction, previous: typeof customers.$inferSelect) {
    if (!(await customerFor(request, tx, true))) throw wrongPassword()
    const [row] = await tx.select().from(customers).where(eq(customers.id, previous.id))
    if (!row || row.closedAt || row.passwordHash !== previous.passwordHash) throw wrongPassword()
  }

  app.get('/customer/security', { schema: { tags: ['Customer'], security,
    response: { 200: json(z.object({ closureEnabled: z.boolean() })), ...errors(401) } },
  }, async request => {
    await requireCustomer(request)
    return { closureEnabled: config.LC_ENABLE_CUSTOMER_CLOSURE === '1' }
  })

  app.put<{ Body: z.infer<typeof passwordChange> }>('/customer/password', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    schema: { tags: ['Customer'], security, body: json(passwordChange), response: { 204: { type: 'null' }, ...errors(400, 401, 429, 503) } },
  }, async (request, reply) => {
    const current = await confirmedPassword(request, request.body.currentPassword)
    const replacement = await checkPassword(() => hashPassword(request.body.newPassword))
    await db.transaction(async tx => {
      await validateCurrent(request, tx, current)
      await tx.update(customers).set({ passwordHash: replacement, resetDigest: null, resetExpiresAt: null }).where(eq(customers.id, current.id))
      await tx.delete(customerSessions).where(eq(customerSessions.customerId, current.id))
    })
    return reply.clearCookie(customerCookie, cookieOptions).code(204).send()
  })

  app.post<{ Body: z.infer<typeof closure> }>('/customer/closure', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    schema: { tags: ['Customer'], security, body: json(closure), response: { 204: { type: 'null' }, ...errors(400, 401, 409, 429, 503) } },
  }, async (request, reply) => {
    if (config.LC_ENABLE_CUSTOMER_CLOSURE !== '1') throw new HttpError(503, 'CLOSURE_UNAVAILABLE', 'Contact the atelier about closing your account')
    const current = await confirmedPassword(request, request.body.currentPassword)
    await db.transaction(async tx => {
      await validateCurrent(request, tx, current)
      await lockOrderWrites(tx)
      const { rows: [open] } = await tx.execute<{ blocked: boolean }>(sql`
        select exists(select 1 from customer_orders o left join fulfillment_credits fc on fc.order_id=o.id
          where o.customer_id=${current.id} and (o.inventory_state in ('reserved','allocated')
          or exists(select 1 from order_shipments s where s.order_id=o.id and s.status not in ('delivered','returned','cancelled'))
          or exists(select 1 from aftercare_cases a where a.order_id=o.id and (a.status in ('requested','received')
            or a.status='approved' and a.kind<>'cancellation'
            or a.status='inspected' and a.kind='exchange' and not a.exchange_credited and not exists(
              select 1 from order_shipments s where s.exchange_id=a.id and s.status in ('delivered','returned'))))
          or case when o.status in ('cancelled','expired') then 0
            else (o.snapshot->'totals'->>'totalPaise')::bigint-coalesce(fc.credit_paise,0) end
            <> coalesce((select sum(collected_paise-refunded_paise) from payment_ledger where order_id=o.id),0)))
          or exists(select 1 from bespoke_fittings where customer_id=${current.id} and status not in ('completed','cancelled')) as blocked
      `)
      if (open.blocked) throw new HttpError(409, 'CUSTOMER_WORK_OPEN', 'Resolve outstanding orders, payments, returns and fittings before closing this account')
      await tx.delete(customerSessions).where(eq(customerSessions.customerId, current.id))
      await tx.delete(addresses).where(eq(addresses.customerId, current.id))
      await tx.delete(customerWishlist).where(eq(customerWishlist.customerId, current.id))
      const [cart] = await tx.delete(carts).where(eq(carts.customerId, current.id)).returning({ id: carts.id })
      if (cart) await tx.execute(sql`delete from checkout_quotes q where q.cart_id=${cart.id}
        and not exists(select 1 from customer_orders where quote_id=q.id)`)
      await tx.delete(fittings).where(eq(fittings.customerId, current.id))
      await tx.update(customers).set({ fullName: 'Closed account', phone: '', email: current.id + '@closed.invalid',
        passwordHash: '', emailVerifiedAt: null, resetDigest: null, resetExpiresAt: null, closedAt: new Date() }).where(eq(customers.id, current.id))
    })
    return reply.clearCookie(customerCookie, cookieOptions).code(204).send()
  })

  app.patch<{ Body: z.infer<typeof profileInput> }>('/customer/profile', {
    schema: { tags: ['Customer'], security: [{ customerSession: [] }], body: json(profileInput), response: { 200: json(customerOutput), ...errors(400, 401) } },
  }, async request => {
    const customer = await requireCustomer(request)
    const [updated] = await db.update(customers).set(validated(profileInput, request.body))
      .where(and(eq(customers.id, customer.id), isNull(customers.closedAt))).returning(customerFields)
    if (!updated) throw new HttpError(401, 'CUSTOMER_AUTH_REQUIRED', 'Sign in to your account')
    return updated
  })

  app.get('/customer/addresses', {
    schema: { tags: ['Customer'], security: [{ customerSession: [] }], response: { 200: json(z.object({ items: z.array(addressOutput) })), ...errors(401) } },
  }, async request => {
    const customer = await requireCustomer(request)
    return { items: await db.select({ id: addresses.id, recipientName: addresses.recipientName, phone: addresses.phone, addressLine1: addresses.addressLine1, addressLine2: addresses.addressLine2, city: addresses.city, state: addresses.state, pinCode: addresses.pinCode, isDefault: addresses.isDefault }).from(addresses).where(eq(addresses.customerId, customer.id)).orderBy(asc(addresses.createdAt)) }
  })
  app.post<{ Body: z.infer<typeof addressInput> }>('/customer/addresses', {
    schema: { tags: ['Customer'], security: [{ customerSession: [] }], body: json(addressInput), response: { 201: json(addressOutput), ...errors(400, 401, 409) } },
  }, async (request, reply) => {
    const customer = await requireCustomer(request)
    const input = validated(addressInput, request.body)
    const items = await db.transaction(async tx => {
      if (!(await customerFor(request, tx, true))) throw new HttpError(401, 'CUSTOMER_AUTH_REQUIRED', 'Sign in to your account')
      const [count] = await tx.select({ count: sql<number>`count(*)::int` }).from(addresses).where(eq(addresses.customerId, customer.id))
      if (count.count >= 8) throw new HttpError(409, 'ADDRESS_LIMIT', 'You can save up to eight addresses')
      if (input.isDefault) await tx.update(addresses).set({ isDefault: false }).where(eq(addresses.customerId, customer.id))
      return tx.insert(addresses).values({ ...input, customerId: customer.id, isDefault: input.isDefault || count.count === 0 }).returning()
    })
    return reply.code(201).send(items[0])
  })
  app.delete<{ Params: { id: string } }>('/customer/addresses/:id', {
    schema: { tags: ['Customer'], security: [{ customerSession: [] }], params: json(z.object({ id: uuid })), response: { 204: { type: 'null' }, ...errors(401, 404) } },
  }, async (request, reply) => {
    const customer = await requireCustomer(request)
    await db.transaction(async tx => {
      if (!(await customerFor(request, tx, true))) throw new HttpError(401, 'CUSTOMER_AUTH_REQUIRED', 'Sign in to your account')
      const owned = eq(addresses.customerId, customer.id)
      const [removed] = await tx.delete(addresses).where(and(eq(addresses.id, request.params.id), owned)).returning()
      if (!removed) throw new HttpError(404, 'ADDRESS_NOT_FOUND', 'Address was not found')
      if (removed.isDefault) {
        const [next] = await tx.select({ id: addresses.id }).from(addresses).where(owned)
          .orderBy(asc(addresses.createdAt), asc(addresses.id)).limit(1)
        if (next) await tx.update(addresses).set({ isDefault: true }).where(eq(addresses.id, next.id))
      }
    })
    return reply.code(204).send()
  })

  const cartResponse = json(z.object({ items: z.array(z.record(z.string(), z.unknown())) }))
  const skuParams = json(z.object({ skuId: uuid }))
  app.get('/shop/cart', { schema: { tags: ['Shopping'], response: { 200: cartResponse, ...errors() } } },
    (request, reply) => withShopping(request, reply, async (tx, owner) => publicCart(tx, (await cartFor(tx, owner)).id)))

  app.post<{ Body: z.infer<typeof addLine> }>('/shop/cart/lines', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { tags: ['Shopping'], body: json(addLine), response: { 200: cartResponse, ...errors(400, 409, 429) } },
  }, (request, reply) => withShopping(request, reply, async (tx, owner) => {
    const stock = await usableSku(tx, request.body.skuId)
    const cart = await cartFor(tx, owner)
    const line = and(eq(cartLines.cartId, cart.id), eq(cartLines.skuId, stock.skuId))
    const [prior] = await tx.select().from(cartLines).where(line)
    const quantity = (prior?.quantity ?? 0) + (request.body.quantity ?? 1)
    if (quantity > 99 || quantity > stock.available) {
      throw new HttpError(409, 'QUANTITY_UNAVAILABLE', `You can add up to ${Math.min(99, stock.available)} in this size`)
    }
    if (prior) await tx.update(cartLines).set({ quantity }).where(line)
    else await tx.insert(cartLines).values({ cartId: cart.id, skuId: stock.skuId, quantity, pricePaiseAtAdd: stock.price })
    await tx.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id))
    return publicCart(tx, cart.id)
  }))

  app.put<{ Params: { skuId: string }; Body: z.infer<typeof quantityInput> }>('/shop/cart/lines/:skuId', {
    schema: { tags: ['Shopping'], params: skuParams, body: json(quantityInput), response: { 200: cartResponse, ...errors(400, 404, 409) } },
  }, (request, reply) => withShopping(request, reply, async (tx, owner) => {
    const cart = await cartFor(tx, owner)
    const condition = and(eq(cartLines.cartId, cart.id), eq(cartLines.skuId, request.params.skuId))
    const [line] = await tx.select().from(cartLines).where(condition)
    if (!line) throw new HttpError(404, 'CART_LINE_NOT_FOUND', 'This bag item was not found')
    if (request.body.quantity > line.quantity) {
      const stock = await usableSku(tx, request.params.skuId)
      if (request.body.quantity > stock.available) {
        throw new HttpError(409, 'QUANTITY_UNAVAILABLE', `Only ${stock.available} available in this size`)
      }
    }
    await tx.update(cartLines).set({ quantity: request.body.quantity }).where(condition)
    await tx.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id))
    return publicCart(tx, cart.id)
  }))

  app.put<{ Params: { skuId: string }; Body: z.infer<typeof quantityInput> }>('/shop/legacy-cart/:skuId', {
    schema: { tags: ['Shopping'], params: skuParams, body: json(quantityInput), response: { 200: cartResponse, ...errors(400, 404, 409) } },
  }, (request, reply) => withShopping(request, reply, async (tx, owner) => {
    if (owner.customerId) throw new HttpError(409, 'IMPORT_GUEST_ONLY', 'Import the previous bag as a guest')
    const cart = await cartFor(tx, owner)
    const skuId = request.params.skuId
    const key = and(eq(cartLines.cartId, cart.id), eq(cartLines.skuId, skuId))
    const [line] = await tx.select().from(cartLines).where(key)
    const { quantity } = request.body
    if ((line?.quantity ?? 0) < quantity) {
      const stock = await usableSku(tx, skuId)
      if (stock.available < quantity) throw new HttpError(409, 'QUANTITY_UNAVAILABLE', 'The previous quantity is no longer available')
      if (line) await tx.update(cartLines).set({ quantity }).where(key)
      else await tx.insert(cartLines).values({ cartId: cart.id, skuId, quantity, pricePaiseAtAdd: stock.price })
      await tx.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id))
    }
    return publicCart(tx, cart.id)
  }))

  app.delete<{ Params: { skuId: string } }>('/shop/cart/lines/:skuId', {
    schema: { tags: ['Shopping'], params: skuParams, response: { 204: { type: 'null' }, ...errors(409) } },
  }, async (request, reply) => {
    await withShopping(request, reply, async (tx, owner) => {
      const cart = await cartFor(tx, owner)
      await tx.delete(cartLines).where(and(eq(cartLines.cartId, cart.id), eq(cartLines.skuId, request.params.skuId)))
    })
    return reply.code(204).send()
  })

  async function savedProducts(tx: Transaction, owner: Owner) {
    const query = owner.customerId
      ? tx.select({ id: products.id, slug: products.slug }).from(customerWishlist)
        .innerJoin(products, eq(customerWishlist.productId, products.id)).where(eq(customerWishlist.customerId, owner.customerId))
      : tx.select({ id: products.id, slug: products.slug }).from(guestWishlist)
        .innerJoin(products, eq(guestWishlist.productId, products.id)).where(eq(guestWishlist.guestTokenHash, owner.guestHash!))
    return query.orderBy(asc(products.slug))
  }

  async function addSaved(tx: Transaction, owner: Owner, ids: string[]) {
    if (!ids.length) return
    if (owner.customerId) {
      const customerId = owner.customerId
      await tx.insert(customerWishlist).values(ids.map(productId => ({ customerId, productId }))).onConflictDoNothing()
    } else {
      const guestTokenHash = owner.guestHash!
      await tx.insert(guestWishlist).values(ids.map(productId => ({ guestTokenHash, productId }))).onConflictDoNothing()
    }
  }

  async function removeSaved(tx: Transaction, owner: Owner, ids: string[]) {
    if (!ids.length) return
    if (owner.customerId) await tx.delete(customerWishlist).where(and(eq(customerWishlist.customerId, owner.customerId), inArray(customerWishlist.productId, ids)))
    else await tx.delete(guestWishlist).where(and(eq(guestWishlist.guestTokenHash, owner.guestHash!), inArray(guestWishlist.productId, ids)))
  }

  async function visibleWishlistIds(tx: Transaction, slugs: string[]) {
    if (!slugs.length) return []
    const found = await tx.select({ id: products.id }).from(products)
      .innerJoin(collections, eq(products.collectionId, collections.id)).leftJoin(categories, eq(products.categoryId, categories.id))
      .where(and(inArray(products.slug, slugs), productVisible))
    if (found.length !== slugs.length) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'A saved piece is no longer available')
    return found.map(row => row.id)
  }

  app.get('/shop/wishlist', { schema: { tags: ['Shopping'], response: { 200: wishlistResponse, ...errors() } } },
    (request, reply) => withShopping(request, reply, async (tx, owner) => ({
      items: (await savedProducts(tx, owner)).map(row => row.slug),
    })))

  app.put<{ Body: z.infer<typeof wishlistInput> }>('/shop/wishlist', {
    schema: { tags: ['Shopping'], body: json(wishlistInput), response: { 200: wishlistResponse, ...errors(400, 404, 409) } },
  }, (request, reply) => withShopping(request, reply, async (tx, owner) => {
    const slugs = [...new Set(request.body.products)].sort()
    const saved = await savedProducts(tx, owner)
    const added = await visibleWishlistIds(tx, slugs.filter(slug => !saved.some(row => row.slug === slug)))
    await removeSaved(tx, owner, saved.filter(row => !slugs.includes(row.slug)).map(row => row.id))
    await addSaved(tx, owner, added)
    return { items: slugs }
  }))

  for (const method of ['PUT', 'DELETE'] as const) {
    app.route<{ Params: { slug: string } }>({
      method, url: '/shop/wishlist/:slug',
      schema: { tags: ['Shopping'], params: json(z.object({ slug })), response: { 200: wishlistResponse, ...errors(400, 404, 409) } },
      handler: (request, reply) => withShopping(request, reply, async (tx, owner) => {
        const saved = await savedProducts(tx, owner)
        const present = saved.find(row => row.slug === request.params.slug)
        if (method === 'PUT' && !present) {
          if (saved.length >= 100) throw new HttpError(409, 'WISHLIST_LIMIT', 'You can save up to 100 pieces')
          await addSaved(tx, owner, await visibleWishlistIds(tx, [request.params.slug]))
        }
        if (method === 'DELETE' && present) await removeSaved(tx, owner, [present.id])
        return { items: (await savedProducts(tx, owner)).map(row => row.slug) }
      }),
    })
  }
  return { withShopping, cartFor, customerFor, requireCustomer }
}
