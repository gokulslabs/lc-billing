import { z } from 'zod'
import { slug, uuid } from '../http.js'
import { bigintRange, productInput } from './contracts.js'

export const catalogueBodyLimit = 2 * 1024 * 1024
export const catalogueBatchLimit = 50

const skuCode = z.string().regex(/^[A-Z0-9][A-Z0-9-]{1,63}$/)
const stock = z.strictObject({ code: skuCode, counted: bigintRange, operationId: uuid })
const target = z.object({ slug, revision: z.number().int().positive() })
const entry = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'), product: productInput,
    opening: z.array(stock).max(60), locationId: uuid.optional(),
  }),
  target.extend({ action: z.literal('status'), status: z.enum(['draft', 'published']) }).strict(),
  target.extend({
    action: z.literal('prices'),
    changes: z.array(z.strictObject({
      code: skuCode, pricePaise: bigintRange.optional(), salePaise: bigintRange.nullable().optional(),
    })).min(1).max(60),
  }).strict(),
  target.extend({
    action: z.literal('reconcile'), locationId: uuid,
    counts: z.array(stock.extend({ expected: bigintRange })).min(1).max(60),
  }).strict(),
])
export const bulkBatch = z.strictObject({
  operationId: uuid, reference: uuid, dryRun: z.boolean(),
  entries: z.array(entry).min(1).max(catalogueBatchLimit),
})

export const lookupQuery = z.strictObject({
  slugs: z.array(slug).max(50),
  codes: z.array(skuCode).max(3000).default([]),
  barcodes: z.array(skuCode).max(3000).default([]),
  locationId: uuid.optional(),
})

export const adminFilters = z.enum(['all', 'missing-images', 'incomplete', 'out-of-stock'])
export type AdminFilter = z.infer<typeof adminFilters>
export type BulkEntry = z.infer<typeof entry>
export type BulkBatch = z.infer<typeof bulkBatch>
export type BulkRow = { slug: string; success: boolean; message: string }
export type BulkResult = { applied: boolean; rows: BulkRow[] }
export const bulkSlug = (entry: BulkEntry) => entry.action === 'create' ? entry.product.slug : entry.slug
