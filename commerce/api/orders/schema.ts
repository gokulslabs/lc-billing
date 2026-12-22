import { sql } from 'drizzle-orm'
import { check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { staffUsers } from '../auth/schema.js'
import { customers } from '../customer/schema.js'
import { carts } from '../customer/schema.js'
import { stockBalances } from '../inventory/schema.js'
import type { Destination, Snapshot } from './contracts.js'

export type Status = 'pending_confirmation' | 'confirmed' | 'processing' | 'cancelled' | 'expired'
const date = (name: string) => timestamp(name, { withTimezone: true })

export const quotes = pgTable('checkout_quotes', {
  id: uuid().primaryKey().defaultRandom(),
  cartId: uuid('cart_id').notNull(),
  snapshot: jsonb().$type<Snapshot>().notNull(),
  destination: jsonb().$type<Destination>().notNull(),
  expiresAt: date('expires_at').notNull(),
}, t => [index().on(t.expiresAt)])

export const cartReminders = pgTable('cart_reminders', {
  cartId: uuid('cart_id').primaryKey().references(() => carts.id, { onDelete: 'cascade' }),
  email: text().notNull(),
  createdAt: date('created_at').notNull().defaultNow(),
  dueAt: date('due_at').notNull(),
  attempts: integer().notNull().default(0),
  sentAt: date('sent_at'),
}, t => [index('cart_reminders_pending').on(t.dueAt)])

export const orders = pgTable('customer_orders', {
  id: uuid().primaryKey().defaultRandom(),
  reference: text().notNull().unique(),
  quoteId: uuid('quote_id').notNull().unique().references(() => quotes.id),
  customerId: uuid('customer_id').references(() => customers.id),
  snapshot: jsonb().$type<Snapshot>().notNull(),
  status: text().$type<Status>().notNull().default('pending_confirmation'),
  inventoryState: text('inventory_state').$type<'reserved' | 'allocated' | 'fulfilled' | 'released'>().notNull().default('reserved'),
  createdAt: date('created_at').notNull().default(sql`date_trunc('milliseconds', clock_timestamp())`),
  reservationExpiresAt: date('reservation_expires_at').notNull(),
}, t => [
  index().on(t.customerId, t.createdAt),
  index().on(t.status, t.reservationExpiresAt),
  check('order_reference_format', sql`${t.reference} ~ '^LC-[A-F0-9]{16}$'`),
  check('order_inventory_lifecycle', sql`(
    (${t.status} = 'pending_confirmation' and ${t.inventoryState} = 'reserved') or
    (${t.status} in ('confirmed','processing') and ${t.inventoryState} in ('allocated','fulfilled')) or
    (${t.status} in ('cancelled','expired') and ${t.inventoryState} = 'released')
  )`),
  check('order_snapshot_amounts', sql`
    coalesce(jsonb_typeof(${t.snapshot}->'totals'->'totalPaise') = 'number'
      and (${t.snapshot}->'totals'->>'totalPaise')::bigint =
        (${t.snapshot}->'totals'->>'merchandisePaise')::bigint + (${t.snapshot}->'totals'->>'deliveryPaise')::bigint
      and (${t.snapshot}->'totals'->>'merchandisePaise')::bigint >= 0
      and (${t.snapshot}->'totals'->>'deliveryPaise')::bigint >= 0
      and (${t.snapshot}->'totals'->>'includedTaxPaise')::bigint between 0 and (${t.snapshot}->'totals'->>'totalPaise')::bigint, false)
  `),
])

export const orderStock = pgTable('order_stock', {
  orderId: uuid('order_id').notNull().references(() => orders.id),
  skuId: uuid('sku_id').notNull(),
  locationId: uuid('location_id').notNull(),
  quantity: integer().notNull(),
  dispatched: integer().notNull().default(0),
  cancelled: integer().notNull().default(0),
}, t => [
  primaryKey({ columns: [t.orderId, t.skuId, t.locationId] }),
  foreignKey({ columns: [t.skuId, t.locationId], foreignColumns: [stockBalances.skuId, stockBalances.locationId] }),
  check('order_stock_quantity_valid', sql`${t.quantity} between 1 and 99 and ${t.dispatched} >= 0 and ${t.cancelled} >= 0
    and ${t.dispatched}::bigint + ${t.cancelled} <= ${t.quantity}`),
])

export const orderEvents = pgTable('order_events', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  orderId: uuid('order_id').notNull().references(() => orders.id),
  status: text().$type<Status>().notNull(),
  staffId: uuid('staff_id').references(() => staffUsers.id),
  by: text().$type<'staff' | 'customer' | 'guest' | 'system'>().notNull(),
  reason: text(),
  at: date('at').notNull().default(sql`clock_timestamp()`),
}, t => [
  index().on(t.orderId, t.id),
  check('order_event_actor_valid', sql`
    (${t.by} = 'staff' and ${t.staffId} is not null) or
    (${t.by} in ('customer','guest','system') and ${t.staffId} is null)
  `),
])
