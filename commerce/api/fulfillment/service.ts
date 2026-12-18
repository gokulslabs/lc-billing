import { proportional } from '../operations/promotions.js'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { customers } from '../customer/schema.js'
import { skus, products, categories, collections } from '../catalog/schema.js'
import { productVisible } from '../catalog/routes.js'
import type { Database } from '../db/index.js'
import type { Transaction } from '../customer/routes.js'
import { HttpError } from '../http.js'
import { stockBalances, stockLocations, stockMovements } from '../inventory/schema.js'
import { orders, orderStock } from '../orders/schema.js'
import { lockOrderWrites, transition } from '../orders/service.js'
import type { DeliveryPolicy, FulfillmentView, RequestCommand, Selection, StaffCommand } from './contracts.js'
import { aftercareCases, caseStock, fulfillmentEvents, shipments, shipmentStock, type Piece } from './schema.js'

type Order = typeof orders.$inferSelect
type Case = typeof aftercareCases.$inferSelect
type Executor = Pick<Database, 'select'>
type Actor = { actor: 'staff'; staffId: string } | { actor: 'customer'; customerId: string } | { actor: 'guest' }
type Part = { skuId: string; locationId: string; quantity: number; unitPaise: number; piece: Piece }
type Windows = Pick<DeliveryPolicy, 'returnDays' | 'exchangeDays'>
type Context = { tx: Transaction; order: Order; policy: Windows; who: Actor; exchangeCreditEnabled: boolean }
type Result = { shipmentId?: string; caseId?: string }
const conflict = (message: string) => new HttpError(409, 'FULFILLMENT_CONFLICT', message)
const missing = () => new HttpError(404, 'ORDER_NOT_FOUND', 'Order was not found')
const bookingAllowed = (order: Order) => order.status === 'confirmed' || order.status === 'processing'
const cancellationOpen = (order: Order) => bookingAllowed(order) ||
  (order.status === 'pending_confirmation' && order.reservationExpiresAt.getTime() > Date.now())
const cancellationAllowed = (order: Order) => {
  const hours = order.snapshot.aftercare?.cancellationHours
  return cancellationOpen(order) && (hours == null || Date.now() - order.createdAt.getTime() <= hours * 3600000)
}
const orderWindows = (order: Order, legacy?: DeliveryPolicy) =>
  order.snapshot.aftercare === undefined ? legacy : order.snapshot.aftercare
const amount = (items: { quantity: number; unitPaise: number }[]) => items.reduce((sum, item) => sum + item.quantity * item.unitPaise, 0)
const time = (value: Date | null) => value?.toISOString() ?? null
const describe = ({ code, name, color, size }: Piece): Piece => ({ code, name, color, size })
const key = (part: { skuId: string; locationId: string }) => and(eq(stockBalances.skuId, part.skuId), eq(stockBalances.locationId, part.locationId))
const orderKey = (orderId: string, part: { skuId: string; locationId: string }) => and(eq(orderStock.orderId, orderId),
  eq(orderStock.skuId, part.skuId), eq(orderStock.locationId, part.locationId))

export async function ownerOrder(db: Executor, reference: string, who: Actor) {
  const [order] = await db.select().from(orders).where(eq(orders.reference, reference))
  if (!order || (who.actor === 'guest' && order.customerId !== null) || (who.actor === 'customer' && order.customerId !== who.customerId)) throw missing()
  return order
}

function distinct(items: { skuId: string }[]) {
  if (new Set(items.map(item => item.skuId)).size !== items.length) throw new HttpError(400, 'DUPLICATE_SKU', 'Use one quantity per SKU')
}

function aggregate(parts: { skuId: string; quantity: number; unitPaise: number; piece: Piece }[]) {
  const result = new Map<string, { skuId: string; quantity: number; unitPaise: number; piece: Piece }>()
  for (const { skuId, quantity, unitPaise, piece } of parts) {
    const item = result.get(skuId)
    if (item) item.quantity += quantity
    else result.set(skuId, { skuId, quantity, unitPaise, piece })
  }
  return result
}

async function originalRows(db: Executor, order: Order) {
  return db.select().from(orderStock).where(eq(orderStock.orderId, order.id)).orderBy(asc(orderStock.skuId), asc(orderStock.locationId))
}

async function originalDrafts(db: Executor, order: Order) {
  return db.select({ shipmentId: shipments.id, skuId: shipmentStock.skuId, locationId: shipmentStock.locationId, quantity: shipmentStock.quantity })
    .from(shipmentStock).innerJoin(shipments, eq(shipments.id, shipmentStock.shipmentId))
    .where(and(eq(shipments.orderId, order.id), eq(shipments.status, 'draft'), sql`${shipments.exchangeId} is null`))
    .orderBy(asc(shipments.createdAt), asc(shipments.id))
}

async function claimed(db: Executor, shipmentId: string) {
  const rows = await db.select({ skuId: caseStock.skuId, quantity: caseStock.quantity }).from(caseStock)
    .innerJoin(aftercareCases, eq(aftercareCases.id, caseStock.caseId))
    .where(and(eq(aftercareCases.shipmentId, shipmentId), sql`${aftercareCases.status} <> 'rejected'`))
  const result = new Map<string, number>()
  for (const row of rows) result.set(row.skuId, (result.get(row.skuId) ?? 0) + row.quantity)
  return result
}

function draftQuantity(drafts: { skuId: string; locationId: string; quantity: number }[], part: { skuId: string; locationId: string }) {
  return drafts.reduce((sum, draft) => sum + (draft.skuId === part.skuId && draft.locationId === part.locationId ? draft.quantity : 0), 0)
}

async function portions(db: Executor, shipmentId: string) {
  return db.select().from(shipmentStock).where(eq(shipmentStock.shipmentId, shipmentId))
    .orderBy(asc(shipmentStock.skuId), asc(shipmentStock.locationId))
}

async function findShipment({ tx, order }: Context, id: string) {
  const [shipment] = await tx.select().from(shipments).where(and(eq(shipments.id, id), eq(shipments.orderId, order.id)))
  if (!shipment) throw new HttpError(404, 'SHIPMENT_NOT_FOUND', 'Shipment was not found')
  return shipment
}

async function findCase({ tx, order }: Context, id: string) {
  const [ticket] = await tx.select().from(aftercareCases).where(and(eq(aftercareCases.id, id), eq(aftercareCases.orderId, order.id)))
  if (!ticket) throw new HttpError(404, 'CASE_NOT_FOUND', 'Aftercare request was not found')
  return ticket
}

async function inventory(tx: Transaction, part: Pick<Part, 'skuId' | 'locationId'>, delta: number, allocated: number, staffId: string, reason: string) {
  const [before] = await tx.select().from(stockBalances).where(key(part)).for('update')
  if (!before || before.allocated + allocated < 0 || before.onHand + delta < before.reserved + before.allocated + allocated ||
      before.onHand + delta > 2147483647) throw conflict('Stock changed. Review the picking list and warehouse balances')
  await tx.update(stockBalances).set({ onHand: before.onHand + delta, allocated: before.allocated + allocated }).where(key(part))
  if (delta) await tx.insert(stockMovements).values({ skuId: part.skuId, locationId: part.locationId, actorId: staffId,
    operationId: randomUUID(), kind: delta < 0 ? 'dispatch' : 'return', delta, before: before.onHand, after: before.onHand + delta, reason })
}

async function originalPlan(ctx: Context, items: Selection) {
  const rows = await originalRows(ctx.tx, ctx.order)
  const drafts = await originalDrafts(ctx.tx, ctx.order)
  const pieces = new Map(ctx.order.snapshot.lines.map(line => [line.skuId, line]))
  const parts: Part[] = []
  for (const item of items) {
    let left = item.quantity
    const piece = pieces.get(item.skuId)
    if (!piece) throw conflict('Choose a SKU from this order')
    for (const row of rows.filter(row => row.skuId === item.skuId)) {
      const quantity = Math.min(left, row.quantity - row.dispatched - row.cancelled - draftQuantity(drafts, row))
      if (quantity > 0) { parts.push({ skuId: row.skuId, locationId: row.locationId, quantity, unitPaise: piece.unitPaise, piece: describe(piece) }); left -= quantity }
    }
    if (left) throw conflict('Requested shipment quantities exceed the unpicked allocation')
  }
  return parts
}

async function replacementPlan(ctx: Context, items: Selection, ticket: Case) {
  if (ticket.kind !== 'exchange' || ticket.status !== 'inspected' || ticket.exchangeCredited) throw conflict('Inspect the exchange before choosing replacements')
  const [existing] = await ctx.tx.select({ id: shipments.id }).from(shipments)
    .where(and(eq(shipments.exchangeId, ticket.id), sql`${shipments.status} <> 'cancelled'`))
  if (existing) throw conflict('A replacement shipment already exists for this exchange')
  const rows = await ctx.tx.select({ skuId: stockBalances.skuId, locationId: stockBalances.locationId,
    free: sql<number>`${stockBalances.onHand} - ${stockBalances.reserved} - ${stockBalances.allocated}`,
    unitPaise: sql<number>`coalesce(${skus.salePaise},${skus.pricePaise})`, code: skus.code, name: products.name, color: skus.color, size: skus.size,
  }).from(stockBalances).innerJoin(stockLocations, eq(stockLocations.id, stockBalances.locationId))
    .innerJoin(skus, eq(skus.id, stockBalances.skuId)).innerJoin(products, eq(products.id, skus.productId))
    .innerJoin(collections, eq(collections.id, products.collectionId)).leftJoin(categories, eq(categories.id, products.categoryId))
    .where(and(eq(stockLocations.online, true), eq(skus.active, true), productVisible, inArray(skus.id, items.map(item => item.skuId))))
    .orderBy(asc(stockBalances.skuId), asc(stockBalances.locationId))
  const returned = await ctx.tx.select().from(caseStock).where(eq(caseStock.caseId, ticket.id))
  const parts: Part[] = []
  for (const item of items) {
    let left = item.quantity
    for (const { skuId, locationId, free, unitPaise, ...piece } of rows.filter(row => row.skuId === item.skuId)) {
      const quantity = Math.min(left, free)
      if (quantity > 0) { parts.push({ skuId, locationId, quantity, unitPaise, piece }); left -= quantity }
    }
    if (left) throw conflict('Replacement stock is unavailable for the requested quantities')
  }
  if (items.reduce((n, row) => n + row.quantity, 0) !== returned.reduce((n, row) => n + row.quantity, 0) ||
      amount(parts) !== ticket.replacementValuePaise) throw conflict('Replacement pieces must match the returned quantity and merchandise value')
  return parts
}

async function createShipment(ctx: Context, input: Extract<StaffCommand, { action: 'create_shipment' }>, staffId: string) {
  if (!bookingAllowed(ctx.order)) throw conflict('Confirm the order before making a shipment')
  distinct(input.items)
  const parts = input.exchangeId ? await replacementPlan(ctx, input.items, await findCase(ctx, input.exchangeId))
    : await originalPlan(ctx, input.items)
  const [shipment] = await ctx.tx.insert(shipments).values({ orderId: ctx.order.id, exchangeId: input.exchangeId,
    courier: input.courier, trackingNumber: input.trackingNumber.toUpperCase() }).returning()
  if (input.exchangeId) for (const part of parts) await inventory(ctx.tx, part, 0, part.quantity, staffId, 'Exchange replacement allocation')
  await ctx.tx.insert(shipmentStock).values(parts.map(part => ({ ...part, shipmentId: shipment.id })))
  return { shipmentId: shipment.id, caseId: input.exchangeId }
}

async function resolveOriginal(ctx: Context, staffId: string, reason?: string) {
  const rows = await originalRows(ctx.tx, ctx.order)
  if (rows.some(row => row.quantity > row.dispatched + row.cancelled)) return
  if (rows.some(row => row.dispatched > 0)) {
    await ctx.tx.update(orders).set({ inventoryState: 'fulfilled' }).where(eq(orders.id, ctx.order.id))
  } else {
    const result = await transition(ctx.tx, ctx.order, 'cancelled', staffId, reason)
    if (result.status === 'expired') throw conflict('The reservation expired before cancellation was approved')
  }
}

async function addCase(ctx: Context, input: { kind: Case['kind']; shipmentId?: string; reason: string; items: Selection }) {
  distinct(input.items)
  const { order, tx } = ctx
  let candidates: Map<string, { skuId: string; quantity: number; unitPaise: number; piece: Piece }>
  if (input.kind === 'cancellation') {
    if (input.shipmentId || !cancellationAllowed(order)) throw conflict('This order cannot be cancelled')
    const rows = await originalRows(tx, order)
    const pieces = new Map(order.snapshot.lines.map(line => [line.skuId, line]))
    candidates = aggregate(rows.map(row => ({ ...row, quantity: row.quantity - row.dispatched - row.cancelled,
      piece: describe(pieces.get(row.skuId)!), unitPaise: pieces.get(row.skuId)!.unitPaise })))
    const held = await tx.select({ skuId: caseStock.skuId, quantity: caseStock.quantity }).from(caseStock)
      .innerJoin(aftercareCases, eq(aftercareCases.id, caseStock.caseId)).where(and(eq(aftercareCases.orderId, order.id),
        eq(aftercareCases.kind, 'cancellation'), eq(aftercareCases.status, 'requested')))
    for (const row of held) { const item = candidates.get(row.skuId); if (item) item.quantity -= row.quantity }
  } else {
    if (!input.shipmentId) throw conflict('Choose a shipment for the request')
    const shipment = await findShipment(ctx, input.shipmentId)
    if (input.kind !== 'rto') {
      const window = ctx.policy
      const days = input.kind === 'return' ? window.returnDays : window.exchangeDays
      if (shipment.status !== 'delivered' || !shipment.deliveredAt || !days ||
        Date.now() - shipment.deliveredAt.getTime() > days * 86400000) throw conflict('This shipment is outside the aftercare window')
    }
    const occupied = await claimed(tx, shipment.id)
    candidates = aggregate(await portions(tx, shipment.id))
    for (const [skuId, count] of occupied) { const item = candidates.get(skuId); if (item) item.quantity -= count }
  }
  const chosen = input.items.map(item => {
    const available = candidates.get(item.skuId)
    if (!available || item.quantity > available.quantity) throw conflict('The requested quantity is no longer eligible')
    return { ...available, quantity: item.quantity }
  })
  const [ticket] = await tx.insert(aftercareCases).values({ orderId: order.id, shipmentId: input.shipmentId,
    kind: input.kind, status: input.kind === 'rto' ? 'approved' : 'requested', reason: input.reason }).returning()
  await tx.insert(caseStock).values(chosen.map(item => ({ ...item, caseId: ticket.id })))
  return { caseId: ticket.id, shipmentId: input.shipmentId }
}

async function shipmentAction(ctx: Context, input: Extract<StaffCommand, { shipmentId: string }>, staffId: string): Promise<Result> {
  const { tx, order } = ctx
  const shipment = await findShipment(ctx, input.shipmentId)
  const result = { shipmentId: shipment.id, caseId: shipment.exchangeId ?? undefined }
  if (input.action === 'edit_shipment') {
    if (shipment.status !== 'draft') throw conflict('Courier details can only be edited before dispatch')
    await tx.update(shipments).set({ courier: input.courier, trackingNumber: input.trackingNumber.toUpperCase() }).where(eq(shipments.id, shipment.id))
    return result
  }
  const action = input.action
  const transitions = { dispatch: ['draft'], deliver: ['dispatched'], fail: ['dispatched'], retry_delivery: ['failed'],
    start_rto: ['failed', 'dispatched'], receive_rto: ['returning'], cancel_shipment: ['draft'] } as const
  if (!(transitions[action] as readonly string[]).includes(shipment.status)) throw conflict('This shipment action is unavailable in its current state')
  const next = { dispatch: 'dispatched', deliver: 'delivered', fail: 'failed', retry_delivery: 'dispatched',
    start_rto: 'returning', receive_rto: 'returned', cancel_shipment: 'cancelled' } as const
  if (['fail', 'start_rto', 'cancel_shipment'].includes(action) && !input.reason) throw new HttpError(400, 'REASON_REQUIRED', 'Enter a reason for the shipment action')
  if (action === 'dispatch') {
    if (!bookingAllowed(order)) throw conflict('This order cannot be dispatched')
    for (const part of await portions(tx, shipment.id)) {
      if (!shipment.exchangeId) {
        const [updated] = await tx.update(orderStock).set({ dispatched: sql`${orderStock.dispatched} + ${part.quantity}` })
          .where(and(orderKey(order.id, part), sql`${orderStock.dispatched} + ${orderStock.cancelled} + ${part.quantity} <= ${orderStock.quantity}`)).returning()
        if (!updated) throw conflict('Shipment exceeds the remaining allocation')
      }
      await inventory(tx, part, -part.quantity, -part.quantity, staffId, `Shipment dispatch for ${order.reference}`)
    }
    if (order.status === 'confirmed') await transition(tx, order, 'processing', staffId, 'Shipment dispatched')
    if (!shipment.exchangeId) await resolveOriginal(ctx, staffId)
  }
  if (action === 'cancel_shipment' && shipment.exchangeId) {
    for (const part of await portions(tx, shipment.id)) await inventory(tx, part, 0, -part.quantity, staffId, 'Exchange shipment cancelled')
  }
  if (action === 'start_rto') {
    const items = [...aggregate(await portions(tx, shipment.id)).values()].map(({ skuId, quantity }) => ({ skuId, quantity }))
    result.caseId = (await addCase(ctx, { kind: 'rto', shipmentId: shipment.id, reason: input.reason!, items })).caseId
  }
  if (action === 'receive_rto') {
    const [ticket] = await tx.update(aftercareCases).set({ status: 'received' }).where(and(eq(aftercareCases.shipmentId, shipment.id),
      eq(aftercareCases.kind, 'rto'), eq(aftercareCases.status, 'approved'))).returning()
    if (!ticket) throw conflict('The return-to-origin case is unavailable')
    result.caseId = ticket.id
  }
  await tx.update(shipments).set({ status: next[action], ...(action === 'dispatch' ? { dispatchedAt: new Date() } : {}),
    ...(action === 'deliver' ? { deliveredAt: new Date() } : {}) }).where(eq(shipments.id, shipment.id))
  return result
}

function unfulfillableDrafts(rows: Awaited<ReturnType<typeof originalRows>>, parts: Awaited<ReturnType<typeof originalDrafts>>) {
  const stockKey = ({ skuId, locationId }: { skuId: string; locationId: string }) => `${skuId}:${locationId}`
  const capacity = new Map(rows.map(row => [stockKey(row), row.quantity - row.dispatched - row.cancelled]))
  const invalid: string[] = []
  for (const id of new Set(parts.map(part => part.shipmentId))) {
    const parcel = parts.filter(part => part.shipmentId === id)
    if (parcel.some(part => part.quantity > (capacity.get(stockKey(part)) ?? 0))) invalid.push(id)
    else for (const part of parcel) capacity.set(stockKey(part), capacity.get(stockKey(part))! - part.quantity)
  }
  return invalid
}

async function settlementAmount(ctx: Context, ticket: Case, items: typeof caseStock.$inferSelect[]) {
  if (!ctx.order.snapshot.promotion) return amount(items)
  if (ticket.shipmentId && (await findShipment(ctx, ticket.shipmentId)).exchangeId) return amount(items)
  const {rows:history}=await ctx.tx.execute<{sku:string;quantity:string}>(sql`select s.sku_id as sku, sum(s.quantity) as quantity
    from aftercare_stock s join aftercare_cases c on c.id=s.case_id left join order_shipments sh on sh.id=c.shipment_id
    where c.order_id=${ctx.order.id} and (c.status='inspected' or (c.kind='cancellation' and c.status='approved'))
      and sh.exchange_id is null group by s.sku_id`)
  return items.reduce((sum,item)=>{
    const line=ctx.order.snapshot.lines.find(row=>row.skuId===item.skuId)
    if (!line?.discountPaise) return sum+item.quantity*item.unitPaise
    const previous=Number(history.find(row=>row.sku===item.skuId)?.quantity ?? 0)
    return sum+item.quantity*item.unitPaise-proportional(line.discountPaise,previous+item.quantity,line.quantity)+proportional(line.discountPaise,previous,line.quantity)
  },0)
}

async function approveCancellation(ctx: Context, ticket: Case, items: typeof caseStock.$inferSelect[], staffId: string, reason: string) {
  const { tx, order } = ctx
  if (!cancellationOpen(order)) throw conflict('The order is already closed')
  const rows = await originalRows(tx, order)
  const drafts = await originalDrafts(tx, order)
  const changed = new Set<typeof rows[number]>()
  const reserved = order.status === 'pending_confirmation'
  for (const item of items) {
    let left = item.quantity
    const matching = rows.filter(row => row.skuId === item.skuId)
    // Release unpicked quantities at every location before invalidating any parcel.
    const plans = matching.map(part => {
      const picked = draftQuantity(drafts, part)
      return { part, picked, unpicked: part.quantity - part.dispatched - part.cancelled - picked }
    })
    for (const bucket of ['unpicked', 'picked'] as const) for (const plan of plans) {
      const quantity = Math.min(left, plan[bucket])
      if (quantity <= 0) continue
      const { part } = plan
      await tx.update(stockBalances).set(reserved ? { reserved: sql`${stockBalances.reserved} - ${quantity}` }
        : { allocated: sql`${stockBalances.allocated} - ${quantity}` }).where(key(part))
      part.cancelled += quantity
      changed.add(part)
      left -= quantity
    }
    if (left) throw conflict('Some requested items were dispatched. Adjust the cancellation quantities')
  }
  // The stock UPDATE can wait behind a count or receipt. Roll back if that wait crossed the deadline.
  if (!cancellationOpen(order)) throw conflict('The reservation expired before cancellation was approved')
  const invalid = unfulfillableDrafts(rows, drafts)
  if (invalid.length) {
    await tx.update(shipments).set({ status: 'cancelled' }).where(inArray(shipments.id, invalid))
    await tx.insert(fulfillmentEvents).values(invalid.map(shipmentId => ({ orderId: order.id, action: 'cancel_shipment',
      actor: 'staff' as const, staffId, operationId: randomUUID(), shipmentId, caseId: ticket.id, request: {}, note: 'Picking changed after cancellation' })))
  }
  // Unbind invalid draft parcels before releasing their physical barcodes.
  for (const part of changed) await tx.update(orderStock).set({ cancelled: part.cancelled }).where(orderKey(order.id, part))
  await tx.update(aftercareCases).set({ status: 'approved', creditPaise: await settlementAmount(ctx,ticket,items) }).where(eq(aftercareCases.id, ticket.id))
  await resolveOriginal(ctx, staffId, reason)
}

async function caseAction(ctx: Context, input: Extract<StaffCommand, { caseId: string }>, staffId: string): Promise<Result> {
  const ticket = await findCase(ctx, input.caseId)
  const { tx, order } = ctx
  const action = input.action
  const items = await tx.select().from(caseStock).where(eq(caseStock.caseId, ticket.id)).orderBy(asc(caseStock.skuId))
  const result = { caseId: ticket.id, shipmentId: ticket.shipmentId ?? undefined }
  if (action === 'approve_case' || action === 'reject_case') {
    if (ticket.status !== 'requested') throw conflict('This request has already been reviewed')
    if (action === 'approve_case' && ticket.kind === 'cancellation') await approveCancellation(ctx, ticket, items, staffId, input.reason)
    else await tx.update(aftercareCases).set({ status: action === 'approve_case' ? 'approved' : 'rejected' }).where(eq(aftercareCases.id, ticket.id))
  } else if (action === 'resolve_exchange_credit') {
    if (!ctx.exchangeCreditEnabled || ticket.kind !== 'exchange' || ticket.status !== 'inspected' || ticket.exchangeCredited) {
      throw conflict('This exchange cannot be settled as a merchandise credit')
    }
    const [replacement] = await tx.select({ id: shipments.id }).from(shipments).where(and(
      eq(shipments.exchangeId, ticket.id), sql`${shipments.status} <> 'cancelled'`))
    if (replacement) throw conflict('An active or dispatched replacement already exists')
    await tx.update(aftercareCases).set({ exchangeCredited: true, creditPaise: ticket.replacementValuePaise }).where(eq(aftercareCases.id, ticket.id))
  } else if (action === 'receive_case') {
    if (ticket.status !== 'approved' || ticket.kind === 'cancellation' || ticket.kind === 'rto') throw conflict('Receive an approved return or exchange')
    await tx.update(aftercareCases).set({ status: 'received' }).where(eq(aftercareCases.id, ticket.id))
  } else if (action === 'inspect_case') {
    if (ticket.status !== 'received' || !ticket.shipmentId) throw conflict('Receive the returned items before inspection')
    distinct(input.items)
    if (items.length !== input.items.length) throw conflict('Provide a disposition for every returned SKU')
    const shipmentParts = await portions(tx, ticket.shipmentId)
    for (const item of items) {
      const count = input.items.find(row => row.skuId === item.skuId)
      if (!count || count.sellable + count.damaged + count.nonSellable !== item.quantity) throw conflict('Inspection quantities must match received quantities')
      if (count.sellable) {
        const sources = shipmentParts.filter(part => part.skuId === item.skuId)
        const locationId = count.locationId ?? (sources.length === 1 ? sources[0].locationId : undefined)
        if (!locationId) throw conflict('Choose the actual receiving stock location for this piece')
        if (count.locationId) {
          const [location] = await tx.select({ id: stockLocations.id }).from(stockLocations)
            .where(eq(stockLocations.id, locationId)).for('key share')
          if (!location) throw conflict('The receiving stock location was not found')
          await tx.insert(stockBalances).values({ skuId: item.skuId, locationId }).onConflictDoNothing()
        }
        await inventory(tx, { skuId: item.skuId, locationId }, count.sellable, 0, staffId, `Approved returned stock for ${order.reference}`)
      }
      const { sellable, damaged, nonSellable } = count
      await tx.update(caseStock).set({ sellable, damaged, nonSellable }).where(and(eq(caseStock.caseId, ticket.id), eq(caseStock.skuId, item.skuId)))
    }
    await tx.update(aftercareCases).set({ status: 'inspected', ...(ticket.kind === 'exchange'
      ? { replacementValuePaise: await settlementAmount(ctx,ticket,items) } : { creditPaise: await settlementAmount(ctx,ticket,items) }) }).where(eq(aftercareCases.id, ticket.id))
  }
  return result
}

export async function fulfillmentCommand(db: Database, reference: string, who: Actor, policy: DeliveryPolicy | undefined,
  input: StaffCommand | RequestCommand, exchangeCreditEnabled = false) {
  const action = 'action' in input ? input.action : 'request_case'
  try {
    return await db.transaction(async tx => {
      await lockOrderWrites(tx)
      if (who.actor === 'customer') {
        const [owner] = await tx.select({ id: customers.id }).from(customers)
          .where(and(eq(customers.id, who.customerId), isNull(customers.closedAt)))
        if (!owner) throw missing()
      }
      const target = await ownerOrder(tx, reference, who)
      const [order] = await tx.select().from(orders).where(eq(orders.id, target.id)).for('update')
      const [previous] = await tx.select().from(fulfillmentEvents).where(and(eq(fulfillmentEvents.orderId, order.id),
        eq(fulfillmentEvents.operationId, input.operationId)))
      if (previous) {
        if (previous.actor !== who.actor || previous.staffId !== ('staffId' in who ? who.staffId : null) ||
          previous.customerId !== ('customerId' in who ? who.customerId : null) || previous.action !== action ||
          !isDeepStrictEqual(previous.request, input)) throw conflict('This operation was already used with different details')
        return { shipmentId: previous.shipmentId, caseId: previous.caseId, replay: true }
      }
      const windows = orderWindows(order, policy)
      if (!windows) throw new HttpError(503, 'FULFILLMENT_CLOSED', 'Fulfillment and aftercare are unavailable for this order')
      const ctx = { tx, order, policy: windows, who, exchangeCreditEnabled }
      let result: Result
      if (!('action' in input)) result = await addCase(ctx, input)
      else {
        if (who.actor !== 'staff') throw new HttpError(403, 'FORBIDDEN', 'Staff access is required')
        if (input.action === 'create_shipment') result = await createShipment(ctx, input, who.staffId)
        else if ('shipmentId' in input) result = await shipmentAction(ctx, input, who.staffId)
        else result = await caseAction(ctx, input, who.staffId)
      }
      await tx.insert(fulfillmentEvents).values({ ...who, ...result, orderId: order.id, operationId: input.operationId,
        request: input, action, note: 'reason' in input ? input.reason : null })
      return { shipmentId: result.shipmentId ?? null, caseId: result.caseId ?? null, replay: false }
    })
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string } }).cause
    if (cause?.constraint === 'shipment_tracking_unique') throw conflict('This tracking number is already in use for the courier')
    if (cause?.constraint === 'fulfillment_credit_limit') throw conflict('Aftercare credits would exceed the order value')
    throw error
  }
}

export async function readFulfillment(db: Database, reference: string, who: Actor, policy: DeliveryPolicy | undefined, exchangeCreditEnabled = false): Promise<FulfillmentView> {
  return db.transaction(async tx => {
    const order = await ownerOrder(tx, reference, who)
    const rows = await originalRows(tx, order)
    const drafts = await originalDrafts(tx, order)
    const allShipments = await tx.select().from(shipments).where(eq(shipments.orderId, order.id)).orderBy(asc(shipments.createdAt))
    const tickets = await tx.select().from(aftercareCases).where(eq(aftercareCases.orderId, order.id)).orderBy(asc(aftercareCases.createdAt))
    const events = await tx.select().from(fulfillmentEvents).where(eq(fulfillmentEvents.orderId, order.id)).orderBy(asc(fulfillmentEvents.id))
    const booked = tickets.filter(ticket => ticket.kind === 'cancellation' && ticket.status === 'requested')
    const caseLines = tickets.length ? await tx.select().from(caseStock).where(inArray(caseStock.caseId, tickets.map(ticket => ticket.id))) : []
    const allParts = allShipments.length ? await tx.select({ part: shipmentStock, location: stockLocations.name }).from(shipmentStock)
      .innerJoin(stockLocations, eq(shipmentStock.locationId, stockLocations.id))
      .where(inArray(shipmentStock.shipmentId, allShipments.map(shipment => shipment.id)))
      .orderBy(asc(shipmentStock.skuId), asc(stockLocations.code)) : []
    const windows = orderWindows(order, policy)
    const receivingLocations = who.actor === 'staff' && tickets.some(ticket => ticket.status === 'received')
      ? await tx.select({ id: stockLocations.id, name: stockLocations.name }).from(stockLocations).orderBy(stockLocations.code)
      : undefined
    return { enabled: !!windows, ...(who.actor === 'staff' ? { exchangeCreditEnabled, receivingLocations } : {}), returnDays: windows?.returnDays ?? 0, exchangeDays: windows?.exchangeDays ?? 0,
      cancellationItems: order.snapshot.lines.map(line => {
        const matching = rows.filter(row => row.skuId === line.skuId)
        const dispatched = matching.reduce((sum, row) => sum + row.dispatched, 0)
        const cancelled = order.status === 'cancelled' ? line.quantity : matching.reduce((sum, row) => sum + row.cancelled, 0)
        const held = caseLines.filter(row => row.skuId === line.skuId && booked.some(ticket => ticket.id === row.caseId))
          .reduce((sum, row) => sum + row.quantity, 0)
        const remaining = ['cancelled','expired'].includes(order.status) ? 0 : line.quantity - dispatched - cancelled
        return { ...line, quantity: cancellationAllowed(order) ? Math.max(0, remaining - held) : 0, pickable: bookingAllowed(order)
          ? remaining - matching.reduce((sum, row) => sum + draftQuantity(drafts, row), 0) : 0, dispatched, cancelled }
      }),
      shipments: allShipments.filter(shipment => who.actor === 'staff' || !['draft', 'cancelled'].includes(shipment.status)).map(shipment => {
        const parts = allParts.filter(({ part }) => part.shipmentId === shipment.id)
        const occupied = caseLines.filter(line => tickets.some(ticket => ticket.id === line.caseId && ticket.shipmentId === shipment.id && ticket.status !== 'rejected'))
        const grouped = [...aggregate(parts.map(({ part }) => part)).values()]
        return { ...shipment, createdAt: time(shipment.createdAt)!, dispatchedAt: time(shipment.dispatchedAt), deliveredAt: time(shipment.deliveredAt),
          lines: who.actor === 'staff' ? parts.map(({ part, location }) => ({ ...describe(part.piece), ...part, returnable: 0, location }))
            : grouped.map(line => ({ ...describe(line.piece), ...line, returnable: shipment.status === 'delivered' ? line.quantity - occupied
              .filter(row => row.skuId === line.skuId).reduce((n, row) => n + row.quantity, 0) : 0 })) }
      }),
      cases: tickets.map(ticket => ({ ...ticket, createdAt: time(ticket.createdAt)!,
        lines: caseLines.filter(line => line.caseId === ticket.id).map(line => ({ ...describe(line.piece), ...line })) })),
      events: events.filter(event => who.actor === 'staff' || !['create_shipment', 'edit_shipment', 'cancel_shipment'].includes(event.action))
        .map(event => ({ id: event.id, action: event.action, shipmentId: event.shipmentId, caseId: event.caseId, actor: event.actor,
          at: time(event.at)!, ...(who.actor === 'staff' ? { staffId: event.staffId, note: event.note } : {}) })),
    }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}
