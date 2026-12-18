import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { HttpError } from '../http.js'
import { reference } from './contracts.js'

export const guestLookup = z.strictObject({ reference, code: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
export const guestReceiptCode = (secret: string, ref: string) => createHmac('sha256', secret).update('guest-order:' + ref).digest('base64url')

export function verifyGuestReceipt(secret: string | undefined, receipt: z.infer<typeof guestLookup>) {
  if (!secret) throw new HttpError(503, 'GUEST_LOOKUP_CLOSED', 'Guest order lookup is currently unavailable')
  if (!timingSafeEqual(Buffer.from(guestReceiptCode(secret, receipt.reference)), Buffer.from(receipt.code))) {
    throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order was not found')
  }
}
