import { sql } from 'drizzle-orm'
import { boolean, check, foreignKey, integer, pgTable, text, timestamp, uuid, primaryKey, index, uniqueIndex } from 'drizzle-orm/pg-core'
import { products, skus } from '../catalog/schema.js'

export const customers = pgTable('customer_users', {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull().unique('customer_users_email_key'),
  passwordHash: text('password_hash').notNull(),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  resetDigest: text('reset_digest').unique(),
  resetExpiresAt: timestamp('reset_expires_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  fullName: text('full_name').notNull(),
  phone: text().notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  check('customer_email_normalized', sql`${t.email} = lower(btrim(${t.email}))`),
  check('customer_name_valid', sql`length(btrim(${t.fullName})) between 2 and 100`),
  check('customer_phone_valid', sql`length(${t.phone}) <= 24`),
])

export const customerSessions = pgTable('customer_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  customerId: uuid('customer_id').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, t => [foreignKey({ name: 'customer_sessions_customer_id_fkey', columns: [t.customerId], foreignColumns: [customers.id] }).onDelete('cascade'),
  index('customer_sessions_customer_index').on(t.customerId),
  index('customer_sessions_expiry_index').on(t.expiresAt),])

export const guestSessions = pgTable('guest_shopping_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, t => [index('guest_shopping_sessions_expiry_index').on(t.expiresAt)])

export const addresses = pgTable('customer_addresses', {
  id: uuid().primaryKey().defaultRandom(),
  customerId: uuid('customer_id').notNull(),
  recipientName: text('recipient_name').notNull(),
  phone: text().notNull(),
  addressLine1: text('address_line_1').notNull(),
  addressLine2: text('address_line_2').notNull().default(''),
  city: text().notNull(), state: text().notNull(), pinCode: text('pin_code').notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  foreignKey({ name: 'customer_addresses_customer_id_fkey', columns: [t.customerId], foreignColumns: [customers.id] }).onDelete('cascade'),
  check('customer_address_text_valid', sql`
    length(btrim(${t.recipientName})) BETWEEN 2 AND 100 AND length(btrim(${t.phone})) BETWEEN 8 AND 24 AND
    length(btrim(${t.addressLine1})) BETWEEN 3 AND 200 AND length(${t.addressLine2}) <= 200 AND
    length(btrim(${t.city})) BETWEEN 2 AND 100 AND length(btrim(${t.state})) BETWEEN 2 AND 100 AND
    ${t.pinCode} ~ '^[1-9][0-9]{5}$'
  `),
  index('customer_addresses_owner_index').on(t.customerId, t.createdAt),
  uniqueIndex('customer_one_default_address_index').on(t.customerId).where(sql`${t.isDefault}`),
])

export const carts = pgTable('shop_carts', {
  id: uuid().primaryKey().defaultRandom(),
  customerId: uuid('customer_id').unique('shop_carts_customer_id_key'),
  guestTokenHash: text('guest_token_hash').unique('shop_carts_guest_token_hash_key'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  foreignKey({ name: 'shop_carts_customer_id_fkey', columns: [t.customerId], foreignColumns: [customers.id] }).onDelete('cascade'),
  foreignKey({ name: 'shop_carts_guest_token_hash_fkey', columns: [t.guestTokenHash], foreignColumns: [guestSessions.tokenHash] }).onDelete('cascade'),
  check('shop_cart_one_owner', sql`(${t.customerId} is null) <> (${t.guestTokenHash} is null)`),
])

export const cartLines = pgTable('shop_cart_lines', {
  cartId: uuid('cart_id').notNull(),
  skuId: uuid('sku_id').notNull(),
  quantity: integer().notNull(),
  pricePaiseAtAdd: integer('price_paise_at_add').notNull(),
  addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ name: 'shop_cart_lines_pkey', columns: [t.cartId, t.skuId] }),
  foreignKey({ name: 'shop_cart_lines_cart_id_fkey', columns: [t.cartId], foreignColumns: [carts.id] }).onDelete('cascade'),
  foreignKey({ name: 'shop_cart_lines_sku_id_fkey', columns: [t.skuId], foreignColumns: [skus.id] }).onDelete('restrict'),
  check('shop_cart_quantity_valid', sql`${t.quantity} between 1 and 99`),
  check('shop_cart_price_valid', sql`${t.pricePaiseAtAdd} >= 0`),
  index('shop_cart_lines_sku_index').on(t.skuId),
])

export const customerWishlist = pgTable('customer_wishlist', {
  customerId: uuid('customer_id').notNull(),
  productId: uuid('product_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ name: 'customer_wishlist_pkey', columns: [t.customerId, t.productId] }),
  foreignKey({ name: 'customer_wishlist_customer_id_fkey', columns: [t.customerId], foreignColumns: [customers.id] }).onDelete('cascade'),
  foreignKey({ name: 'customer_wishlist_product_id_fkey', columns: [t.productId], foreignColumns: [products.id] }).onDelete('cascade'),
])

export const guestWishlist = pgTable('guest_wishlist', {
  guestTokenHash: text('guest_token_hash').notNull(),
  productId: uuid('product_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ name: 'guest_wishlist_pkey', columns: [t.guestTokenHash, t.productId] }),
  foreignKey({ name: 'guest_wishlist_guest_token_hash_fkey', columns: [t.guestTokenHash], foreignColumns: [guestSessions.tokenHash] }).onDelete('cascade'),
  foreignKey({ name: 'guest_wishlist_product_id_fkey', columns: [t.productId], foreignColumns: [products.id] }).onDelete('cascade'),
])
