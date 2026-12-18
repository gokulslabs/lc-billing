import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type { Transaction } from '../customer/routes.js'
import type { DeliveryPolicy } from './contracts.js'
import { aftercareCases, fulfillmentEvents, shipments } from './schema.js'

export function serviceRegion(policy: DeliveryPolicy | undefined, pin: string) {
  if (!policy || policy.excludedPins.includes(pin)) return undefined
  let length = 0
  let match: DeliveryPolicy['regions'][number] | undefined
  for (const region of policy.regions) for (const prefix of region.prefixes) {
    if (prefix.length > length && pin.startsWith(prefix)) { length = prefix.length; match = region }
  }
  return match
}

export async function closeOrderFulfillment(tx: Transaction, orderId: string, staffId?: string) {
  const drafts = await tx.update(shipments).set({ status: 'cancelled' }).where(and(eq(shipments.orderId, orderId),
    eq(shipments.status, 'draft'))).returning({ id: shipments.id })
  const requests = await tx.update(aftercareCases).set({ status: 'rejected' }).where(and(eq(aftercareCases.orderId, orderId),
    eq(aftercareCases.status, 'requested'), eq(aftercareCases.kind, 'cancellation'))).returning({ id: aftercareCases.id })
  // Expiry can close a customer request without a staff actor. The order event already records that expiry.
  if (!staffId) return
  const base = { orderId, actor: 'staff' as const, staffId, request: {}, note: 'Order cancelled' }
  const events = [...drafts.map(({ id }) => ({ ...base, action: 'cancel_shipment', shipmentId: id, operationId: randomUUID() })),
    ...requests.map(({ id }) => ({ ...base, action: 'close_case', caseId: id, operationId: randomUUID() }))]
  if (events.length) await tx.insert(fulfillmentEvents).values(events)
}
