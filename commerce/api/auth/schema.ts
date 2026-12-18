import { sql } from 'drizzle-orm'
import { boolean, check, index, integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const staffRole = pgEnum('staff_role', ['admin', 'inventory', 'viewer'])
export const staffUsers = pgTable('staff_users', {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: staffRole().notNull(),
  active: boolean().notNull().default(true),
}, t => [check('staff_email_normalized', sql`${t.email} = lower(btrim(${t.email}))`)])

export const staffSessions = pgTable('staff_sessions', {
  mfaVerified: boolean('mfa_verified').notNull().default(false),
  tokenHash: text('token_hash').primaryKey(),
  staffId: uuid('staff_id').notNull().references(() => staffUsers.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, t => [index().on(t.staffId), index().on(t.expiresAt)])

export const staffFactors = pgTable('staff_factors', {
  staffId: uuid('staff_id').primaryKey().references(() => staffUsers.id, { onDelete: 'cascade' }),
  secret: text().notNull(),
  recoveryDigests: text('recovery_digests').array().notNull(),
  lastStep: integer('last_step').notNull().default(-1),
})

export const staffChallenges = pgTable('staff_challenges', {
  tokenHash: text('token_hash').primaryKey(),
  staffId: uuid('staff_id').notNull().references(() => staffUsers.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  attempts: integer().notNull().default(0),
}, t => [index().on(t.staffId), index().on(t.expiresAt)])
