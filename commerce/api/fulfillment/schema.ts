import { sql } from 'drizzle-orm'
import { boolean, bigint, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { z } from 'zod'
import { staffUsers } from '../auth/schema.js'
import { customers } from '../customer/schema.js'
import { orders } from '../orders/schema.js'
import { stockBalances } from '../inventory/schema.js'
import { skus } from '../catalog/schema.js'
import type { caseKind, caseStatus, shipmentStatus } from './contracts.js'

const stamp = (name: string) => timestamp(name, { withTimezone: true })
const created = (name: string) => stamp(name).notNull().default(sql`clock_timestamp()`)
export type Piece = { code: string; name: string; color: string; size: string }

export const shipments = pgTable('order_shipments', {
  id: uuid().primaryKey().defaultRandom(),
  orderId: uuid('order_id').notNull().references(() => orders.id),
  exchangeId: uuid('exchange_id'),
  status: text().$type<z.infer<typeof shipmentStatus>>().notNull().default('draft'),
  courier: text().notNull(), trackingNumber: text('tracking_number').notNull(),
  createdAt: created('created_at'), dispatchedAt: stamp('dispatched_at'), deliveredAt: stamp('delivered_at'),
}, t => [
  unique().on(t.orderId, t.id), index().on(t.orderId, t.createdAt),
  uniqueIndex('shipment_open_exchange_unique').on(t.exchangeId).where(sql`${t.status} <> 'cancelled'`),
  uniqueIndex('shipment_tracking_unique').on(sql`lower(${t.courier})`, sql`lower(${t.trackingNumber})`).where(sql`${t.status} <> 'cancelled'`),
  check('shipment_status_valid', sql`${t.status} in ('draft','dispatched','delivered','failed','returning','returned','cancelled')`),
  check('shipment_dates_valid', sql`(${t.dispatchedAt} is null) = (${t.status} in ('draft','cancelled'))
    and (${t.deliveredAt} is null) = (${t.status} <> 'delivered')`),
])

export const shipmentStock = pgTable('shipment_stock', {
  shipmentId: uuid('shipment_id').notNull().references(() => shipments.id),
  skuId: uuid('sku_id').notNull(), locationId: uuid('location_id').notNull(),
  quantity: integer().notNull(), unitPaise: integer('unit_paise').notNull(), piece: jsonb().$type<Piece>().notNull(),
}, t => [
  primaryKey({ columns: [t.shipmentId, t.skuId, t.locationId] }),
  foreignKey({ columns: [t.skuId, t.locationId], foreignColumns: [stockBalances.skuId, stockBalances.locationId] }),
  check('shipment_stock_amounts', sql`${t.quantity} between 1 and 4950 and ${t.unitPaise} >= 0`),
])

export const aftercareCases = pgTable('aftercare_cases', {
  id: uuid().primaryKey().defaultRandom(), orderId: uuid('order_id').notNull().references(() => orders.id),
  shipmentId: uuid('shipment_id'), kind: text().$type<z.infer<typeof caseKind>>().notNull(),
  status: text().$type<z.infer<typeof caseStatus>>().notNull(), reason: text().notNull(), createdAt: created('created_at'),
  creditPaise: bigint('credit_paise', { mode: 'number' }).notNull().default(0),
  exchangeCredited: boolean('exchange_credited').notNull().default(false),
  replacementValuePaise: bigint('replacement_value_paise', { mode: 'number' }).notNull().default(0),
}, t => [
  unique().on(t.orderId, t.id), index().on(t.shipmentId),
  uniqueIndex('aftercare_rto_unique').on(t.shipmentId).where(sql`${t.kind} = 'rto'`),
  foreignKey({ columns: [t.orderId, t.shipmentId], foreignColumns: [shipments.orderId, shipments.id] }),
  check('aftercare_kind_valid', sql`(${t.kind} = 'cancellation' and ${t.shipmentId} is null and ${t.status} in ('requested','approved','rejected'))
    or (${t.kind} in ('return','exchange','rto') and ${t.shipmentId} is not null and ${t.status} in ('requested','approved','received','inspected','rejected'))`),
  check('aftercare_values_valid', sql`${t.creditPaise} between 0 and 9007199254740991 and ${t.replacementValuePaise} between 0 and 9007199254740991
    and (${t.creditPaise} = 0 or (${t.kind} = 'cancellation' and ${t.status} = 'approved') or (${t.kind} in ('return','rto') and ${t.status} = 'inspected') or ${t.exchangeCredited})
    and (not ${t.exchangeCredited} or (${t.kind} = 'exchange' and ${t.status} = 'inspected' and ${t.creditPaise} = ${t.replacementValuePaise}))
    and (${t.replacementValuePaise} = 0 or (${t.kind} = 'exchange' and ${t.status} = 'inspected'))`),
])

export const caseStock = pgTable('aftercare_stock', {
  caseId: uuid('case_id').notNull().references(() => aftercareCases.id), skuId: uuid('sku_id').notNull().references(() => skus.id),
  quantity: integer().notNull(), unitPaise: integer('unit_paise').notNull(), piece: jsonb().$type<Piece>().notNull(),
  sellable: integer().notNull().default(0), damaged: integer().notNull().default(0), nonSellable: integer('non_sellable').notNull().default(0),
}, t => [primaryKey({ columns: [t.caseId, t.skuId] }),
  check('aftercare_stock_amounts', sql`${t.quantity} between 1 and 4950 and ${t.unitPaise} >= 0
    and ${t.sellable} >= 0 and ${t.damaged} >= 0 and ${t.nonSellable} >= 0
    and ${t.sellable}::bigint + ${t.damaged} + ${t.nonSellable} in (0, ${t.quantity})`),
])

export const fulfillmentEvents = pgTable('fulfillment_events', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(), orderId: uuid('order_id').notNull().references(() => orders.id),
  operationId: uuid('operation_id').notNull(), action: text().notNull(),
  request: jsonb().notNull(), shipmentId: uuid('shipment_id'), caseId: uuid('case_id'),
  actor: text().$type<'staff' | 'customer' | 'guest'>().notNull(), staffId: uuid('staff_id').references(() => staffUsers.id),
  customerId: uuid('customer_id').references(() => customers.id), note: text(), at: created('at'),
}, t => [unique().on(t.orderId, t.operationId), index().on(t.orderId, t.id),
  foreignKey({ columns: [t.orderId, t.shipmentId], foreignColumns: [shipments.orderId, shipments.id] }),
  foreignKey({ columns: [t.orderId, t.caseId], foreignColumns: [aftercareCases.orderId, aftercareCases.id] }),
  check('fulfillment_actor_valid', sql`(${t.actor} = 'staff' and ${t.staffId} is not null and ${t.customerId} is null)
    or (${t.actor} = 'customer' and ${t.staffId} is null and ${t.customerId} is not null)
    or (${t.actor} = 'guest' and ${t.staffId} is null and ${t.customerId} is null)`),
])
