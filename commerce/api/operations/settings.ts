import { eq } from 'drizzle-orm'
import { customerRegistrationEnabled, type Config } from '../config.js'
import type { Database } from '../db/index.js'
import type { Settings, Storefront } from './contracts.js'
import { shopSettings } from './schema.js'

export const editableOperations = (config: Config) => config.LC_DEPLOYMENT_PROFILE === 'production' ||
  !process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT_NAME === 'staging'
export const canOpenIntake = (config: Config) =>
  config.LC_DEPLOYMENT_PROFILE !== 'production' || config.LC_ALLOW_LIVE_INTAKE === '1'
export function defaults(config: Config): Settings {
  return { revision: 0, intakeEnabled: config.LC_DEPLOYMENT_PROFILE !== 'production' && !!config.LC_CHECKOUT_POLICY, business: { name: 'Ladies Collections', logo: null, email: '', phone: '', address: '', hours: '', instagram: '', facebook: '', privacy: '', terms: '', delivery: '', returns: '' },
    editorial: { headline: '', subtitle: '', announcement: '', campaign: null, campaignMobile: null, promotion: null, newArrivals: [], featuredProducts: [], featuredCollections: [], related: [],
      sections: ['campaign', 'collections', 'arrivals', 'craft', 'bespoke'] },
    policies: { checkout: config.LC_CHECKOUT_POLICY ?? null, finance: config.LC_FINANCE_POLICY ?? null, delivery: config.LC_FULFILLMENT_POLICY ?? null,
      fitting: { days: [1, 2, 3, 4, 5, 6], startHour: 10, endHour: 17, slotMinutes: 60, leadDays: 35 }, cancellationHours: null },
  }
}
export async function currentSettings(db: Pick<Database,'select'>, config: Config): Promise<Settings> {
  if (!editableOperations(config)) return defaults(config)
  const [row] = await db.select().from(shopSettings).where(eq(shopSettings.id,1))
  return row ? { ...row.data, intakeEnabled: canOpenIntake(config) && (row.data.intakeEnabled ?? (config.LC_DEPLOYMENT_PROFILE !== 'production' && !!row.data.policies.checkout)), revision:row.revision } : defaults(config)
}
export async function publicSettings(db: Pick<Database,'select'>, config:Config): Promise<Storefront> {
  const {business, editorial, policies} = await currentSettings(db,config)
  const {checkout, delivery} = policies
  const fees = new Set(delivery?.regions.map(region => region.deliveryPaise) ?? [checkout?.deliveryPaise])
  return {
    business, editorial, leadDays: policies.fitting.leadDays, registrationEnabled: customerRegistrationEnabled(config),
    shipping: checkout ? {
      feePaise: fees.size === 1 ? [...fees][0] ?? null : null,
      freeAtPaise: checkout.freeDeliveryAtPaise,
    } : null,
    aftercare: delivery ? {returnDays: delivery.returnDays, exchangeDays: delivery.exchangeDays} : null,
  }
}
