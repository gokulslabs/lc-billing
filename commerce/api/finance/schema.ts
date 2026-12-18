import { sql } from 'drizzle-orm'
import { boolean, bigint, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import { staffUsers } from '../auth/schema.js'
import { orders } from '../orders/schema.js'
import type { z } from 'zod'
import type { policySchema, recordingMethod } from './contracts.js'

export type InvoiceSeller = NonNullable<z.infer<typeof policySchema>['invoice']>
const recordedAt = (column: string) => timestamp(column, { withTimezone: true }).notNull().default(sql`clock_timestamp()`)
export const paymentEntries = pgTable('payment_entries', {
  id: uuid().primaryKey().defaultRandom(),
  orderId: uuid('order_id').notNull().references(() => orders.id),
  operationId: uuid('operation_id').notNull(),
  kind: text().$type<'payment' | 'refund' | 'reversal'>().notNull(),
  amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
  method: text().$type<z.infer<typeof recordingMethod>>(),
  recordReference: text('record_reference'),
  reversesId: uuid('reverses_id').unique(),
  reason: text().notNull(),
  staffId: uuid('staff_id').notNull().references(() => staffUsers.id),
  recordedAt: recordedAt('recorded_at'),
}, t => [
  unique().on(t.orderId, t.operationId),
  unique().on(t.orderId, t.id),
  unique().on(t.kind, t.method, t.recordReference),
  foreignKey({ columns: [t.orderId, t.reversesId], foreignColumns: [t.orderId, t.id] }),
  index().on(t.recordedAt),
  check('payment_entry_positive', sql`${t.amountPaise} between 1 and 9007199254740991`),
  check('payment_entry_reason', sql`length(btrim(${t.reason})) between 3 and 300`),
  check('payment_entry_shape', sql`(
    (${t.kind} in ('payment','refund') and ${t.reversesId} is null and ${t.method} is not null
      and ${t.method} in ('cash','bank_transfer','other') and ${t.recordReference} is not null
      and ${t.recordReference} ~ '^[A-Z0-9][A-Z0-9._/-]{2,79}$') or
    (${t.kind} = 'reversal' and ${t.reversesId} is not null and ${t.method} is null and ${t.recordReference} is null)
  )`),
])

export const invoices = pgTable('order_invoices', {
  prefix: text().notNull().default('LC-STG'),
  sample: boolean().notNull().default(true),
  number: integer().primaryKey().generatedAlwaysAsIdentity(),
  orderId: uuid('order_id').notNull().unique().references(() => orders.id),
  seller: jsonb().$type<InvoiceSeller>().notNull(),
  staffId: uuid('staff_id').notNull().references(() => staffUsers.id),
  issuedAt: recordedAt('issued_at'),
}, t => [check('invoice_seller_shape', sql`coalesce(
  jsonb_typeof(${t.seller}->'name') = 'string' and jsonb_typeof(${t.seller}->'address') = 'array', false)`)])
