import { z } from 'zod'
import { dateTime, uuid } from '../http.js'

export const paymentMethod = z.enum(['manual', 'cod'])
export const recordingMethod = z.enum(['cash', 'bank_transfer', 'other'])
export const paise = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
export const policySchema = z.strictObject({
  codEnabled: z.boolean(),
  recordingMethods: z.array(recordingMethod).min(1).max(3).refine(methods => new Set(methods).size === methods.length),
  invoice: z.strictObject({ name: z.string().trim().min(2).max(120), address: z.array(z.string().trim().min(2).max(120)).min(1).max(4) }).nullable(),
})
const entryReason = z.string().trim().min(3).max(300)
const moneyEntry = z.strictObject({
  kind: z.enum(['payment', 'refund']), operationId: uuid, amountPaise: paise.positive(), method: recordingMethod,
  recordReference: z.string().regex(/^[A-Z0-9][A-Z0-9._/-]{2,79}$/), reason: entryReason,
})
export const entryInput = z.discriminatedUnion('kind', [moneyEntry,
  z.strictObject({ kind: z.literal('reversal'), operationId: uuid, reversesId: uuid, reason: entryReason }),
])
export type EntryInput = z.infer<typeof entryInput>
export const financialSummary = z.object({
  collectedPaise: paise, refundedPaise: paise, netPaise: paise, outstandingPaise: paise, refundDuePaise: paise,
})
export const paymentState = z.enum(['unpaid', 'partially_paid', 'paid', 'partially_refunded', 'refunded'])
export const entryView = z.object({
  id: uuid, operationId: uuid, kind: z.enum(['payment', 'refund', 'reversal']),
  method: recordingMethod.nullable(), recordReference: z.string().nullable(), reversesId: uuid.nullable(),
  reason: z.string(), staffId: uuid, staffEmail: z.string(), amountPaise: paise, recordedAt: dateTime,
})
export const staffFinance = z.object({
  entries: z.array(entryView), methods: z.array(recordingMethod), invoiceEnabled: z.boolean(),
})
export const reportRange = z.strictObject({ start: z.iso.date(), end: z.iso.date() })
export const reportView = z.object({
  ...reportRange.shape, salesCount: z.number().int().nonnegative(), salesPaise: paise,
  collectionsPaise: z.number().int(), refundsPaise: z.number().int(),
  outstandingPaise: paise, refundDuePaise: paise,
})
export type FinanceReport = z.infer<typeof reportView>
export type StaffFinance = z.infer<typeof staffFinance>
