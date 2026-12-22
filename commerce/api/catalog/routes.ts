import { browse, facets, listQuery } from './browse.js'
import { and, asc, eq, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/index.js'
import type { Config } from '../config.js'
import { errors, HttpError, json, slug, uuid, dateTime } from '../http.js'
import { currentSettings } from '../operations/settings.js'
import { stockBalances, stockLocations } from '../inventory/schema.js'
import { detailSchema, galleryImage, guideRow, type PublicProduct } from './contracts.js'
import { categories, collections, products, skus } from './schema.js'

const taxonomy = z.object({ slug, name: z.string(), description: z.string(), position: z.number().int(), detail: detailSchema.nullable() })
const detail = z.object({
  slug, category: slug, collection: slug, name: z.string(), subtitle: z.string(), description: z.string(),
  fabric: z.string(), care: z.string(), dispatch: z.string(), sizeGuide: z.string(),
  sizeChart: z.array(guideRow), gallery: z.array(galleryImage), position: z.number().int(), createdAt: dateTime,
  skus: z.array(z.object({
    id: uuid, code: z.string(), color: z.string(), hex: z.string(), size: z.string(),
    pricePaise: z.number().int().nonnegative(), regularPaise: z.number().int().nonnegative().optional(), currency: z.literal('INR'), available: z.boolean(),
  })),
})
const listing = detail.omit({ care: true, dispatch: true, sizeGuide: true, sizeChart: true })
export const productVisible = and(eq(products.published, true), eq(collections.published, true), or(isNull(categories.id), eq(categories.published, true)))

export async function readProducts(db: Database, filter: SQL | undefined, limit: number): Promise<PublicProduct[]> {
  return db.transaction(tx => hydrate(tx, filter, limit), { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

type Reader = Pick<Database, 'select'>
async function hydrate(tx: Reader, filter: SQL | undefined, limit: number): Promise<PublicProduct[]> {
    const found = await tx.select({ row: products, collection: collections.slug, category: categories.slug })
      .from(products).innerJoin(collections, eq(products.collectionId, collections.id))
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .where(and(productVisible, filter)).orderBy(asc(products.slug)).limit(limit)
    if (!found.length) return []
    const variants = await tx.select({
      id: skus.id, productId: skus.productId, code: skus.code, color: skus.color, hex: skus.hex, size: skus.size, pricePaise: sql<number>`coalesce(${skus.salePaise},${skus.pricePaise})`, regular: skus.pricePaise,
      available: sql<boolean>`exists (
        select 1 from ${stockBalances} b join ${stockLocations} l on l.id = b.location_id
        where b.sku_id = "skus"."id" and l.online and b.on_hand > b.reserved + b.allocated
      )`,
    }).from(skus).where(and(eq(skus.active, true), inArray(skus.productId, found.map(({ row }) => row.id)))).orderBy(asc(skus.code))
    return found.map(({ row, collection, category }) => ({
      slug: row.slug, name: row.name, description: row.description, subtitle: row.subtitle, fabric: row.fabric,
      care: row.care, dispatch: row.dispatch, sizeGuide: row.sizeGuide, sizeChart: row.sizeChart, gallery: row.gallery,
      position: row.position, createdAt: row.createdAt.toISOString(), category: category ?? collection, collection,
      skus: variants.filter(sku => sku.productId === row.id)
        .map(({ productId: _, regular, ...sku }) => ({ ...sku, ...(regular > sku.pricePaise ? { regularPaise: regular } : {}), currency: 'INR' as const })),
    }))
}

export function catalogRoutes(app: FastifyInstance, db: Database, config: Config) {
  const tags = ['Catalogue']
  for (const [path, table] of [['/collections', collections], ['/categories', categories]] as const) {
    app.get(path, { schema: { tags, response: { 200: json(z.object({ items: z.array(taxonomy) })), ...errors() } } }, async () => {
      const items = await db.select().from(table).where(eq(table.published, true)).orderBy(asc(table.position), asc(table.slug))
      return { items: items.map(row => ({ ...row, detail: 'detail' in row ? row.detail : null })) }
    })
  }

  app.get<{ Querystring: { collection?: string } }>('/catalog/facets', {
    schema: { tags, querystring: json(z.strictObject({ collection: slug.optional() })), response: {
      200: json(z.object({ sizes: z.array(z.string()), colors: z.array(z.object({color:z.string(),hex:z.string()})) })), ...errors(400),
    } },
  }, request => facets(db,request.query.collection))

  app.get<{ Querystring: z.infer<typeof listQuery> }>('/products', {
    schema: { tags, querystring: json(listQuery), response: { 200: json(z.object({ items: z.array(z.union([detail, listing])), next: z.string().nullable(), total: z.number().int().optional() })), ...errors(400) } },
  }, async request => {
    const { collection, category, after, view } = request.query
    const enhanced = Object.keys(request.query).some(key => !['view','category','collection','after'].includes(key)) || Array.isArray(category)
    if (enhanced) {
      if (after) throw new HttpError(400, 'INVALID_CURSOR', 'Use the listing cursor for sorted results.')
      return db.transaction(async tx => {
        const { ids, next, total } = await browse(tx, request.query)
        const cards = ids.length ? await hydrate(tx, inArray(products.slug, ids), ids.length) : []
        const items = ids.map(id => cards.find(row => row.slug === id)!)
          .map(({ care: _care, dispatch: _dispatch, sizeGuide: _guide, sizeChart: _chart, ...card }) => card)
        return { items, next, total }
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    }
    const page = await readProducts(db, and(
      collection ? eq(collections.slug, collection) : undefined,
      typeof category === 'string' ? eq(categories.slug, category) : undefined,
      after ? gt(products.slug, after) : undefined,
    ), 51)
    const items = page.slice(0, 50)
    return { items: view === 'listing'
      ? items.map(({ care: _care, dispatch: _dispatch, sizeGuide: _guide, sizeChart: _chart, ...card }) => card)
      : items, next: page.length > 50 ? page[49].slug : null }
  })

  app.get<{ Params: { slug: string } }>('/products/:slug', {
    schema: { tags, params: json(z.object({ slug })), response: { 200: json(detail), ...errors(400, 404) } },
  }, async request => {
    const [product] = await readProducts(db, eq(products.slug, request.params.slug), 1)
    if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product was not found')
    return product
  })

  app.get<{ Params: { slug: string } }>('/products/:slug/recommendations', {
    schema: { tags, params: json(z.object({ slug })), response: {
      200: json(z.object({ related: z.array(listing), upgrades: z.array(listing) })), ...errors(400, 404),
    } },
  }, async request => {
    const [source] = await readProducts(db, eq(products.slug, request.params.slug), 1)
    if (!source) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product was not found')
    if (!source.skus.length) return { related: [], upgrades: [] }
    const sourcePrice = Math.min(...source.skus.map(item => item.pricePaise))
    const sourceCategory = source.category
    const sourceCollection = source.collection
    const manual = (await currentSettings(db, config)).editorial.related
      .find(row => row.product === source.slug)?.items ?? []
    const { rows: ranked } = await db.execute<{ slug: string; category: string; collection: string; price: number }>(sql`
      with available as (
        select p.slug, coalesce(k.slug,c.slug) as category, c.slug as collection,
          min(coalesce(s.sale_paise,s.price_paise))::int as price, p.position
        from products p join collections c on c.id=p.collection_id
        left join categories k on k.id=p.category_id
        join skus s on s.product_id=p.id and s.active
        where p.published and c.published and (k.id is null or k.published)
          and p.slug <> ${source.slug}
          and exists (select 1 from stock_balances b join stock_locations l on l.id=b.location_id
            where b.sku_id=s.id and l.online and b.on_hand>b.reserved+b.allocated)
        group by p.id,k.slug,c.slug
      )
      select slug,category,collection,price from available
      order by case when category=${sourceCategory} then 0 when collection=${sourceCollection} then 1 else 2 end,
        abs(price-${sourcePrice}),position,slug limit 24
    `)
    const { rows: premium } = await db.execute<{ slug: string }>(sql`
      select p.slug from products p join collections c on c.id=p.collection_id
        left join categories k on k.id=p.category_id
        join skus s on s.product_id=p.id and s.active
      where p.published and c.published and (k.id is null or k.published)
        and p.slug <> ${source.slug} and coalesce(k.slug,c.slug)=${sourceCategory}
        and exists (select 1 from stock_balances b join stock_locations l on l.id=b.location_id
          where b.sku_id=s.id and l.online and b.on_hand>b.reserved+b.allocated)
      group by p.id
      having min(coalesce(s.sale_paise,s.price_paise)) > ${sourcePrice}
      order by min(coalesce(s.sale_paise,s.price_paise)),p.slug limit 8
    `)
    const order = [...new Set([...manual, ...ranked.map(row => row.slug), ...premium.map(row => row.slug)])]
      .filter(item => item !== source.slug)
    const rows = order.length ? await readProducts(db, inArray(products.slug, order), order.length) : []
    const usable = new Map(rows.filter(row => row.gallery.length && row.skus.some(item => item.available))
      .map(row => [row.slug, row]))
    const curated = [...new Set(manual)].filter(id => usable.has(id)).slice(0, 4)
    const upgradeIds = premium.map(row => row.slug).filter(id => usable.has(id) && !curated.includes(id)).slice(0, 2)
    const relatedIds = [...curated, ...order.filter(id => usable.has(id) && !curated.includes(id) && !upgradeIds.includes(id))].slice(0, 4)
    const card = (id: string) => {
      const { care: _care, dispatch: _dispatch, sizeGuide: _guide, sizeChart: _chart, ...product } = usable.get(id)!
      return { ...product, skus: product.skus.filter(item => item.available) }
    }
    return { related: relatedIds.map(card), upgrades: upgradeIds.map(card) }
  })
}
