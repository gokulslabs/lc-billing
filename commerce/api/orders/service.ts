import { randomBytes } from 'node:crypto'
import { and, asc, desc, eq, gt, inArray, lt, lte, notExists, sql, type SQL } from 'drizzle-orm'
import type { Database } from '../db/index.js'
import { productVisible } from '../catalog/routes.js'
import { categories, collections, products, skus } from '../catalog/schema.js'
import { addresses, cartLines, customers } from '../customer/schema.js'
import type { Owner, Transaction } from '../customer/routes.js'
import { stockBalances, stockLocations } from '../inventory/schema.js'
import { financeForOrders, paymentSummary } from '../finance/service.js'
import { checkoutDiscount } from '../operations/promotions.js'
import type { Settings } from '../operations/contracts.js'
import type { DeliveryPolicy } from '../fulfillment/contracts.js'
import { closeOrderFulfillment, serviceRegion } from '../fulfillment/order-support.js'
import { HttpError } from '../http.js'
import { deliveryAddress, type CheckoutPolicy, type Destination, type Snapshot } from './contracts.js'
import { orderEvents, orders, orderStock, quotes, type Status } from './schema.js'

type Order = typeof orders.$inferSelect
type StockAllocation = Pick<typeof orderStock.$inferInsert, 'skuId' | 'locationId' | 'quantity'>

// This is also the catalog and location write lock. Take it before balance rows.
export const lockOrderWrites = (tx: Transaction) => tx.execute(sql`select pg_advisory_xact_lock(727230032)`)
const balanceKey = (row: StockAllocation) => and(eq(stockBalances.skuId, row.skuId), eq(stockBalances.locationId, row.locationId))
const afterSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000)

export function inclusiveTax(paise: number, basisPoints: number) {
  const denominator = BigInt(10000 + basisPoints)
  return Number((BigInt(paise) * BigInt(basisPoints) + denominator / 2n) / denominator)
}

export async function readSnapshot(tx: Transaction, cartId: string, owner: Owner, destination: Destination,
  inputEmail: string | undefined, policy: CheckoutPolicy, paymentMethod?: Snapshot['paymentMethod'], delivery?: DeliveryPolicy, code?: string, business?: Settings['policies']): Promise<Snapshot> {
  const lines = await tx.select({
    skuId: skus.id, code: skus.code, slug: products.slug, name: products.name, color: skus.color, size: skus.size,
    quantity: cartLines.quantity, unitPaise: sql<number>`coalesce(${skus.salePaise},${skus.pricePaise})`,
    collection: collections.slug, onSale: sql<boolean>`${skus.salePaise} is not null`,
    sellable: sql<boolean>`coalesce((${productVisible}), false) and ${skus.active}`,
  }).from(cartLines).innerJoin(skus, eq(skus.id, cartLines.skuId)).innerJoin(products, eq(products.id, skus.productId))
    .innerJoin(collections, eq(collections.id, products.collectionId)).leftJoin(categories, eq(categories.id, products.categoryId))
    .where(eq(cartLines.cartId, cartId)).orderBy(asc(skus.id)).limit(51)
  if (!lines.length) throw new HttpError(409, 'CART_EMPTY', 'Add a piece to your bag before checking out')
  if (lines.length > 50) throw new HttpError(409, 'CART_TOO_LARGE', 'Your bag can contain up to 50 different sizes and colours at checkout')
  if (lines.some(line => !line.sellable)) throw new HttpError(409, 'STOCK_UNAVAILABLE', 'Remove unavailable pieces from your bag and try again')

  let inputAddress
  if ('addressId' in destination) {
    if (!owner.customerId) throw new HttpError(404, 'ADDRESS_NOT_FOUND', 'Delivery address was not found')
    const [saved] = await tx.select().from(addresses).where(and(eq(addresses.id, destination.addressId), eq(addresses.customerId, owner.customerId)))
    if (!saved) throw new HttpError(404, 'ADDRESS_NOT_FOUND', 'Delivery address was not found')
    const { id: _id, customerId: _customer, isDefault: _default, createdAt: _date, ...values } = saved
    inputAddress = values
  } else inputAddress = destination.address

  const normalized = Object.fromEntries(Object.entries(inputAddress).map(([key, value]) => [key, value.trim()]))
  const address = deliveryAddress.safeParse(normalized)
  if (!address.success) throw new HttpError(400, 'INVALID_ADDRESS', 'Check the recipient, delivery phone and Indian PIN code')

  let email = inputEmail?.trim().toLowerCase()
  if (owner.customerId) {
    const [customer] = await tx.select({ email: customers.email }).from(customers).where(eq(customers.id, owner.customerId))
    email = customer.email
  }
  if (!email) throw new HttpError(400, 'EMAIL_REQUIRED', 'Enter an email address to identify your guest order')

  const region = serviceRegion(delivery, address.data.pinCode)
  if (delivery && !region) throw new HttpError(409, 'DELIVERY_UNAVAILABLE', 'This PIN code is outside our delivery regions')
  if (region && !region.cod && paymentMethod === 'cod') throw new HttpError(409, 'COD_UNAVAILABLE', 'Cash on delivery is unavailable for this PIN code')
  const adjustment = code ? await checkoutDiscount(tx, code, email, lines) : undefined
  const merchandisePaise = lines.reduce((sum, line) => sum + line.quantity * line.unitPaise, 0) - (adjustment?.discount ?? 0)
  const deliveryPaise = policy.freeDeliveryAtPaise !== null && merchandisePaise >= policy.freeDeliveryAtPaise ? 0 : (region?.deliveryPaise ?? policy.deliveryPaise)
  return {
    ...(paymentMethod ? { paymentMethod } : {}),
    ...(adjustment ? { promotion: adjustment.promotion } : {}),
    ...(business ? { invoiceSeller: business.finance?.invoice ?? null, recordingMethods: business.finance?.recordingMethods ?? [] } : {}),
    ...(business ? { aftercare: business.delivery ? { returnDays: business.delivery.returnDays, exchangeDays: business.delivery.exchangeDays, cancellationHours: business.cancellationHours } : null } : {}),
    lines: lines.map(({ sellable: _, onSale: _sale, ...line }) => ({ ...line, ...(adjustment?.lines.has(line.skuId) ? { discountPaise: adjustment.lines.get(line.skuId) } : {}) })), email, address: { ...address.data, country: 'IN' },
    totals: { merchandisePaise, ...(adjustment ? { discountPaise: adjustment.discount } : {}), deliveryPaise, totalPaise: merchandisePaise + deliveryPaise, currency: 'INR',
      includedTaxPaise: inclusiveTax(merchandisePaise, policy.merchandiseTaxBps) + inclusiveTax(deliveryPaise, policy.deliveryTaxBps) },
    tax: { merchandiseTaxBps: policy.merchandiseTaxBps, deliveryTaxBps: policy.deliveryTaxBps, inclusive: true },
  }
}

export async function stockPlan(tx: Transaction, snapshot: Snapshot, lock: boolean) {
  const query = tx.select({
    skuId: stockBalances.skuId, locationId: stockBalances.locationId,
    free: sql<number>`${stockBalances.onHand} - ${stockBalances.reserved} - ${stockBalances.allocated}`,
  }).from(stockBalances).innerJoin(stockLocations, eq(stockLocations.id, stockBalances.locationId))
    .where(and(eq(stockLocations.online, true), inArray(stockBalances.skuId, snapshot.lines.map(line => line.skuId))))
    .orderBy(asc(stockBalances.skuId), asc(stockBalances.locationId))
  const balances = await (lock ? query.for('update', { of: stockBalances }) : query)
  const allocation: StockAllocation[] = []
  for (const line of snapshot.lines) {
    let remaining = line.quantity
    for (const row of balances) {
      if (row.skuId !== line.skuId || row.free === 0 || remaining === 0) continue
      const quantity = Math.min(remaining, row.free)
      allocation.push({ skuId: row.skuId, locationId: row.locationId, quantity })
      remaining -= quantity
    }
    if (remaining > 0) throw new HttpError(409, 'STOCK_UNAVAILABLE', `There is insufficient online stock for ${line.name} in ${line.color}, ${line.size}`)
  }
  return allocation
}

export async function createOrder(tx: Transaction, quote: typeof quotes.$inferSelect, owner: Owner,
  snapshot: Snapshot, allocation: StockAllocation[], seconds: number) {
  const [order] = await tx.insert(orders).values({
    reference: 'LC-' + randomBytes(8).toString('hex').toUpperCase(), quoteId: quote.id, customerId: owner.customerId,
    snapshot, reservationExpiresAt: afterSeconds(seconds),
  }).returning()
  for (const row of allocation) {
    await tx.update(stockBalances).set({ reserved: sql`${stockBalances.reserved} + ${row.quantity}` }).where(balanceKey(row))
  }
  await tx.insert(orderStock).values(allocation.map(row => ({ orderId: order.id, ...row })))
  await tx.insert(orderEvents).values({ orderId: order.id, status: order.status, by: owner.customerId ? 'customer' : 'guest' })
  await tx.delete(cartLines).where(eq(cartLines.cartId, quote.cartId))
  // Open quotes belong to the bag that was just consumed. A newly filled bag
  // must get its own quote, even when it contains identical pieces.
  const now = new Date()
  await tx.update(quotes).set({ expiresAt: now }).where(and(
    eq(quotes.cartId, quote.cartId), gt(quotes.expiresAt, now),
    notExists(tx.select().from(orders).where(eq(orders.quoteId, quotes.id))),
  ))
  return order
}

export async function transition(tx: Transaction, order: Order, requested: Status, staffId?: string, reason?: string) {
  // Inventory operations also lock these rows. Decide whether a reservation
  // expired once all the rows required to move or release it are available.
  const allocation = requested === 'processing' ? [] : await tx.select({
    skuId: orderStock.skuId, locationId: orderStock.locationId, dispatched: orderStock.dispatched,
    quantity: sql<number>`${orderStock.quantity} - ${orderStock.dispatched} - ${orderStock.cancelled}`,
  }).from(orderStock).innerJoin(stockBalances, and(eq(stockBalances.skuId, orderStock.skuId),
    eq(stockBalances.locationId, orderStock.locationId))).where(eq(orderStock.orderId, order.id))
    .orderBy(asc(orderStock.skuId), asc(orderStock.locationId)).for('update', { of: stockBalances })
  const status = order.status === 'pending_confirmation' && order.reservationExpiresAt.getTime() <= Date.now()
    ? 'expired' : requested
  if (status === 'cancelled' && allocation.some(row => row.dispatched > 0)) {
    throw new HttpError(409, 'ORDER_ALREADY_DISPATCHED', 'Cancel only undispatched items through aftercare')
  }
  const inventoryState = status === 'confirmed' ? 'allocated' : status === 'cancelled' || status === 'expired' ? 'released' : order.inventoryState
  if (inventoryState !== order.inventoryState) {
    for (const row of allocation) {
      if (!row.quantity) continue
      if (order.inventoryState === 'reserved') {
        await tx.update(stockBalances).set({
          reserved: sql`${stockBalances.reserved} - ${row.quantity}`,
          allocated: sql`${stockBalances.allocated} + ${inventoryState === 'allocated' ? row.quantity : 0}`,
        }).where(balanceKey(row))
      } else {
        await tx.update(stockBalances).set({ allocated: sql`${stockBalances.allocated} - ${row.quantity}` }).where(balanceKey(row))
      }
    }
  }
  const [changed] = await tx.update(orders).set({ status, inventoryState }).where(eq(orders.id, order.id)).returning()
  if (status === 'cancelled' || status === 'expired') await closeOrderFulfillment(tx, order.id, staffId)
  if (status === 'expired') await tx.insert(orderEvents).values({ orderId: order.id, status, by: 'system', reason: 'Reservation expired' })
  else await tx.insert(orderEvents).values({ orderId: order.id, status, staffId, by: staffId ? 'staff' : 'system', reason })
  return changed
}

export async function expireOrders(db: Database) {
  await db.transaction(async tx => {
    await lockOrderWrites(tx)
    const expired = await tx.select().from(orders).where(and(eq(orders.status, 'pending_confirmation'),
      lte(orders.reservationExpiresAt, new Date()))).orderBy(orders.reservationExpiresAt).limit(20)
    for (const order of expired) await transition(tx, order, 'expired')
    const stale = await tx.select({ id: quotes.id }).from(quotes).where(and(
      lt(quotes.expiresAt, afterSeconds(-86400)), notExists(tx.select().from(orders).where(eq(orders.quoteId, quotes.id))),
    )).limit(100)
    if (stale.length) await tx.delete(quotes).where(inArray(quotes.id, stale.map(row => row.id)))
  })
}

export function summary(order: Order, amounts?: Parameters<typeof paymentSummary>[1]) {
  return {
    reference: order.reference, status: order.status, inventoryState: order.inventoryState,
    ...paymentSummary(order, amounts), createdAt: order.createdAt.toISOString(),
    reservationExpiresAt: order.reservationExpiresAt.toISOString(), totals: order.snapshot.totals,
  }
}

export async function detail(db: Transaction, order: Order, staff = false) {
  const events = await db.select().from(orderEvents).where(eq(orderEvents.orderId, order.id)).orderBy(asc(orderEvents.id))
  const remaining = sql<number>`${orderStock.quantity} - ${orderStock.dispatched} - ${orderStock.cancelled}`
  const committed = order.inventoryState === 'reserved' || order.inventoryState === 'allocated'
  const allocations = staff && committed ? await db.select({
    skuId: orderStock.skuId, location: stockLocations.name,
    quantity: remaining,
  }).from(orderStock).innerJoin(stockLocations, eq(stockLocations.id, orderStock.locationId))
    .where(and(eq(orderStock.orderId, order.id), gt(remaining, 0))).orderBy(orderStock.skuId, stockLocations.code) : staff ? [] : undefined
  const amounts = await financeForOrders(db, [order.id])
  return { ...summary(order, amounts.get(order.id)), snapshot: order.snapshot, allocations, events: events.map(event => ({
    status: event.status, by: event.by, at: event.at.toISOString(), reason: staff ? event.reason : null,
    ...(staff ? { staffId: event.staffId } : {}),
  })) }
}

export async function readOrderDetail(db: Database, condition: SQL | undefined, staff = false) {
  return db.transaction(async tx => {
    const [order] = await tx.select().from(orders).where(condition)
    return order ? detail(tx, order, staff) : null
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

export const newest = [desc(orders.createdAt), desc(orders.reference)] as const
