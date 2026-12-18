import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { saveProduct } from '../catalog/admin.js'
import type { BulkEntry } from '../catalog/bulk-contracts.js'
import type { Database } from '../db/index.js'
import { HttpError } from '../http.js'
import type { MediaStore } from '../media/storage.js'

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]
const conflict = (message: string) => new HttpError(409, 'BILLING_MATCH_REQUIRED', message)

// One physical label per workbook variant. Extra pieces must be linked by
// explicit scans, never by expanding a quantity into a range of numbers.
export async function linkBatchProduct(
  tx: Transaction,
  entry: Extract<BulkEntry, { action: 'create' }>,
  actor: string,
  matches: string[],
  media?: MediaStore,
) {
  const variants = entry.product.skus
  if (
    !variants.length ||
    new Set(entry.opening.map((item) => item.code)).size !== entry.opening.length ||
    entry.opening.some((item) => item.counted !== 1 || !variants.some((v) => v.code === item.code))
  ) {
    throw conflict(
      'Provide one existing physical barcode per variant and receive additional pieces in Billing.',
    )
  }
  if (
    entry.locationId &&
    !(
      await tx.execute(sql`select id from stock_locations
    where id=${entry.locationId} and code='BILLING-PILOT'`)
    ).rowCount
  )
    throw conflict('Use the counted Billing shelf.')
  let billingId: string | undefined
  let code = ''
  for (const sku of variants) {
    const {
      rows: [source],
    } = await tx.execute<{
      id: string
      product_id: string
      code: string
      size_label: string | null
      listing_id: string | null
    }>(
      sql`select i.id,i.product_id,p.code,p.size_label,p.listing_id from eligible_pieces i
        join billing_catalog p on p.id=i.product_id where i.inventory_no=${sku.barcode}`,
    )
    if (
      !source ||
      source.listing_id ||
      (billingId && source.product_id !== billingId) ||
      (source.size_label && source.size_label !== sku.size)
    ) {
      throw conflict('Verify barcode ' + sku.barcode + ', its Billing product and size before importing.')
    }
    billingId = source.product_id
    code = source.code
    matches.push(JSON.stringify(source))
  }
  const saved = await saveProduct(tx, { ...entry.product, status: 'draft' }, actor, 'create', undefined, media)
  await tx.execute(sql`insert into listings(product_id,billing_id) values(${saved.id},${billingId})`)
  for (const variant of saved.skus) {
    await tx.execute(sql`select enroll_piece(${billingId},${variant.id},${variant.barcode},${actor})`)
  }
  return (
    'Matched Billing ' +
    code +
    ' (' +
    billingId +
    '). ' +
    variants.length +
    ' counted piece(s). No receipt will be created.'
  )
}

export function reviewDigest(fingerprint: string, matches: string[]) {
  return createHash('sha256')
    .update(JSON.stringify([fingerprint, matches]))
    .digest('hex')
}
export async function rememberReview(db: Database, actor: string, op: string, digest: string) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`delete from reviewed_batches where expires_at<=now()`)
    await tx.execute(sql`insert into reviewed_batches(actor_id,operation_id,digest,expires_at)
      values(${actor},${op},${digest},now()+interval '30 minutes')
      on conflict(actor_id,operation_id) do update set digest=excluded.digest,expires_at=excluded.expires_at`)
  })
}
export async function requireReview(tx: Transaction, actor: string, op: string, digest: string) {
  const result =
    await tx.execute(sql`delete from reviewed_batches where actor_id=${actor} and operation_id=${op}
    and digest=${digest} and expires_at>clock_timestamp()`)
  if (!result.rowCount)
    throw new HttpError(
      409,
      'REVIEW_REQUIRED',
      'Preview these exact changes and Billing matches before applying them.',
    )
}
