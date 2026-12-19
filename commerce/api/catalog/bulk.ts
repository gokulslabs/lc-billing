import { linkBatchProduct, rememberReview, requireReview, reviewDigest } from '../billing/batches.js'
import { isPilot } from '../db/index.js'
import { createHash } from 'node:crypto'
import { and, eq, inArray, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { staffAuth } from '../auth/routes.js'
import { staffSecurity } from '../auth/routes.js'
import type { Database } from '../db/index.js'
import { HttpError, json } from '../http.js'
import { stockBalances, stockLocations } from '../inventory/schema.js'
import type { MediaStore } from '../media/storage.js'
import { writeStock } from '../inventory/service.js'
import { readAdminProducts, requireAdmin, saveProduct, serialiseWrite, translate } from './admin.js'
import { bulkBatch, bulkSlug, catalogueBodyLimit, lookupQuery, type BulkEntry, type BulkResult } from './bulk-contracts.js'
import { catalogAudit, catalogBulkBatches, products, skus } from './schema.js'

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

const invalid = (code: string, message: string) => new HttpError(400, code, message)

async function applyEntry(tx: Transaction, entry: BulkEntry, actorId: string, reference: string, media?: MediaStore, linkedOnly = false) {
  const reason = 'Catalogue import ' + reference
  if (entry.action === 'create') {
    if (entry.opening.length && !entry.locationId) throw invalid('LOCATION_REQUIRED', 'Choose an opening stock location.')
    const saved = await saveProduct(tx, { ...entry.product, status: 'draft' }, actorId, 'create', undefined, media)
    for (const row of entry.opening) {
      const sku = saved.skus.find(item => item.code === row.code)
      if (!sku?.id) throw invalid('SKU_NOT_FOUND', 'Opening stock does not match SKU ' + row.code)
      await writeStock(tx, {
        kind: 'reconciliation', skuId: sku.id, locationId: entry.locationId!, actorId,
        operationId: row.operationId, reason, expected: 0, counted: row.counted, openingOnly: true,
      })
    }
    return
  }

  const [item] = await readAdminProducts(tx, undefined, eq(products.slug, entry.slug), 1)
  if (!item) throw invalid('PRODUCT_NOT_FOUND', 'This product could not be found.')
  if (item.revision !== entry.revision) throw new HttpError(409, 'STALE_PRODUCT', 'This product changed after review. Load it again.')
  const { id: _id, ...draft } = item
  if (entry.action === 'status') {
    await saveProduct(tx, { ...draft, status: entry.status }, actorId, 'update', entry.slug, media, linkedOnly)
  } else if (entry.action === 'prices') {
    const changes = new Map(entry.changes.map(change => [change.code, change]))
    if (changes.size !== entry.changes.length || entry.changes.some(change => !draft.skus.some(sku => sku.code === change.code))) {
      throw invalid('SKU_NOT_FOUND', 'Each price change must match a unique SKU on this product.')
    }
    for (const sku of draft.skus) {
      const change = changes.get(sku.code)
      if (!change) continue
      const pricePaise = change.pricePaise ?? sku.pricePaise
      const salePaise = change.salePaise === undefined ? sku.salePaise : change.salePaise
      if (salePaise != null && salePaise >= pricePaise) {
        throw invalid('INVALID_SALE_PRICE','Sale price must be below regular price for ' + sku.code)
      }
      await tx.update(skus).set({ pricePaise, salePaise }).where(eq(skus.id,sku.id!))
    }
    await tx.update(products).set({ revision:item.revision+1 }).where(eq(products.id,item.id))
    const [after] = await readAdminProducts(tx,[item.id])
    await tx.insert(catalogAudit).values({ actorId,entityId:item.id,action:'product.bulk-prices',before:item,after })
  } else {
    if (new Set(entry.counts.map(row => row.code)).size !== entry.counts.length) {
      throw invalid('DUPLICATE_COUNT', 'Review the duplicate stock counts for this SKU.')
    }
    for (const row of entry.counts) {
      const sku = draft.skus.find(item => item.code === row.code)
      if (!sku?.id) throw invalid('SKU_NOT_FOUND', 'Stock count does not match SKU ' + row.code)
      await writeStock(tx, {
        kind: 'reconciliation', skuId: sku.id, locationId: entry.locationId, actorId,
        operationId: row.operationId, reason, expected: row.expected, counted: row.counted,
      })
    }
  }
}

export function bulkCatalogueRoutes(app: FastifyInstance, db: Database, auth: ReturnType<typeof staffAuth>, media?: MediaStore) {
  const tags = ['Catalogue administration']
  const security = staffSecurity

  app.get('/staff/catalog/locations', { schema: { tags, security } }, async request => {
    await requireAdmin(auth, request)
    return { locations: await db.select().from(stockLocations).orderBy(stockLocations.code) }
  })

  app.post('/staff/catalog/lookup', {
    bodyLimit: catalogueBodyLimit, schema: { tags, security, body: json(lookupQuery) },
  }, async request => {
    await requireAdmin(auth, request)
    const { slugs, codes, barcodes, locationId } = lookupQuery.parse(request.body)
    return db.transaction(async tx => {
      const variants = codes.length || barcodes.length ? await tx.select({
        id: skus.id, code: skus.code, barcode: skus.barcode, slug: products.slug,
      }).from(skus).innerJoin(products, eq(skus.productId, products.id)).where(or(
        codes.length ? inArray(skus.code, codes) : undefined,
        barcodes.length ? inArray(skus.barcode, barcodes) : undefined,
      )) : []
      const items = slugs.length ? await readAdminProducts(tx, undefined, inArray(products.slug, slugs)) : []
      const skuIds = items.flatMap(product => product.skus.flatMap(sku => sku.id ?? []))
      const balances = locationId && skuIds.length ? await tx.select().from(stockBalances)
        .where(and(eq(stockBalances.locationId, locationId), inArray(stockBalances.skuId, skuIds))) : []
      return { items, variants, balances }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.post('/staff/catalog/batches', {
    bodyLimit: catalogueBodyLimit, schema: { tags, security, body: json(bulkBatch) },
  }, async (request, reply) => {
    const actor = await requireAdmin(auth, request)
    const input = bulkBatch.safeParse(request.body)
    if (!input.success) throw invalid('INVALID_BATCH', input.error.issues[0].message)
    const { operationId, reference, entries, dryRun } = input.data
    if (new Set(entries.map(bulkSlug)).size !== entries.length || new Set(entries.map(row => row.action)).size !== 1) {
      throw invalid('INVALID_BATCH', 'Use one operation and one entry per product in each batch.')
    }
    const fingerprint = createHash('sha256').update(JSON.stringify({ reference, entries })).digest('hex')
    const pilot = isPilot(db)
    const matches: string[] = []
    const result: BulkResult = { applied: false, rows: [] }
    const rollback = new Error('Discard batch review or rejected writes')
    try {
      await db.transaction(async tx => {
        if (!dryRun) {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${operationId}, 1))`)
          const [previous] = await tx.select().from(catalogBulkBatches).where(eq(catalogBulkBatches.id, operationId))
          if (previous) {
            if (previous.actorId !== actor.id || previous.fingerprint !== fingerprint) {
              throw new HttpError(409, 'BATCH_CONFLICT', 'This batch ID belongs to different work.')
            }
            Object.assign(result, previous.result)
            return
          }
        }
        await serialiseWrite(tx)
        for (const entry of entries) {
          const slug = bulkSlug(entry)
          try {
            const message = await tx.transaction(async savepoint => {
              if (pilot && entry.action === 'create') return linkBatchProduct(savepoint,entry,actor.id,matches,media)
              if (pilot && entry.action === 'reconcile') throw invalid('BILLING_STOCK_ONLY','Reconcile physical stock in Billing.')
              await applyEntry(savepoint, entry, actor.id, reference, media, pilot)
              return 'Ready'
            })
            result.rows.push({ slug, success: true, message })
          } catch (error) {
            const known = translate(error)
            if (!(known instanceof HttpError)) throw known
            result.rows.push({ slug, success: false, message: known.message })
          }
        }
        if (dryRun || result.rows.some(row => !row.success)) throw rollback
        if (pilot) await requireReview(tx,actor.id,operationId,reviewDigest(fingerprint,matches))
        result.applied = true
        for (const row of result.rows) row.message = 'Saved'
        await tx.insert(catalogBulkBatches).values({ id: operationId, actorId: actor.id, reference, fingerprint, result })
      })
    } catch (error) {
      if (error !== rollback) throw error
    }
    if (pilot && dryRun && result.rows.every(row=>row.success)) {
      await rememberReview(db,actor.id,operationId,reviewDigest(fingerprint,matches))
    }
    if (!result.applied && !dryRun) {
      for (const row of result.rows) if (row.success) {
        row.success = false
        row.message = 'This batch was rolled back. Correct the rejected products before retrying.'
      }
    }
    return reply.code(dryRun || result.applied ? 200 : 409).send(result)
  })
}
