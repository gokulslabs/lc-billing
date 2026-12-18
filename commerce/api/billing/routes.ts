import { workspaceRoutes } from './workspace.js'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { staffSecurity, type staffAuth } from '../auth/routes.js'
import { requireAdmin, saveProduct, serialiseWrite, translate } from '../catalog/admin.js'
import { bigintRange, productInput } from '../catalog/contracts.js'
import type { Database } from '../db/index.js'
import { HttpError, json, slug, uuid } from '../http.js'
import type { MediaStore } from '../media/storage.js'

const barcode = z.string().regex(/^IN[0-9]{7}$/)
const listing = z.strictObject({
  billingId: uuid,
  slug,
  category: slug,
  collection: slug,
  variants: z
    .array(
      z.strictObject({
        code: z.string().regex(/^[A-Z0-9][A-Z0-9-]{1,63}$/),
        color: z.string().min(1).max(120),
        size: z.string().min(1).max(120),
        hex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        pricePaise: bigintRange.optional(),
        labels: z.array(barcode).min(1).max(100),
      }),
    )
    .min(1)
    .max(60),
})
const count = z.strictObject({ billingId: uuid, skuId: uuid, barcode })
const search = z.strictObject({ q: z.string().max(100).optional(), after: uuid.optional() })
const scan = z.strictObject({ shipmentId: uuid, barcode })
const inspection = z.strictObject({
  caseId: uuid,
  barcode,
  disposition: z.enum(['sellable', 'damaged', 'non_sellable']),
})
const picks = z.strictObject({ reference: z.string().regex(/^LC-[0-9A-F]{16}$/) })
const schema = { tags: ['Billing shelf'], security: staffSecurity }
const conflict = (message: string) => new HttpError(409, 'PIECE_CONFLICT', message)

export function billingRoutes(
  app: FastifyInstance,
  db: Database,
  auth: ReturnType<typeof staffAuth>,
  media?: MediaStore,
) {
  workspaceRoutes(app, db, auth)
  app.get<{ Querystring: z.infer<typeof search> }>(
    '/staff/billing/products',
    {
      schema: { ...schema, querystring: json(search) },
    },
    async (request) => {
      await requireAdmin(auth, request)
      const { q = '', after } = request.query
      const { rows } = await db.execute(sql`
      select id,code,name,size_label,price_paise::integer,listing_id from billing_catalog
      where id > ${after ?? '00000000-0000-0000-0000-000000000000'}::uuid
      and strpos(lower(code || ' ' || name), lower(${q})) > 0 order by id limit 51`)
      return { items: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null }
    },
  )
  app.get<{ Params: { id: string } }>(
    '/staff/billing/products/:id/pieces',
    {
      schema: { ...schema, params: json(z.object({ id: uuid })) },
    },
    async (request) => {
      await requireAdmin(auth, request)
      const { rows } = await db.execute(sql`
      select id,inventory_no from eligible_pieces where product_id=${request.params.id}
      order by inventory_no limit 100`)
      return { items: rows }
    },
  )

  app.post<{ Body: z.infer<typeof listing> }>(
    '/staff/billing/listings',
    {
      schema: { ...schema, body: json(listing) },
      bodyLimit: 128 * 1024,
    },
    async (request, reply) => {
      const actor = await requireAdmin(auth, request)
      const input = request.body
      const labels = input.variants.flatMap((v) => v.labels)
      if (labels.length > 200 || new Set(labels).size !== labels.length)
        throw conflict('Scan up to 200 distinct pieces')
      try {
        const result = await db.transaction(async (tx) => {
          await serialiseWrite(tx)
          const {
            rows: [source],
          } = await tx.execute<{
            name: string
            listing_id: string | null
            price_paise: string
            size_label: string | null
          }>(sql`select * from billing_catalog where id=${input.billingId}`)
          if (!source) throw conflict('Choose a counted Billing product')
          if (source.listing_id) throw conflict('This Billing product already has a listing')
          if (source.size_label && input.variants.some((v) => v.size !== source.size_label))
            throw conflict('Check the Billing size')
          const parsed = productInput.safeParse({
            name: source.name,
            subtitle: source.name,
            slug: input.slug,
            category: input.category,
            collection: input.collection,
            status: 'draft',
            description: '',
            fabric: '',
            care: '',
            dispatch: '',
            sizeGuide: '',
            sizeChart: [],
            gallery: [],
            position: 0,
            skus: input.variants.map(({ labels, ...sku }) => ({
              ...sku,
              barcode: labels[0],
              pricePaise: sku.pricePaise ?? Number(source.price_paise),
              lowStockThreshold: 1,
              active: true,
            })),
          })
          if (!parsed.success)
            throw new HttpError(400, 'INVALID_PRODUCT', 'Check the name, variant and online price')
          const product = await saveProduct(tx, parsed.data, actor.id, 'create', undefined, media)
          await tx.execute(
            sql`insert into listings(product_id,billing_id) values(${product.id},${input.billingId})`,
          )
          for (const variant of input.variants) {
            const sku = product.skus.find((row) => row.code === variant.code)!
            for (const label of variant.labels) {
              await tx.execute(sql`select enroll_piece(${input.billingId},${sku.id},${label},${actor.id})`)
            }
          }
          return product
        })
        return reply.code(201).send(result)
      } catch (error) {
        throw translate(error)
      }
    },
  )

  app.post<{ Body: z.infer<typeof count> }>(
    '/staff/billing/pieces',
    {
      schema: { ...schema, body: json(count) },
    },
    async (request) => {
      const actor = await requireAdmin(auth, request)
      const { billingId, skuId, barcode } = request.body
      return db.transaction(async (tx) => {
        await serialiseWrite(tx)
        const {
          rows: [linked],
        } = await tx.execute(sql`select 1 from listings l join skus s on s.product_id=l.product_id
        where l.billing_id=${billingId} and s.id=${skuId}`)
        if (!linked) throw conflict('Check the listing and variant')
        const {
          rows: [previous],
        } = await tx.execute(sql`select item_id,sku_id from shelf where barcode=${barcode}`)
        if (previous && previous.sku_id !== skuId) throw conflict('This label belongs to another SKU')
        if (previous) return { itemId: previous.item_id }
        const {
          rows: [piece],
        } = await tx.execute(sql`select enroll_piece(${billingId},${skuId},${barcode},${actor.id}) as id`)
        return { itemId: piece.id }
      })
    },
  )

  app.get<{ Params: z.infer<typeof picks> }>(
    '/staff/billing/orders/:reference/pieces',
    {
      schema: { ...schema, params: json(picks) },
    },
    async (request) => {
      await auth.requireStaff(request, true)
      const { rows } = await db.execute(sql`
      select s.barcode,s.sku_id,c.state,c.shipment_id,c.scanned_at,c.case_id,c.disposition
      from claims c join customer_orders o on o.id=c.order_id join shelf s on s.item_id=c.item_id
      where o.reference=${request.params.reference} order by c.id`)
      return { items: rows }
    },
  )
  app.post<{ Body: z.infer<typeof scan> }>(
    '/staff/billing/scan',
    {
      schema: { ...schema, body: json(scan) },
    },
    async (request) => {
      const actor = await auth.requireStaff(request, true)
      const { barcode, shipmentId } = request.body
      return db.transaction(async (tx) => {
        await serialiseWrite(tx)
        const result = await tx.execute(sql`
        update claims c set scanned_at=coalesce(scanned_at,clock_timestamp()),scanned_by=coalesce(scanned_by,${actor.id})
        from shelf s, order_shipments p where c.item_id=s.item_id and s.barcode=${barcode}
          and p.id=c.shipment_id and p.id=${shipmentId} and p.status='draft' and c.state='allocated'`)
        if (!result.rowCount) throw conflict('Scan an allocated barcode for this draft parcel')
        return { scanned: true }
      })
    },
  )
  app.post<{ Body: z.infer<typeof inspection> }>(
    '/staff/billing/inspection',
    {
      schema: { ...schema, body: json(inspection) },
    },
    async (request) => {
      const actor = await auth.requireStaff(request, true)
      const { caseId, barcode, disposition } = request.body
      return db.transaction(async (tx) => {
        await serialiseWrite(tx)
        const result = await tx.execute(sql`
        update claims c set case_id=a.id,disposition=${disposition},inspected_by=${actor.id}
        from shelf s, aftercare_cases a, aftercare_stock part
        where s.barcode=${barcode} and c.item_id=s.item_id and c.state='dispatched'
          and a.id=${caseId} and a.status='received' and c.shipment_id=a.shipment_id
          and part.case_id=a.id and part.sku_id=s.sku_id and (c.case_id=a.id or (c.case_id is null and
            (select count(*) from claims x join shelf y on y.item_id=x.item_id where x.case_id=a.id and y.sku_id=s.sku_id)<part.quantity))`)
        if (!result.rowCount) throw conflict('Check the received case, quantity and dispatched barcode')
        return { scanned: true }
      })
    },
  )
}
