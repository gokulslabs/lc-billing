import { sql } from 'drizzle-orm'
import type { Database } from '../db/index.js'
import { categories, collections, catalogAudit } from '../catalog/schema.js'

type Writer = Pick<Database, 'execute' | 'insert'>
export type SourceGroup = { group_id: string; group_name: string; mapped_category: string | null }

// Called inside the serialized catalog transaction. Never match solely by display name.
export async function groupCategory(tx: Writer, source: SourceGroup, actorId: string) {
  if (source.mapped_category) return source.mapped_category
  const name = source.group_name.replace(/\s+/g, ' ').trim().slice(0, 120).trim() || 'Other'
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 60)
      .replace(/^-|-$/g, '') || 'category'
  const taken = await tx.execute(sql`select 1 from categories where slug=${base}`)
  const slug = taken.rows.length ? base + '-' + source.group_id : base
  const [after] = await tx.insert(categories).values({ name, slug, description: '' }).returning()
  await tx.execute(
    sql`update categories set billing_group_id=${source.group_id},publish_with_listing=true where id=${after.id}`,
  )
  await tx.insert(catalogAudit).values({ actorId, entityId: after.id, action: 'categories.create', after })
  return slug
}

// Preserve existing non-null collection references and storefront joins.
export const defaultCollection = 'shop-all'
export async function ensureDefaultCollection(tx: Writer, actorId: string) {
  const [after] = await tx
    .insert(collections)
    .values({
      slug: defaultCollection,
      name: 'Shop all',
      description: '',
    })
    .onConflictDoNothing()
    .returning()
  if (after) {
    await tx.execute(sql`update collections set publish_with_listing=true where id=${after.id}`)
    await tx.insert(catalogAudit).values({ actorId, entityId: after.id, action: 'collections.create', after })
  }
  return defaultCollection
}

// Newly generated terms stay private until the first successful publication.
// A manual taxonomy edit always takes precedence.
export async function publishDefaults(tx: Writer, category: string, collection: string, actorId: string) {
  for (const [kind, slug] of [
    ['categories', category],
    ['collections', collection],
  ] as const) {
    const result = await tx.execute<{ id: string }>(sql`update ${sql.identifier(kind)}
      set published=true,publish_with_listing=false
      where slug=${slug} and publish_with_listing and not archived returning id`)
    for (const row of result.rows) {
      await tx
        .insert(catalogAudit)
        .values({ actorId, entityId: row.id, action: kind + '.update', after: { slug, published: true } })
    }
  }
}
