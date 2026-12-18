import { sql } from 'drizzle-orm'
import { boolean, check, index, integer, pgEnum, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import { staffUsers } from '../auth/schema.js'
import { skus } from '../catalog/schema.js'

export const stockLocations = pgTable('stock_locations', {
  id: uuid().primaryKey().defaultRandom(),
  code: text().notNull().unique(),
  name: text().notNull(),
  online: boolean().notNull().default(false),
})

export const stockBalances = pgTable('stock_balances', {
  skuId: uuid('sku_id').notNull().references(() => skus.id),
  locationId: uuid('location_id').notNull().references(() => stockLocations.id),
  reserved: integer().notNull().default(0),
  allocated: integer().notNull().default(0),
  onHand: integer('on_hand').notNull().default(0),
}, t => [
  primaryKey({ columns: [t.skuId, t.locationId] }),
  check('stock_commitments_covered', sql`${t.reserved} >= 0 and ${t.allocated} >= 0 and
    ${t.reserved}::bigint + ${t.allocated} <= ${t.onHand}`),
  check('stock_on_hand_nonnegative', sql`${t.onHand} >= 0`),
])

export const movementKind = pgEnum('movement_kind', ['adjustment', 'receipt', 'reconciliation', 'dispatch', 'return'])

export const stockMovements = pgTable('stock_movements', {
  id: uuid().primaryKey().defaultRandom(),
  skuId: uuid('sku_id').notNull().references(() => skus.id),
  locationId: uuid('location_id').notNull().references(() => stockLocations.id),
  actorId: uuid('actor_id').notNull().references(() => staffUsers.id),
  operationId: uuid('operation_id').notNull(),
  kind: movementKind().notNull().default('adjustment'),
  expected: integer('expected_quantity'),
  delta: integer().notNull(),
  before: integer('before_quantity').notNull(),
  after: integer('after_quantity').notNull(),
  reason: text().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, t => [
  unique().on(t.actorId, t.operationId),
  index().on(t.skuId, t.locationId, t.createdAt),
  check('stock_movement_valid', sql`(
    (${t.kind} = 'reconciliation' AND ${t.expected} is not null AND ${t.expected} = ${t.before}) OR
    (${t.kind} = 'adjustment' AND ${t.expected} is null AND ${t.delta} <> 0) OR
    (${t.kind}::text in ('receipt','return') AND ${t.expected} is null AND ${t.delta} > 0) OR
    (${t.kind}::text = 'dispatch' AND ${t.expected} is null AND ${t.delta} < 0)
  ) AND ${t.before} >= 0 AND ${t.after} >= 0 AND ${t.after} = ${t.before} + ${t.delta}`),
  check('stock_movement_reason', sql`length(btrim(${t.reason})) BETWEEN 3 AND 300`),
])
