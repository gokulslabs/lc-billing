import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { staffSecurity, type staffAuth } from '../auth/routes.js'
import { requireAdmin, serialiseWrite, translate } from '../catalog/admin.js'
import type { Database } from '../db/index.js'
import { json, uuid } from '../http.js'

const grant = z.strictObject({
  employee: uuid,
  permission: z.enum(['viewer', 'inventory']).nullable(),
})
const review = z.strictObject({
  q: z.string().max(100).default(''),
  after: uuid.optional(),
  issues: z.enum(['all', 'review']).default('review'),
})
const schema = { tags: ['Billing workspace'], security: staffSecurity }
export function workspaceRoutes(app: FastifyInstance, db: Database, auth: ReturnType<typeof staffAuth>) {
  app.get('/staff/billing/session', { schema }, (request) => auth.requireStaff(request))
  app.get('/staff/billing/team', { schema }, async (request) => {
    await requireAdmin(auth, request)
    return { items: (await db.execute(sql`select * from online_team order by full_name,id`)).rows }
  })
  app.put<{ Body: z.infer<typeof grant> }>(
    '/staff/billing/team',
    { schema: { ...schema, body: json(grant) } },
    async (request) => {
      const actor = await requireAdmin(auth, request)
      const { employee, permission } = request.body
      try {
        await db.transaction(async (tx) => {
          await serialiseWrite(tx)
          await tx.execute(sql`select set_online_access(${actor.id},${employee},${permission})`)
        })
        return { saved: true }
      } catch (error) {
        throw translate(error)
      }
    },
  )
  app.get('/staff/billing/dashboard', { schema }, async (request) => {
    await requireAdmin(auth, request)
    const {
      rows: [summary],
    } = await db.execute(sql`
      select count(*) as orders, count(*) filter(where status='pending_confirmation') as pending,
        count(*) filter(where inventory_state='allocated') as packing,
        coalesce(sum((snapshot->'totals'->>'totalPaise')::bigint)
          filter(where status in ('confirmed','processing')),0) as sales,
        (select count(*) from products where published) as published,
        (select count(*) from products where not published and not archived) as drafts,
        (select count(*) from aftercare_cases where status in ('requested','received')) as returns,
        (select count(*) from reconciliation where (on_hand,reserved,allocated)<>(physical,held,picked)) as mismatches
      from customer_orders`)
    return summary
  })
  app.get<{ Querystring: z.infer<typeof review> }>(
    '/staff/billing/review',
    { schema: { ...schema, querystring: json(review) } },
    async (request) => {
      await requireAdmin(auth, request)
      const { q, after, issues } = request.query
      const { rows } = await db.execute(sql`select * from shelf_review
      where id > ${after ?? '00000000-0000-0000-0000-000000000000'}::uuid
        and (${issues}='all' or reason <> 'Ready to map')
        and strpos(lower(code||' '||name||' '||inventory_no), lower(${q}))>0 order by id limit 51`)
      return { items: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null }
    },
  )
  app.get<{ Params: { id: string } }>(
    '/staff/billing/variants/:id',
    { schema: { ...schema, params: json(z.object({ id: uuid })) } },
    async (request) => {
      await auth.requireStaff(request)
      const { rows } =
        await db.execute(sql`select s.billing_id,s.barcode,p.code from shelf s join billing_catalog p on p.id=s.billing_id
      where s.sku_id=${request.params.id} order by s.barcode`)
      return { items: rows }
    },
  )
}
