import { defaultCollection, ensureDefaultCollection, publishDefaults } from '../billing/listing.js'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { and, asc, desc, eq, gt, inArray, sql, type SQL } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { staffSecurity, type staffAuth } from '../auth/routes.js'
import type { MediaStore } from '../media/storage.js'
import type { Database } from '../db/index.js'
import { errors, HttpError, json, slug, uuid } from '../http.js'
import { adminFilters } from './bulk-contracts.js'
import { bulkInput, productInput, taxonomyInput, type AdminProduct, type ProductInput, type TaxonomyInput } from './contracts.js'
import { catalogAudit, categories, collections, mediaAssets, products, skus } from './schema.js'

type Executor = Pick<Database, 'select' | 'insert' | 'update' | 'execute'>
const flags = (status: ProductInput['status']) => ({ published: status === 'published', archived: status === 'archived' })
const statusOf = (row: { published: boolean; archived: boolean }) => row.archived ? 'archived' as const : row.published ? 'published' as const : 'draft' as const
const taxonomy = { categories, collections }
const kind = z.enum(['categories', 'collections'])
export const serialiseWrite = (db: Executor) => db.execute(sql`select pg_advisory_xact_lock(727230032)`)

export async function verifyImage(db: Executor, image: string, media?: MediaStore) {
  if (image.startsWith('/api/')) {
    const key = uuid.safeParse(image.split('/')[4])
    if (key.success) {
      const [asset] = await db.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.id, key.data))
      if (asset && (!media || await media.hasVariants(key.data))) return
    }
  } else if (['dist', 'public'].some(dir => existsSync(resolve(dir, 'images', image + '.webp')))) {
    return
  }
  throw new HttpError(400, 'IMAGE_NOT_FOUND', 'Image reference does not identify an available asset')
}

export async function readAdminProducts(db: Executor, productIds?: string[], filter?: SQL, limit?: number): Promise<AdminProduct[]> {
  const query = db.select({ p: products, collection: collections.slug, category: categories.slug })
    .from(products).innerJoin(collections, eq(products.collectionId, collections.id))
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .where(and(productIds ? inArray(products.id, productIds) : undefined, filter)).orderBy(asc(products.slug))
  const rows = await (limit ? query.limit(limit) : query)
  if (!rows.length) return []
  const variants = await db.select().from(skus).where(inArray(skus.productId, rows.map(({ p }) => p.id))).orderBy(asc(skus.code))
  const byProduct = new Map<string, typeof variants>()
  for (const sku of variants) {
    const group = byProduct.get(sku.productId)
    if (group) group.push(sku)
    else byProduct.set(sku.productId, [sku])
  }
  return rows.map(({ p, collection, category }) => ({
    id: p.id, slug: p.slug, name: p.name, subtitle: p.subtitle, description: p.description,
    fabric: p.fabric, care: p.care, dispatch: p.dispatch, sizeGuide: p.sizeGuide, sizeChart: p.sizeChart, gallery: p.gallery,
    collection, category: category ?? collection, position: p.position, revision: p.revision, status: statusOf(p),
    skus: (byProduct.get(p.id) ?? []).map(({ productId: _, barcode, ...sku }) => ({ ...sku, barcode: barcode ?? sku.code })),
  }))
}

function duplicates(values: string[]) {
  return new Set(values).size !== values.length
}

export async function saveProduct(db: Executor, input: ProductInput, actorId: string, mode: 'create' | 'update' | 'import', expectedSlug?: string, media?: MediaStore, linkedOnly = false) {
  if (expectedSlug && input.slug !== expectedSlug) throw new HttpError(400, 'IMMUTABLE_SLUG', 'Product URLs cannot be changed')
  const [previous] = await db.select().from(products).where(eq(products.slug, input.slug))
  if (mode === 'create' && previous) throw new HttpError(409, 'DUPLICATE_PRODUCT', 'This product URL already exists')
  if (mode === 'update' && !previous) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product was not found')
  if (previous && input.revision !== previous.revision) throw new HttpError(409, 'STALE_PRODUCT', 'Load the current product revision before saving')
  if (linkedOnly && input.collection === defaultCollection) await ensureDefaultCollection(db, actorId)
  if (linkedOnly && input.status === 'published') await publishDefaults(db, input.category, input.collection, actorId)
  const [collection] = await db.select().from(collections).where(eq(collections.slug, input.collection))
  const [category] = await db.select().from(categories).where(eq(categories.slug, input.category))
  if (!collection || !category) throw new HttpError(400, 'UNKNOWN_TAXONOMY', 'Choose an existing category and collection')
  if (input.status === 'published') {
    const missing = [
      !collection.published && 'published collection',
      !category.published && 'published category',
      !input.skus.some(sku => sku.active) && (linkedOnly ? 'active variant with a verified Billing barcode' : 'active SKU'),
      !input.gallery.length && 'photos',
      !input.description.trim() && 'description',
      !input.fabric.trim() && 'fabric',
      !input.care.trim() && 'care instructions',
      !input.dispatch.trim() && 'dispatch information',
      !input.sizeGuide.trim() && !input.sizeChart.length && 'size guidance',
    ].filter(Boolean)
    if (missing.length) throw new HttpError(400, 'PRODUCT_INCOMPLETE', 'Complete before publishing: ' + missing.join(', '))
  }
  const colorMap = new Map<string, string>()
  for (const sku of input.skus) {
    if (sku.salePaise != null && sku.salePaise >= sku.pricePaise) {
      throw new HttpError(400, 'INVALID_SALE_PRICE', 'Sale price must be below regular price for ' + sku.code)
    }
    const color = sku.color.toLowerCase()
    const ident = sku.color + ':' + sku.hex.toLowerCase()
    if (colorMap.has(color) && colorMap.get(color) !== ident) throw new HttpError(400, 'INCONSISTENT_COLOR', 'Use the same name and swatch for every size of a colour')
    colorMap.set(color, ident)
  }
  if (duplicates(input.skus.map(sku => sku.code)) || duplicates(input.skus.map(sku => sku.barcode)) ||
      duplicates(input.skus.map(sku => JSON.stringify([sku.color.toLowerCase(), sku.size.toLowerCase()])))) {
    throw new HttpError(409, 'DUPLICATE_SKU', 'SKU code, barcode and colour/size combination must be unique')
  }
  if (duplicates(input.sizeChart.map(row => row.size.toLowerCase()))) throw new HttpError(400, 'DUPLICATE_SIZE', 'Size guide rows must be unique')
  for (const asset of input.gallery) {
    if (asset.color && !input.skus.some(sku => sku.color === asset.color)) throw new HttpError(400, 'UNKNOWN_COLOR', 'Gallery colour must match a variant')
    await verifyImage(db, asset.image, media)
  }
  if (input.status === 'published' && input.skus.some(sku =>
      sku.active && !input.gallery.some(asset => !asset.color || asset.color === sku.color))) {
    throw new HttpError(400, 'MISSING_COLOR_IMAGE', 'Each active colour requires a matching or shared gallery image')
  }

  const [before] = previous ? await readAdminProducts(db, [previous.id]) : []
  const { collection: _c, category: _g, status, skus: variants, revision: _r, ...fields } = input
  const values = { ...fields, ...flags(status), collectionId: collection.id, categoryId: category.id }
  const [saved] = previous
    ? await db.update(products).set({ ...values, revision: previous.revision + 1 }).where(eq(products.id, previous.id)).returning()
    : await db.insert(products).values(values).returning()
  const link = linkedOnly ? (await db.execute(sql`select billing_id, size_label from listings l
    join billing_catalog b on b.id=l.billing_id where l.product_id=${saved.id}`)).rows[0] : undefined
  if (linkedOnly && !link) throw new HttpError(409, 'BILLING_LINK', 'Choose a linked Billing product')
  const retained = new Set<string>()
  for (const sku of variants) {
    const { id, ...changes } = sku
    const existing = before?.skus.find(old => id ? old.id === id : old.code === sku.code)
    if (id && !existing) throw new HttpError(400, 'UNKNOWN_SKU', 'A variant does not belong to this product')
    if (existing?.id) {
      if (retained.has(existing.id)) throw new HttpError(400, 'DUPLICATE_SKU', 'A variant appears more than once')
      if (existing.color !== changes.color || existing.size !== changes.size) {
        throw new HttpError(400, 'SKU_IDENTITY_CHANGED', 'Keep existing colour and size values. Deactivate the SKU and add a new one to replace it.')
      }
      if (link && existing.barcode !== changes.barcode)
        throw new HttpError(409, 'BARCODE', 'Keep the mapped barcode. Add pieces in Inventory.')
      retained.add(existing.id)
      await db.update(skus).set(changes).where(eq(skus.id, existing.id))
    } else {
      if (link?.size_label && link.size_label !== changes.size)
        throw new HttpError(409, 'SIZE', 'Check the Billing size')
      const [variant] = await db.insert(skus).values({ ...changes, productId: saved.id }).returning({id:skus.id})
      if (link) await db.execute(sql`select enroll_piece(${link.billing_id},${variant.id},${changes.barcode},${actorId})`)
    }
  }
  if (before?.skus.some(sku => sku.id && !retained.has(sku.id))) {
    throw new HttpError(400, 'SKU_OMITTED', 'Deactivate existing SKUs instead of removing them to preserve inventory history')
  }
  if (link && status === 'published' && !previous?.published) {
    const available = await db.execute(sql`select 1 from skus s join reconciliation r on r.sku_id=s.id
      join stock_locations l on l.id=r.location_id
      where s.product_id=${saved.id} and s.active and l.online and r.physical>r.held+r.picked
      and r.on_hand>r.reserved+r.allocated limit 1`)
    if (!available.rows.length) throw new HttpError(409, 'NO_AVAILABLE_PIECE', 'Verify an available Billing piece before publishing')
  }
  const [after] = await readAdminProducts(db, [saved.id])
  await db.insert(catalogAudit).values({ actorId, entityId: saved.id, action: 'product.' + mode, before, after })
  return after
}

export function translate(error: unknown) {
  if (error instanceof HttpError) return error
  const cause = (error as { cause?: { code?: string; constraint?: string } }).cause
  if (cause?.code === '23505') return new HttpError(409, 'DUPLICATE_ENTRY', 'A product URL, SKU code, barcode or variant combination already exists')
  return error
}

export async function requireAdmin(auth: ReturnType<typeof staffAuth>, request: FastifyRequest, message = 'Catalogue admin access is required') {
  const operator = await auth.requireStaff(request)
  if (operator.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', message)
  return operator
}

export function adminRoutes(app: FastifyInstance, db: Database, auth: ReturnType<typeof staffAuth>, media?: MediaStore, linkedOnly = false) {
  const tags = ['Catalogue administration']
  const security = staffSecurity
  const idParams = z.object({ slug })
  const taxonomyParams = z.object({ kind })
  const failure = errors(400, 401, 403, 404, 409, 413)
  const querySchema = z.strictObject({ after: slug.optional(), search: z.string().max(100).optional(), filter: adminFilters.optional() })
  const productResponse = productInput.extend({ id: uuid, revision: z.number().int() })
  const taxonomyResponse = taxonomyInput.extend({ id: uuid })
  const catalogRead = async (request: FastifyRequest<{ Querystring: z.infer<typeof querySchema> }>) => {
    await requireAdmin(auth, request)
    const { after, search, filter: choice } = request.query
    const term = search?.trim().toLowerCase()
    const missing = sql`jsonb_array_length(${products.gallery}) = 0 or exists (
      select 1 from skus s where s.product_id=${products.id} and s.active and not exists (
        select 1 from jsonb_array_elements(${products.gallery}) image
        where image->>'color' is null or image->>'color'=s.color
      )
    )`
    const incomplete = sql`(${missing} or btrim(${products.description})='' or btrim(${products.fabric})=''
      or btrim(${products.care})='' or btrim(${products.dispatch})=''
      or (btrim(${products.sizeGuide})='' and jsonb_array_length(${products.sizeChart})=0)
      or not exists(select 1 from skus s where s.product_id=${products.id} and s.active)
      or not exists(select 1 from categories c where c.id=${products.categoryId} and c.published)
      or not exists(select 1 from collections c where c.id=${products.collectionId} and c.published))`
    const noStock = sql`not exists (
      select 1 from skus s join stock_balances b on b.sku_id=s.id join stock_locations l on l.id=b.location_id
      where s.product_id=${products.id} and s.active and l.online and b.on_hand>b.reserved+b.allocated
    )`
    const condition = choice === 'missing-images' ? sql`(${missing})` : choice === 'incomplete' ? incomplete
      : choice === 'out-of-stock' ? noStock : undefined
    const filter = and(condition, after ? gt(products.slug, after) : undefined, term ? sql`
      (strpos(lower(${products.name} || ' ' || ${products.slug}), ${term}) > 0
       or exists(select 1 from ${skus} where ${skus.productId}=${products.id} and strpos(lower(${skus.code}), ${term}) > 0))` : undefined)
    const [items, cats, cols] = await Promise.all([
      db.transaction(tx => readAdminProducts(tx, undefined, filter, 51), { isolationLevel: 'repeatable read', accessMode: 'read only' }), db.select().from(categories).orderBy(categories.position), db.select().from(collections).orderBy(collections.position),
    ])
    return {
      products: items.slice(0, 50), next: items.length > 50 ? items[49].slug : null,
      categories: cats.map(row => ({ ...row, status: statusOf(row), detail: null })),
      collections: cols.map(row => ({ ...row, status: statusOf(row) })),
    }
  }

  app.get<{ Querystring: z.infer<typeof querySchema> }>('/staff/catalog', { schema: { tags, security, querystring: json(querySchema),
    response: { 200: json(z.object({ products: z.array(productResponse), next: slug.nullable(),
      categories: z.array(taxonomyResponse), collections: z.array(taxonomyResponse) })), ...failure } } }, catalogRead)

  app.get('/staff/catalog/audit', { schema: { tags, security } }, async request => {
    await requireAdmin(auth, request)
    return { items: await db.select().from(catalogAudit).orderBy(desc(catalogAudit.createdAt), desc(catalogAudit.id)).limit(50) }
  })

  for (const mode of ['create', 'update'] as const) {
    if (linkedOnly && mode === 'create') continue
    const method = mode === 'create' ? 'POST' : 'PUT'
    app.route<{ Body: ProductInput; Params: { slug: string } }>({
      method, url: '/staff/catalog/products' + (mode === 'update' ? '/:slug' : ''),
      bodyLimit: 256 * 1024,
      schema: { tags, security, body: json(productInput), response: { [mode === 'create' ? 201 : 200]: json(productResponse), ...failure }, ...(mode === 'update' ? { params: json(idParams) } : {}) },
      handler: async (request, reply) => {
        const actor = await requireAdmin(auth, request)
        try {
          const product = await db.transaction(async tx => {
            await serialiseWrite(tx)
            return saveProduct(tx, request.body, actor.id, mode, request.params?.slug, media, linkedOnly)
          })
          return reply.code(mode === 'create' ? 201 : 200).send(product)
        } catch (error) {
          throw translate(error)
        }
      },
    })
  }

  for (const mode of ['create', 'update'] as const) {
    const method = mode === 'create' ? 'POST' : 'PUT'
    app.route<{ Body: TaxonomyInput; Params: { kind: z.infer<typeof kind>; slug?: string } }>({
      method, url: '/staff/catalog/taxonomy/:kind' + (mode === 'update' ? '/:slug' : ''),
      schema: { tags, security, body: json(taxonomyInput), response: { [mode === 'create' ? 201 : 200]: json(taxonomyResponse), ...failure },
        params: json(mode === 'update' ? taxonomyParams.extend({ slug }) : taxonomyParams) },
      handler: async (request, reply) => {
        const actor = await requireAdmin(auth, request)
        const table = taxonomy[request.params.kind]
        const { status, detail, ...input } = request.body
        if (request.params.slug && request.params.slug !== input.slug) throw new HttpError(400, 'IMMUTABLE_SLUG', 'Existing URLs cannot be changed')
        if (detail && table === categories) throw new HttpError(400, 'UNSUPPORTED_DETAIL', 'Only collections have editorial images')
        const values = { ...input, ...flags(status), ...(table === collections ? { detail } : {}) }
        try {
          const row = await db.transaction(async tx => {
            await serialiseWrite(tx)
            if (detail) await verifyImage(tx, detail.image)
            const [before] = await tx.select().from(table).where(eq(table.slug, input.slug))
            if (mode === 'create' && before) throw new HttpError(409, 'DUPLICATE_ENTRY', 'This URL already exists')
            if (mode === 'update' && !before) throw new HttpError(404, 'TAXONOMY_NOT_FOUND', 'Entry was not found')
            const [after] = before
              ? await tx.update(table).set(values).where(eq(table.id, before.id)).returning()
              : await tx.insert(table).values(values).returning()
            if (linkedOnly && before) await tx.execute(sql`update ${table} set publish_with_listing=false where id=${after.id}`)
            await tx.insert(catalogAudit).values({ actorId: actor.id, entityId: after.id, action: request.params.kind + '.' + mode, before, after })
            return { ...after, status, detail }
          })
          return reply.code(mode === 'create' ? 201 : 200).send(row)
        } catch (error) {
          throw translate(error)
        }
      },
    })
  }

  app.get('/staff/catalog/export', { schema: { tags, security } }, async (request, reply) => {
    await requireAdmin(auth, request)
    const items = await db.transaction(tx => readAdminProducts(tx), { isolationLevel: 'repeatable read', accessMode: 'read only' })
    return reply.header('Content-Disposition', 'attachment; filename="ladies-collections-catalog.json"').send({
      format: 1, products: items.map(({ id: _, ...product }) => ({
        ...product, skus: product.skus.map(({ id: _id, ...sku }) => sku),
      })),
    })
  })

  if (linkedOnly) return // Pilot accepts only explicitly linked, counted merchandise.
  app.post<{ Body: z.infer<typeof bulkInput> }>('/staff/catalog/import', {
    bodyLimit: 2 * 1024 * 1024,
    schema: { tags, security, body: json(bulkInput) },
  }, async (request, reply) => {
    const actor = await requireAdmin(auth, request)
    const { dryRun, products: items } = request.body
    if (duplicates(items.map(item => item.slug))) throw new HttpError(409, 'DUPLICATE_PRODUCT', 'Each product URL can appear only once per import')
    const result: { row: number; slug: string; success: boolean; message: string }[] = []
    const rollback = new Error('Discard preview or invalid batch')
    try {
      await db.transaction(async tx => {
        await serialiseWrite(tx)
        for (const [index, item] of items.entries()) {
          try {
            await tx.transaction(savepoint => saveProduct(savepoint, item, actor.id, 'import', undefined, media))
            result.push({ row: index + 1, slug: item.slug, success: true, message: 'Validated' })
          } catch (error) {
            const known = translate(error)
            if (!(known instanceof HttpError)) throw known
            result.push({ row: index + 1, slug: item.slug, success: false, message: known.message })
          }
        }
        if (dryRun || result.some(row => !row.success)) throw rollback
      })
    } catch (error) {
      if (error !== rollback) throw error
    }
    const valid = result.every(row => row.success)
    return reply.code(dryRun || valid ? 200 : 409).send({ valid, applied: valid && !dryRun, rows: result })
  })
}
