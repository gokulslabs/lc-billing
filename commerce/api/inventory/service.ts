import { and, eq, sql } from 'drizzle-orm'
import type { Database } from '../db/index.js'
import { HttpError } from '../http.js'
import { skus } from '../catalog/schema.js'
import { stockBalances, stockLocations, stockMovements } from './schema.js'

export type Adjustment = Pick<typeof stockMovements.$inferInsert, 'skuId' | 'locationId' | 'actorId' | 'operationId' | 'delta' | 'reason'>

type Receipt = Omit<Adjustment, 'delta'> & { kind: 'receipt'; delta: number }
type Count = Omit<Adjustment, 'delta'> & { kind: 'reconciliation'; expected: number; counted: number; openingOnly?: boolean }
type StockCommand = (Adjustment & { kind?: 'adjustment' }) | Receipt | Count

export async function adjustStock(db: Database, input: StockCommand) {
  return db.transaction(tx => writeStock(tx, input))
}

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

export async function writeStock(tx: Transaction, input: StockCommand) {
  const kind = input.kind ?? 'adjustment'
  const expected = input.kind === 'reconciliation' ? input.expected : null
  // Serialize replays before taking the SKU/location row lock.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.actorId + ':' + input.operationId}, 0))`)
  const [previous] = await tx.select().from(stockMovements).where(and(
    eq(stockMovements.actorId, input.actorId), eq(stockMovements.operationId, input.operationId),
  ))
  if (previous) {
    if (previous.skuId !== input.skuId || previous.locationId !== input.locationId ||
        previous.kind !== kind || previous.expected !== expected ||
        (input.kind === 'reconciliation' ? previous.after !== input.counted : previous.delta !== input.delta) ||
        previous.reason !== input.reason) {
      throw new HttpError(409, 'OPERATION_CONFLICT', 'This operation ID was used for a different adjustment')
    }
    return { movement: previous, replay: true }
  }

  const [sku] = await tx.select({ id: skus.id }).from(skus).where(eq(skus.id, input.skuId)).for('key share')
  const [location] = await tx.select({ id: stockLocations.id }).from(stockLocations)
    .where(eq(stockLocations.id, input.locationId)).for('key share')
  if (!sku || !location) throw new HttpError(404, 'STOCK_ITEM_NOT_FOUND', 'SKU or stock location was not found')

  const [opened] = await tx.insert(stockBalances).values({ skuId: input.skuId, locationId: input.locationId }).onConflictDoNothing().returning()
  if (input.kind === 'reconciliation' && input.openingOnly && !opened) {
    throw new HttpError(409, 'EXISTING_BALANCE', 'This SKU already has stock history at this location. Use count reconciliation.')
  }
  const pair = and(eq(stockBalances.skuId, input.skuId), eq(stockBalances.locationId, input.locationId))
  const [balance] = await tx.select().from(stockBalances).where(pair).for('update')
  if (expected !== null && expected !== balance.onHand) {
    throw new HttpError(409, 'STALE_BALANCE', 'Refresh the current balance before submitting this stock count')
  }
  const after = input.kind === 'reconciliation' ? input.counted : balance.onHand + input.delta
  if (after < 0 || after > 2147483647) throw new HttpError(409, 'STOCK_RANGE', 'Adjustment would move stock outside the allowed range')

  if (after < balance.reserved + balance.allocated) {
    throw new HttpError(409, 'STOCK_COMMITTED', 'This count is below the number of units reserved or allocated to orders')
  }

  await tx.update(stockBalances).set({ onHand: after }).where(pair)
  const [movement] = await tx.insert(stockMovements).values({
    skuId: input.skuId, locationId: input.locationId, actorId: input.actorId, operationId: input.operationId, reason: input.reason,
    kind, expected, delta: after - balance.onHand, before: balance.onHand, after,
  }).returning()
  return { movement, replay: false }
}
