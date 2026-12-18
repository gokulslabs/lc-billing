import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Database } from '../db/index.js'
import { HttpError, slug } from '../http.js'

const multi = (value: z.ZodString) => z.union([value, z.array(value).min(1).max(32)]).optional()
const label = z.string().min(1).max(120)
const bands = {
  'under-10000': sql`coalesce(s.sale_paise,s.price_paise) < 1000000`,
  '10000-20000': sql`coalesce(s.sale_paise,s.price_paise) between 1000000 and 1999999`,
  '20000-30000': sql`coalesce(s.sale_paise,s.price_paise) between 2000000 and 2999999`,
  'over-30000': sql`coalesce(s.sale_paise,s.price_paise) >= 3000000`,
}
export const listQuery = z.strictObject({
  view: z.literal('listing').optional(), collection: slug.optional(), category: multi(slug),
  after: slug.optional(), cursor: z.string().max(1500).optional(), q: z.string().max(160).optional(),
  sort: z.enum(['featured','new','low','high']).optional(), size: multi(label), color: multi(label),
  price: multi(z.string().regex(/^(under-10000|10000-20000|20000-30000|over-30000)$/)),
  available: z.literal('1').optional(), include: multi(slug),
})
const values = (v?: string|string[]) => v === undefined ? [] : Array.isArray(v) ? v : [v]
const cursorSchema = z.tuple([z.string().regex(/^-?\d{1,18}$/), z.string().max(120), slug])
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]
const visible = sql`from products p join collections c on c.id=p.collection_id
  left join categories k on k.id=p.category_id
  where p.published and c.published and (k.id is null or k.published)`

export async function facets(db: Database, collection?: string) {
  const result = await db.execute<{size:string; color:string; hex:string}>(sql`
    select s.size,s.color,min(s.hex) hex from skus s where s.active and s.product_id in
    (select p.id ${visible} ${collection ? sql`and c.slug=${collection}` : sql.empty()})
    group by s.size,s.color order by s.color`)
  return { sizes: [...new Set(result.rows.map(s => s.size))],
    colors: [...new Map(result.rows.map(({color,hex}) => [color,{color,hex}])).values()] }
}

// Seek on the exact sort tuple. Keep the PostgreSQL microsecond timestamp as
// text in the cursor, since converting through a JS Date would lose ties.
export async function browse(tx: Transaction, query: z.infer<typeof listQuery>) {
  const sort = query.sort ?? 'featured'
  const prices = values(query.price).map(key => bands[key as keyof typeof bands])
  const filter = [
    sql`s.active`,
    ...(query.size ? [sql`s.size in ${values(query.size)}`] : []),
    ...(query.color ? [sql`s.color in ${values(query.color)}`] : []),
    ...(prices.length ? [sql`(${sql.join(prices,sql` or `)})`] : []),
    ...(query.available ? [sql`exists (select 1 from stock_balances b join stock_locations l on l.id=b.location_id
      where b.sku_id=s.id and l.online and b.on_hand>b.reserved+b.allocated)`] : []),
  ]
  const variants = sql`from skus s where s.product_id=p.id and ${sql.join(filter,sql` and `)}`
  const constraints = [sql`exists (select 1 ${variants})`]
  if (query.category) constraints.push(sql`coalesce(k.slug,c.slug) in ${values(query.category)}`)
  if (query.collection) constraints.push(sql`c.slug=${query.collection}`)
  if (query.include) constraints.push(sql`p.slug in ${values(query.include)}`)
  const terms = query.q?.toLowerCase().split(/\s+/).filter(Boolean) ?? []
  if (terms.length > 20) throw new HttpError(400,'INVALID_SEARCH','Please use fewer search terms.')
  for (const term of terms) {
    constraints.push(sql`(strpos(lower(concat_ws(' ',p.name,k.slug,c.slug,p.subtitle,p.description,p.fabric)),${term})>0
      or exists(select 1 from skus x where x.product_id=p.id and x.active
        and strpos(lower(x.color || ' ' || x.code),${term})>0))`)
  }
  const rank = sort === 'featured' ? sql`p.position`
    : sort === 'new' ? sql`-((extract(epoch from p.created_at)*1000000)::bigint)`
    : sql`(select min(coalesce(s.sale_paise,s.price_paise)) ${variants}) * ${sort === 'low' ? 1 : -1}::int`
  const name = sort === 'featured' ? sql`p.name` : sql`''::text`
  const source = sql`${visible} and ${sql.join(constraints,sql` and `)}`
  let seek = sql.empty()
  if (query.cursor) {
    try {
      const [key,title,id] = cursorSchema.parse(JSON.parse(Buffer.from(query.cursor,'base64url').toString()))
      seek = sql`and (${rank},${name},p.slug) > (${key}::bigint,${title},${id})`
    } catch { throw new HttpError(400,'BAD_CURSOR','Refresh the collection.') }
  }
  const limit = query.include ? 32 : 24
  const { rows } = await tx.execute<{slug:string; rank:string|number; title:string}>(sql`
    select p.slug,${rank} as rank,${name} as title ${source} ${seek}
    order by rank,title,p.slug limit ${limit + 1}`)
  const last = rows[limit-1]
  const next = rows.length > limit ? Buffer.from(JSON.stringify([String(last.rank),last.title,last.slug])).toString('base64url') : null
  const total = query.cursor ? undefined : !next ? rows.length
    : (await tx.execute<{n:number}>(sql`select count(*)::int n ${source}`)).rows[0].n
  return { ids: rows.slice(0,limit).map(row=>row.slug), next, total }
}
