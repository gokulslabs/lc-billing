import { currentSettings } from '../operations/settings.js'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { staffSecurity, type staffAuth } from '../auth/routes.js'
import type { Config } from '../config.js'
import type { customerRoutes } from '../customer/routes.js'
import type { Database } from '../db/index.js'
import { HttpError, errors, json, uuid } from '../http.js'
import { reference } from '../orders/contracts.js'
import { guestLookup, verifyGuestReceipt } from '../orders/guest.js'
import { fulfillmentView, pinCode, regionView, requestCommand, staffCommand, type RequestCommand, type StaffCommand } from './contracts.js'
import { serviceRegion } from './order-support.js'
import { packingPdf } from './packing.js'
import { fulfillmentCommand, ownerOrder, readFulfillment } from './service.js'

const tags = ['Fulfillment']
const params = json(z.object({ reference }))
const response = { 200: json(fulfillmentView), ...errors(400, 401, 403, 404, 429, 503) }
const commandResult = z.object({ shipmentId: uuid.nullable(), caseId: uuid.nullable(), replay: z.boolean() })
const commandResponse = json(commandResult)
const mutation = { 200: commandResponse, 201: commandResponse, ...errors(400, 401, 403, 404, 409, 429, 503) }
const customerSecurity = [{ customerSession: [] }]
const guest = { actor: 'guest' } as const
const guestRequest = guestLookup.extend({ request: requestCommand })
const post = (reply: FastifyReply, data: z.infer<typeof commandResult>) => reply.code(data.replay ? 200 : 201).send(data)

export function fulfillmentRoutes(app: FastifyInstance, db: Database, config: Config,
  customers: ReturnType<typeof customerRoutes>, staff: ReturnType<typeof staffAuth>) {
  const legacyPolicy = config.LC_FULFILLMENT_POLICY
  const staffActor = async (request: Parameters<typeof staff.requireStaff>[0]) => ({ actor: 'staff' as const, staffId: (await staff.requireStaff(request, true)).id })
  const customerActor = async (request: Parameters<typeof customers.requireCustomer>[0]) => ({ actor: 'customer' as const,
    customerId: (await customers.requireCustomer(request)).id })
  app.get<{ Querystring: { pin: string } }>('/delivery/serviceability', {
    schema: { tags, querystring: json(z.strictObject({ pin: pinCode })), response: {
      200: json(z.object({ serviceable: z.boolean(), region: regionView.nullable(), cod: z.boolean() })), ...errors(400),
    } },
  }, async request => {
    const { policies } = await currentSettings(db,config)
    const region = serviceRegion(policies.delivery ?? undefined, request.query.pin)
    const cod = !!policies.finance?.codEnabled && (region?.cod ?? !policies.delivery)
    return { serviceable: !!region || !policies.delivery, region: region ? { name: region.name, deliveryPaise: region.deliveryPaise, cod } : null, cod }
  })
  app.get<{ Params: { reference: string } }>('/staff/orders/:reference/fulfillment', { schema: { tags, params, security: staffSecurity, response } },
    async request => readFulfillment(db, request.params.reference, await staffActor(request), legacyPolicy, config.LC_ENABLE_EXCHANGE_CREDIT === '1'))
  app.post<{ Params: { reference: string }; Body: StaffCommand }>('/staff/orders/:reference/fulfillment', { schema: {
    tags, params, security: staffSecurity, body: json(staffCommand), response: mutation,
  } }, async (request, reply) => {
    const who = await staffActor(request)
    const body = staffCommand.safeParse(request.body)
    if (!body.success) throw new HttpError(400, 'INVALID_FULFILLMENT', 'Review the shipment details or quantities')
    return post(reply, await fulfillmentCommand(db, request.params.reference, who, legacyPolicy, body.data, config.LC_ENABLE_EXCHANGE_CREDIT === '1'))
  })
  app.get<{ Params: { reference: string; shipmentId: string; document: 'picking' | 'packing' } }>(
    '/staff/orders/:reference/fulfillment/:shipmentId/:document', { schema: { tags, security: staffSecurity,
      params: json(z.object({ reference, shipmentId: uuid, document: z.enum(['picking', 'packing']) })), response: {
        200: { description: 'Shipment document', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } },
        ...errors(400, 401, 403, 404),
      } } }, async (request, reply) => {
      const who = await staffActor(request)
      const { reference, shipmentId, document } = request.params
      const order = await ownerOrder(db, reference, who)
      const data = await readFulfillment(db, reference, who, legacyPolicy)
      const shipment = data.shipments.find(row => row.id === shipmentId)
      if (!shipment || shipment.status === 'cancelled') throw new HttpError(404, 'SHIPMENT_NOT_FOUND', 'Shipment was not found')
      const { business } = await currentSettings(db, config)
      const pdf = await packingPdf(reference, order.snapshot.address, shipment, document === 'picking', business)
      return reply.type('application/pdf').header('Content-Disposition', `attachment; filename="${reference}-${shipmentId}-${document}.pdf"`).send(pdf)
    })
  app.get<{ Params: { reference: string } }>('/customer/orders/:reference/fulfillment', { schema: { tags, params, security: customerSecurity, response } },
    async request => readFulfillment(db, request.params.reference, await customerActor(request), legacyPolicy))
  app.post<{ Params: { reference: string }; Body: RequestCommand }>('/customer/orders/:reference/aftercare', { schema: {
    tags, params, security: customerSecurity, body: json(requestCommand), response: mutation,
  } }, async (request, reply) => {
    const who = await customerActor(request)
    const body = requestCommand.safeParse(request.body)
    if (!body.success) throw new HttpError(400, 'INVALID_AFTERCARE', 'Provide a reason and the requested quantities')
    return post(reply, await fulfillmentCommand(db, request.params.reference, who, legacyPolicy, body.data))
  })
  app.post<{ Body: z.infer<typeof guestLookup> }>('/orders/guest/fulfillment', {
    config: { rateLimit: { max: 45, timeWindow: '1 minute' } }, schema: { tags, body: json(guestLookup), response },
  }, async request => {
    verifyGuestReceipt(config.LC_GUEST_ORDER_SECRET, request.body)
    return readFulfillment(db, request.body.reference, guest, legacyPolicy)
  })
  app.post<{ Body: z.infer<typeof guestRequest> }>('/orders/guest/aftercare', {
    config: { rateLimit: { max: 15, timeWindow: '1 minute' } }, schema: { tags, body: json(guestRequest), response: mutation },
  }, async (request, reply) => {
    verifyGuestReceipt(config.LC_GUEST_ORDER_SECRET, request.body)
    const body = requestCommand.safeParse(request.body.request)
    if (!body.success) throw new HttpError(400, 'INVALID_AFTERCARE', 'Provide a reason and the requested quantities')
    return post(reply, await fulfillmentCommand(db, request.body.reference, guest, legacyPolicy, body.data))
  })
}
