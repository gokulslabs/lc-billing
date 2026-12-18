import { sql } from 'drizzle-orm'
import { boolean, check, date, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { z } from 'zod'
import { staffUsers } from '../auth/schema.js'
import { customers } from '../customer/schema.js'
import type { Coupon, Settings, fittingRequest, fittingStatus } from './contracts.js'

const stamp = (name: string) => timestamp(name, { withTimezone: true })
export const shopSettings = pgTable('shop_settings', {
  id: integer().primaryKey().default(1), revision: integer().notNull(), data: jsonb().$type<Omit<Settings, 'revision'>>().notNull(),
}, t => [check('shop_settings_singleton', sql`${t.id}=1 and ${t.revision}>0`)])
export const promotions = pgTable('promotions', {
  id: uuid().primaryKey().defaultRandom(), code: text().notNull().unique(), rules: jsonb().$type<Omit<Coupon, 'id' | 'code'>>().notNull(),
  active: boolean().notNull(),
}, t => [check('promotion_code_normalized', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'`)])
export const fittings = pgTable('bespoke_fittings', {
  id: uuid().primaryKey().defaultRandom(), customerId: uuid('customer_id').notNull().references(() => customers.id),
  request: jsonb().$type<z.infer<typeof fittingRequest>>().notNull(),
  status: text().$type<z.infer<typeof fittingStatus>>().notNull().default('requested'),
  slot: stamp('slot'), slotEnd: stamp('slot_end'), expectedDate: date('expected_date'), revision: integer().notNull().default(0),
  createdAt: stamp('created_at').notNull().default(sql`clock_timestamp()`),
}, t => [index().on(t.customerId,t.createdAt), check('fitting_dates_valid', sql`
  (${t.slot} is null and ${t.slotEnd} is null or ${t.slot} is not null and ${t.slotEnd} > ${t.slot})
  and ${t.status} in ('requested','confirmed','in_progress','ready','completed','cancelled')
  and (${t.status} <> 'confirmed' or ${t.slot} is not null)` )])
export const operationsAudit = pgTable('operations_audit', {
  id: uuid().primaryKey().defaultRandom(), actorId: uuid('actor_id').notNull().references(() => staffUsers.id),
  action: text().notNull(), subject: text().notNull(), note: text().notNull(), createdAt: stamp('created_at').notNull().default(sql`clock_timestamp()`),
}, t => [index().on(t.createdAt)])
