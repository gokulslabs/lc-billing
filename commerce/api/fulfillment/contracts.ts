import { z } from 'zod'
import { dateTime, uuid } from '../http.js'

export const pinCode = z.string().regex(/^[1-9][0-9]{5}$/)
const prefix = z.string().regex(/^[1-9][0-9]{0,5}$/)
const deliveryFields = {
  regions: z.array(z.strictObject({ name: z.string().trim().min(2).max(80), prefixes: z.array(prefix).min(1).max(250),
    deliveryPaise: z.number().int().min(0).max(1_000_000), cod: z.boolean() })).min(1).max(50),
  excludedPins: z.array(pinCode).max(1000),
  returnDays: z.number().int().min(0).max(90), exchangeDays: z.number().int().min(0).max(90),
}
const uniquePrefixes = (policy: { regions: { prefixes: string[] }[] }) => {
  const prefixes = policy.regions.flatMap(region => region.prefixes)
  return new Set(prefixes).size === prefixes.length
}
export const deliveryPolicy = z.strictObject(deliveryFields).refine(uniquePrefixes, 'PIN prefixes must be unique')
export const deliveryConfig = z.strictObject({ ...deliveryFields, excludedPins: deliveryFields.excludedPins.default([]) })
  .refine(uniquePrefixes, 'PIN prefixes must be unique')

export const shipmentStatus = z.enum(['draft', 'dispatched', 'delivered', 'failed', 'returning', 'returned', 'cancelled'])
export const caseKind = z.enum(['cancellation', 'return', 'exchange', 'rto'])
export const caseStatus = z.enum(['requested', 'approved', 'received', 'inspected', 'rejected'])
const reason = z.string().trim().min(3).max(300)
const quantity = z.number().int().min(1).max(4950)
const nonnegative = z.number().int().min(0).max(4950)
const selection = z.array(z.strictObject({ skuId: uuid, quantity })).min(1).max(50)
const operation = { operationId: uuid }
const courier = z.string().trim().min(2).max(80)
const trackingNumber = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 /.-]{2,79}$/)
export const requestCommand = z.strictObject({ ...operation, kind: z.enum(['cancellation', 'return', 'exchange']),
  shipmentId: uuid.optional(), reason, items: selection })
export const staffCommand = z.discriminatedUnion('action', [
  z.strictObject({ ...operation, action: z.literal('create_shipment'), courier, trackingNumber, items: selection, exchangeId: uuid.optional() }),
  z.strictObject({ ...operation, action: z.literal('edit_shipment'), shipmentId: uuid, courier, trackingNumber }),
  z.strictObject({ ...operation, action: z.enum(['dispatch', 'deliver', 'fail', 'retry_delivery', 'start_rto', 'receive_rto', 'cancel_shipment']),
    shipmentId: uuid, reason: reason.optional() }),
  z.strictObject({ ...operation, action: z.enum(['approve_case', 'reject_case', 'receive_case', 'resolve_exchange_credit']), caseId: uuid, reason }),
  z.strictObject({ ...operation, action: z.literal('inspect_case'), caseId: uuid, reason,
    items: z.array(z.strictObject({ skuId: uuid, locationId: uuid.optional(), sellable: nonnegative, damaged: nonnegative, nonSellable: nonnegative })).min(1).max(50) }),
])
export type StaffCommand = z.infer<typeof staffCommand>
export type RequestCommand = z.infer<typeof requestCommand>
export type Selection = z.infer<typeof selection>
export type DeliveryPolicy = z.infer<typeof deliveryPolicy>
export const regionView = z.object({ name: z.string(), deliveryPaise: z.number().int(), cod: z.boolean() })
const paise = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const piece = z.object({ skuId: uuid, code: z.string(), name: z.string(), color: z.string(), size: z.string() })
const shipmentLine = piece.extend({ quantity, unitPaise: paise, returnable: nonnegative, location: z.string().optional(), locationId: uuid.optional() })
export const fulfillmentView = z.object({
  enabled: z.boolean(), exchangeCreditEnabled: z.boolean().optional(), receivingLocations: z.array(z.object({ id: uuid, name: z.string() })).optional(), returnDays: nonnegative, exchangeDays: nonnegative,
  cancellationItems: z.array(piece.extend({ quantity: nonnegative, pickable: nonnegative, dispatched: nonnegative, cancelled: nonnegative })),
  shipments: z.array(z.object({ id: uuid, exchangeId: uuid.nullable(), status: shipmentStatus, courier: z.string(),
    trackingNumber: z.string(), createdAt: dateTime, dispatchedAt: dateTime.nullable(), deliveredAt: dateTime.nullable(),
    lines: z.array(shipmentLine) })),
  cases: z.array(z.object({ id: uuid, kind: caseKind, status: caseStatus, shipmentId: uuid.nullable(), reason: z.string(),
    createdAt: dateTime, creditPaise: paise, exchangeCredited: z.boolean().optional(), replacementValuePaise: paise, lines: z.array(piece.extend({ quantity, sellable: nonnegative,
      damaged: nonnegative, nonSellable: nonnegative })) })),
  events: z.array(z.object({ id: z.number().int(), action: z.string(), shipmentId: uuid.nullable(), caseId: uuid.nullable(),
    at: dateTime, actor: z.enum(['staff', 'customer', 'guest']), staffId: uuid.nullable().optional(), note: z.string().nullable().optional() })),
})
export type FulfillmentView = z.infer<typeof fulfillmentView>
