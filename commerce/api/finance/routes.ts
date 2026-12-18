import { and, eq, isNull, type SQL } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { staffSecurity, type staffAuth } from '../auth/routes.js'
import { requireAdmin } from '../catalog/admin.js'
import type { Config } from '../config.js'
import type { customerRoutes } from '../customer/routes.js'
import type { Database } from '../db/index.js'
import { errors, HttpError, json, uuid } from '../http.js'
import { reference } from '../orders/contracts.js'
import { guestLookup, verifyGuestReceipt } from '../orders/guest.js'
import { orders } from '../orders/schema.js'
import { entryInput, reportRange, reportView, staffFinance, type EntryInput } from './contracts.js'
import { invoicePdf } from './invoice.js'
import { invoices } from './schema.js'
import { financeReport, invoiceNumber, issueInvoice, recordEntry, staffLedger } from './service.js'

export function financeRoutes(app: FastifyInstance, db: Database, config: Config,
  shopping: ReturnType<typeof customerRoutes>, auth: ReturnType<typeof staffAuth>) {
  type Params = { reference: string }
  const params = json(z.object({ reference }))
  const legacyPolicy = config.LC_FINANCE_POLICY
  const tags = ['Finance']
  const financialAdmin = (request: FastifyRequest) => requireAdmin(auth, request, 'Financial records require administrator access')
  const recordResponse = json(z.object({ id: uuid, replay: z.boolean() }))
  const invoiceResponse = json(z.object({ invoiceNumber: z.string(), replay: z.boolean() }))
  const pdfResponse = { 200: { description: 'Invoice PDF', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } },
    ...errors(400, 401, 403, 404, 429, 503) }

  app.get<{ Params: Params }>('/staff/orders/:reference/finance', {
    schema: { tags, security: staffSecurity, params, response: { 200: json(staffFinance), ...errors(401, 403, 404) } },
  }, async request => {
    await financialAdmin(request)
    return staffLedger(db, request.params.reference, legacyPolicy)
  })
  app.post<{ Params: Params; Body: EntryInput }>('/staff/orders/:reference/finance', {
    schema: { tags, security: staffSecurity, params, body: json(entryInput), response: { 200: recordResponse, 201: recordResponse, ...errors(400, 401, 403, 404, 409, 503) } },
  }, async (request, reply) => {
    const staff = await financialAdmin(request)
    const body = entryInput.safeParse(request.body)
    if (!body.success) throw new HttpError(400, 'INVALID_FINANCE_ENTRY', 'Provide a valid amount, reference and reason')
    const result = await recordEntry(db, request.params.reference, body.data, staff.id, legacyPolicy)
    return reply.code(result.replay ? 200 : 201).send(result)
  })
  app.post<{ Params: Params }>('/staff/orders/:reference/invoice', {
    schema: { tags, security: staffSecurity, params, response: { 200: invoiceResponse, 201: invoiceResponse, ...errors(401, 403, 404, 409, 503) } },
  }, async (request, reply) => {
    const staff = await financialAdmin(request)
    if (config.LC_CATALOG_ONLY === '1') throw new HttpError(503, 'INVOICE_UNAVAILABLE', 'Invoice issuance is paused')
    const result = await issueInvoice(db, request.params.reference, legacyPolicy?.invoice, staff.id, { prefix: config.LC_INVOICE_PREFIX ?? 'LC-STG', sample: config.LC_DEPLOYMENT_PROFILE !== 'production' })
    return reply.code(result.replay ? 200 : 201).send(result)
  })
  async function readInvoice(reply: FastifyReply, where: SQL | undefined) {
    const [row] = await db.select({ order: orders, invoice: invoices }).from(orders)
      .innerJoin(invoices, eq(invoices.orderId, orders.id)).where(where)
    if (!row) throw new HttpError(404, 'INVOICE_NOT_FOUND', 'No invoice is available for this order')
    const pdf = await invoicePdf(row.order, row.invoice)
    return reply.type('application/pdf').header('Content-Disposition', `attachment; filename="${invoiceNumber(row.invoice.number, row.invoice.prefix)}.pdf"`).send(pdf)
  }
  app.get<{ Params: Params }>('/staff/orders/:reference/invoice', {
    schema: { tags, security: staffSecurity, params, response: pdfResponse },
  }, async (request, reply) => {
    await financialAdmin(request)
    return readInvoice(reply, eq(orders.reference, request.params.reference))
  })
  app.get<{ Params: Params }>('/customer/orders/:reference/invoice', {
    schema: { tags, security: [{ customerSession: [] }], params, response: pdfResponse },
  }, async (request, reply) => {
    const customer = await shopping.requireCustomer(request)
    return readInvoice(reply, and(eq(orders.reference, request.params.reference), eq(orders.customerId, customer.id)))
  })
  app.post<{ Body: z.infer<typeof guestLookup> }>('/orders/guest/invoice', {
    config: { rateLimit: { max: 12, timeWindow: '1 minute' } },
    schema: { tags, body: json(guestLookup), response: pdfResponse },
  }, async (request, reply) => {
    verifyGuestReceipt(config.LC_GUEST_ORDER_SECRET, request.body)
    return readInvoice(reply, and(eq(orders.reference, request.body.reference), isNull(orders.customerId)))
  })
  app.get<{ Querystring: z.infer<typeof reportRange> }>('/staff/finance/report', {
    schema: { tags, security: staffSecurity, querystring: json(reportRange), response: { 200: json(reportView), ...errors(400, 401, 403) } },
  }, async request => {
    await financialAdmin(request)
    return financeReport(db, request.query.start, request.query.end)
  })
}
