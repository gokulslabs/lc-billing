import { z } from 'zod'
import { financialSummary, paymentMethod, paymentState, recordingMethod } from '../finance/contracts.js'
import { dateTime, uuid } from '../http.js'

export const policySchema = z.strictObject({
  deliveryPaise: z.number().int().min(0).max(1_000_000),
  freeDeliveryAtPaise: z.number().int().positive().max(100_000_000).nullable(),
  merchandiseTaxBps: z.number().int().min(0).max(10000),
  deliveryTaxBps: z.number().int().min(0).max(10000),
  quoteSeconds: z.number().int().min(1).max(3600),
  reservationSeconds: z.number().int().min(1).max(604800),
})
export type CheckoutPolicy = z.infer<typeof policySchema>
const text = (min: number, max: number) => z.string().min(min).max(max)
export const deliveryAddress = z.strictObject({
  recipientName: text(2, 100), phone: text(8, 24).regex(/^(?=(?:\D*\d){8,15}\D*$)\+?[0-9 ()-]+$/),
  addressLine1: text(3, 200), addressLine2: text(0, 200),
  city: text(2, 100), state: text(2, 100), pinCode: z.string().regex(/^[1-9][0-9]{5}$/),
})
export const destination = z.union([
  z.strictObject({ addressId: uuid }),
  z.strictObject({ address: deliveryAddress }),
])
export const quoteInput = z.strictObject({ destination, email: z.email().max(254).optional(), paymentMethod: paymentMethod.optional(), code: z.string().regex(/^[A-Z0-9][A-Z0-9-]{2,31}$/).optional(), cartReminder: z.boolean().optional() })
const paise = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const line = z.object({
  skuId: uuid, code: z.string(), slug: z.string(), collection: z.string().optional(), name: z.string(), color: z.string(),
  size: z.string(), quantity: z.number().int().min(1).max(99), unitPaise: paise, discountPaise: paise.optional(),
})
export const totals = z.object({
  merchandisePaise: paise, discountPaise: paise.optional(), deliveryPaise: paise, includedTaxPaise: paise, totalPaise: paise, currency: z.literal('INR'),
})
export const snapshot = z.object({
  lines: z.array(line), address: deliveryAddress.extend({ country: z.literal('IN') }),
  email: z.email(), promotion: z.object({ id: uuid, code: z.string(), kind: z.enum(['fixed','percentage']), value: paise, expiresAt: dateTime.optional() }).optional(),
  recordingMethods: z.array(recordingMethod).optional(),
  invoiceSeller: z.object({ name: z.string(), address: z.array(z.string()) }).nullable().optional(),
  aftercare: z.object({ returnDays: z.number().int(), exchangeDays: z.number().int(), cancellationHours: z.number().int().nullable() }).nullable().optional(), paymentMethod: paymentMethod.optional(), totals, tax: z.object({ merchandiseTaxBps: z.number().int(), deliveryTaxBps: z.number().int(), inclusive: z.literal(true) }),
})
export const status = z.enum(['pending_confirmation', 'confirmed', 'processing', 'cancelled', 'expired'])
export const reference = z.string().regex(/^LC-[A-F0-9]{16}$/)
export const event = z.object({
  status, by: z.enum(['customer', 'guest', 'staff', 'system']), at: dateTime, reason: z.string().nullable(),
})
export const orderSummary = z.object({
  reference, status, inventoryState: z.enum(['reserved', 'allocated', 'fulfilled', 'released']),
  paymentState, paymentMethod, finance: financialSummary, invoiceNumber: z.string().nullable(), invoiceSample: z.boolean().nullable(), creditPaise: paise, createdAt: dateTime, reservationExpiresAt: dateTime, totals,
})
export const orderDetail = orderSummary.extend({ snapshot, events: z.array(event) })
export const quoteView = z.object({ id: uuid, expiresAt: dateTime, snapshot })
export type DeliveryAddress = z.infer<typeof deliveryAddress>
export type Destination = z.infer<typeof destination>
export type Snapshot = z.infer<typeof snapshot>
export type OrderSummary = z.infer<typeof orderSummary>
export type OrderDetail = z.infer<typeof orderDetail>
export type QuoteView = z.infer<typeof quoteView>
