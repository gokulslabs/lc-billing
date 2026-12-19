import { z } from 'zod'
import { imageReference } from '../catalog/contracts.js'
import { policySchema as finance } from '../finance/contracts.js'
import { deliveryPolicy } from '../fulfillment/contracts.js'
import { dateTime, slug, uuid } from '../http.js'
import { policySchema as checkout } from '../orders/contracts.js'

const short = z.string().trim().max(160)
const copy = z.string().trim().max(2500)
const photo = z.strictObject({ image: imageReference, alt: short.min(3) })
const section = z.enum(['campaign', 'collections', 'arrivals', 'craft', 'bespoke', 'promotion'])
export const business = z.strictObject({ name: short.min(2), logo: photo.nullable(), email: z.email().or(z.literal('')),
  phone: short, description: copy.optional(), address: copy, hours: copy, instagram: z.url({ protocol: /^https$/ }).or(z.literal('')),
  facebook: z.url({ protocol: /^https$/ }).or(z.literal('')), privacy: copy, terms: copy, delivery: copy, returns: copy })
export const editorial = z.strictObject({ headline: short, subtitle: copy, announcement: short,
  campaign: photo.nullable(), campaignMobile: photo.nullable().optional(), promotion: z.strictObject({ headline: short.min(2), copy, image: photo.nullable(), collection: slug.or(z.literal('')) }).nullable().optional(),
  newArrivals: z.array(slug).max(12).optional(), featuredProducts: z.array(slug).max(12), featuredCollections: z.array(slug).max(12),
  sections: z.array(section).max(6).refine(items => new Set(items).size === items.length),
  related: z.array(z.strictObject({ product: slug, items: z.array(slug).max(8) })).max(40)
    .refine(rows => new Set(rows.map(row => row.product)).size === rows.length, 'Each product can have one recommendation rule'),
})
const schedule = z.strictObject({ days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  startHour: z.number().int().min(0).max(23), endHour: z.number().int().min(1).max(24),
  slotMinutes: z.union([z.literal(30), z.literal(60)]), leadDays: z.number().int().min(1).max(365),
}).refine(value => value.startHour < value.endHour, 'Closing hour must follow opening hour')
export const policies = z.strictObject({ checkout: checkout.nullable(), finance: finance.nullable(), delivery: deliveryPolicy.nullable(), fitting: schedule,
  cancellationHours: z.number().int().min(0).max(720).nullable() })
export const storefront = z.object({
  business, editorial, leadDays: z.number().int(), registrationEnabled: z.boolean(),
  shipping: z.object({
    feePaise: z.number().int().nullable(),
    freeAtPaise: z.number().int().nullable(),
  }).nullable().optional(),
  aftercare: z.object({ returnDays: z.number().int(), exchangeDays: z.number().int() }).nullable().optional(),
})
export const settings = z.object({ business, editorial, policies, intakeEnabled: z.boolean().optional(), revision: z.number().int().nonnegative() })
export type Settings = z.infer<typeof settings>
export type Storefront = z.infer<typeof storefront>
export const couponCode = z.string().regex(/^[A-Z0-9][A-Z0-9-]{2,31}$/)
export const coupon = z.strictObject({ id: uuid.optional(), code: couponCode, kind: z.enum(['fixed', 'percentage']),
  value: z.number().int().positive().max(2147483647), minimumPaise: z.number().int().nonnegative().max(2147483647),
  startsAt: dateTime, endsAt: dateTime, active: z.boolean(), limit: z.number().int().min(1).max(100000),
  products: z.array(slug).max(50), collections: z.array(slug).max(50),
}).refine(value => Date.parse(value.startsAt) < Date.parse(value.endsAt) && (value.kind === 'fixed' || value.value <= 10000), 'Check the dates and discount value')
export type Coupon = z.infer<typeof coupon>
export const measurement = z.number().positive().max(300).nullable()
const fittingPhone = z.string().regex(/^[+0-9 ()-]{8,24}$/).refine(value => {
  const digits = value.replace(/\D/g, '').length
  return digits >= 8 && digits <= 15 && !value.slice(1).includes('+')
}, 'Enter a valid contact phone')
const measurements = z.strictObject({ bust: measurement, waist: measurement, hip: measurement, length: measurement })
export const fittingRequest = z.strictObject({ occasion: short.min(3), date: z.iso.date(), name: short.min(2),
  phone: fittingPhone, requirements: copy.min(3), measurements })
export const fittingStatus = z.enum(['requested', 'confirmed', 'in_progress', 'ready', 'completed', 'cancelled'])
export const fittingUpdate = z.strictObject({ status: fittingStatus, slot: dateTime.nullable(), expectedDate: z.iso.date().nullable(),
  revision: z.number().int().nonnegative(), note: short.min(3) })
export const fittingView = fittingRequest.extend({ phone: z.string(), id: uuid, status: fittingStatus, slot: dateTime.nullable(), expectedDate: z.iso.date().nullable(),
  revision: z.number().int(), createdAt: dateTime, customerId: uuid.optional(), slotEnd: dateTime.nullable() })
export type Fitting = z.infer<typeof fittingView>
