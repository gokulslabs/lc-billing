import { sql } from 'drizzle-orm'
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import type { BulkResult } from './bulk-contracts.js'
import { staffUsers } from '../auth/schema.js'

export type GalleryImage = { image: string; alt: string; color: string | null }
export type CollectionDetail = { image: string; caption: string }
export type SizeGuideRow = { size: string; bust: string; waist: string; hip: string }

const taxonomyFields = () => ({
  id: uuid().primaryKey().defaultRandom(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  description: text().notNull(),
  published: boolean().notNull().default(false),
  archived: boolean().notNull().default(false),
  position: integer().notNull().default(0),
})

export const categories = pgTable('categories', taxonomyFields(), t => [
  check('category_status_valid', sql`not (${t.published} and ${t.archived})`),
])

export const collections = pgTable('collections', {
  ...taxonomyFields(),
  detail: jsonb().$type<CollectionDetail>(),
}, t => [check('collection_status_valid', sql`not (${t.published} and ${t.archived})`)])

export const products = pgTable('products', {
  id: uuid().primaryKey().defaultRandom(),
  collectionId: uuid('collection_id').notNull().references(() => collections.id),
  categoryId: uuid('category_id').references(() => categories.id),
  slug: text().notNull().unique(),
  name: text().notNull(),
  description: text().notNull(),
  subtitle: text().notNull().default(''),
  fabric: text().notNull().default(''),
  care: text().notNull().default(''),
  dispatch: text().notNull().default(''),
  sizeGuide: text('size_guide').notNull().default(''),
  sizeChart: jsonb('size_chart').$type<SizeGuideRow[]>().notNull().default([]),
  gallery: jsonb().$type<GalleryImage[]>().notNull().default([]),
  published: boolean().notNull().default(false),
  archived: boolean().notNull().default(false),
  position: integer().notNull().default(0),
  revision: integer().notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  index('products_published_featured').on(t.position,t.name,t.slug).where(sql`${t.published}`),
  check('product_status_valid', sql`not (${t.published} and ${t.archived})`),
  check('product_revision_positive', sql`${t.revision} > 0`),
])

export const skus = pgTable('skus', {
  id: uuid().primaryKey().defaultRandom(),
  productId: uuid('product_id').notNull().references(() => products.id),
  code: text().notNull().unique(),
  barcode: text().notNull().unique(),
  color: text().notNull(),
  hex: text().notNull().default('#2b1929'),
  size: text().notNull(),
  pricePaise: integer('price_paise').notNull(),
  salePaise: integer('sale_paise'),
  lowStockThreshold: integer('low_stock_threshold').notNull().default(2),
  active: boolean().notNull().default(true),
}, t => [
  unique().on(t.productId, t.color, t.size),
  check('sku_sale_valid', sql`${t.salePaise} is null or ${t.salePaise} >= 0 and ${t.salePaise} < ${t.pricePaise}`),
  check('sku_price_nonnegative', sql`${t.pricePaise} >= 0`),
  check('sku_threshold_nonnegative', sql`${t.lowStockThreshold} >= 0`),
  check('sku_code_normalized', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9-]{1,63}$'`),
  check('sku_barcode_normalized', sql`${t.barcode} ~ '^[A-Z0-9][A-Z0-9-]{1,63}$'`),
  check('sku_hex_valid', sql`${t.hex} ~ '^#[0-9a-fA-F]{6}$'`),
])

export const catalogAudit = pgTable('catalog_audit', {
  id: uuid().primaryKey().defaultRandom(),
  actorId: uuid('actor_id').notNull().references(() => staffUsers.id),
  action: text().notNull(),
  entityId: uuid('entity_id').notNull(),
  before: jsonb(),
  after: jsonb(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
})

export const mediaAssets = pgTable('media_assets', {
  id: uuid().primaryKey(),
  actorId: uuid('actor_id').notNull().references(() => staffUsers.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  uploadOperation: uuid('upload_operation'),
  uploadFingerprint: text('upload_fingerprint'),
}, t => [unique().on(t.actorId, t.uploadOperation)])

export const catalogBulkBatches = pgTable('catalog_bulk_batches', {
  id: uuid().primaryKey(),
  actorId: uuid('actor_id').notNull().references(() => staffUsers.id),
  reference: uuid().notNull(),
  fingerprint: text().notNull(),
  result: jsonb().$type<BulkResult>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})
