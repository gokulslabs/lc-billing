import { z } from 'zod'
import { policySchema as financePolicySchema } from './finance/contracts.js'
import { deliveryConfig } from './fulfillment/contracts.js'
import { policySchema } from './orders/contracts.js'

const databaseUrl = z.url({ protocol: /^postgres(ql)?$/ })
const origin = z.url({ protocol: /^https?$/ }).refine(value => {
  const url = new URL(value)
  return value === url.origin && (url.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname))
}, 'Use an HTTPS origin or a loopback HTTP origin without a path')

export const environment = z.object({
  DATABASE_URL: databaseUrl,
  RAILWAY_ENVIRONMENT_NAME: z.string().optional(),
  LC_DEPLOYMENT_PROFILE: z.enum(['development', 'production']).default('development'),
  LC_CATALOG_ONLY: z.enum(['0', '1']).default('0'),
  LC_ALLOW_LIVE_INTAKE: z.enum(['0', '1']).default('0'),
  LC_ALLOW_CUSTOMER_REGISTRATION: z.enum(['0', '1']).default('0'),
  LC_INVOICE_PREFIX: z.string().regex(/^[A-Z0-9][A-Z0-9-]{1,14}$/).optional(),
  LC_CHECKOUT_POLICY: z.string().transform((value, ctx) => {
    try { return policySchema.parse(JSON.parse(value)) }
    catch { ctx.addIssue({ code: 'custom', message: 'Invalid checkout policy JSON' }); return z.NEVER }
  }).optional(),
  LC_FINANCE_POLICY: z.string().transform((value, ctx) => {
    try { return financePolicySchema.parse(JSON.parse(value)) }
    catch { ctx.addIssue({ code: 'custom', message: 'Invalid finance policy JSON' }); return z.NEVER }
  }).optional(),
  LC_FULFILLMENT_POLICY: z.string().transform((value, ctx) => {
    try { return deliveryConfig.parse(JSON.parse(value)) }
    catch { ctx.addIssue({ code: 'custom', message: 'Invalid fulfillment policy JSON' }); return z.NEVER }
  }).optional(),
  LC_ENABLE_EXCHANGE_CREDIT: z.enum(['0', '1']).default('0'),
  LC_ENABLE_CUSTOMER_CLOSURE: z.enum(['0', '1']).default('0'),
  LC_STAFF_MFA_KEY: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  LC_GUEST_ORDER_SECRET: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  MEDIA_DIR: z.string().min(1).optional(),
  PUBLIC_ORIGIN: origin,
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(3).default(0),
  SERVE_STOREFRONT: z.enum(['0', '1']).default('0'),
  LC_ENABLE_FIXTURES: z.enum(['0', '1']).default('0'),
}).superRefine((env, ctx) => {
  const production = env.LC_DEPLOYMENT_PROFILE === 'production'
  const railway = env.RAILWAY_ENVIRONMENT_NAME
  if (railway?.trim().toLowerCase() === 'production' && !production) {
    ctx.addIssue({ code: 'custom', path: ['LC_DEPLOYMENT_PROFILE'], message: 'Railway production requires the explicit production application profile' })
  }
  if (production && (railway && railway !== 'production' || env.LC_ENABLE_FIXTURES !== '0' ||
    env.SERVE_STOREFRONT !== '1' || !env.PUBLIC_ORIGIN.startsWith('https:') || !env.MEDIA_DIR ||
    !env.LC_GUEST_ORDER_SECRET || env.LC_STAFF_MFA_KEY === env.LC_GUEST_ORDER_SECRET)) {
    ctx.addIssue({ code: 'custom', path: ['LC_DEPLOYMENT_PROFILE'], message: 'Production requires connected HTTPS, media and a receipt key distinct from any configured staff MFA key' })
  }
  if (env.LC_CATALOG_ONLY === '1' && (!production || env.LC_ALLOW_LIVE_INTAKE !== '0' ||
    env.LC_ALLOW_CUSTOMER_REGISTRATION !== '0' || env.LC_CHECKOUT_POLICY || env.LC_FINANCE_POLICY ||
    env.LC_FULFILLMENT_POLICY || env.LC_INVOICE_PREFIX)) {
    ctx.addIssue({ code: 'custom', path: ['LC_CATALOG_ONLY'], message: 'Catalogue-only production requires closed intake and registration and no commerce configuration' })
  }
  if (production && env.LC_CATALOG_ONLY === '0' && (!env.LC_CHECKOUT_POLICY || !env.LC_FINANCE_POLICY?.invoice ||
    !env.LC_FULFILLMENT_POLICY || !env.LC_INVOICE_PREFIX || env.LC_INVOICE_PREFIX.startsWith('LC-STG'))) {
    ctx.addIssue({ code: 'custom', path: ['LC_DEPLOYMENT_PROFILE'], message: 'Production commerce requires approved commerce policies and a live invoice prefix' })
  }
  if (env.LC_CHECKOUT_POLICY && (!env.LC_GUEST_ORDER_SECRET ||
    (!production && railway && railway !== 'staging'))) {
    ctx.addIssue({ code: 'custom', path: ['LC_CHECKOUT_POLICY'], message: 'Checkout requires a secret and the staging Railway environment' })
  }
  if (env.LC_FINANCE_POLICY && (!env.LC_CHECKOUT_POLICY ||
    (!production && railway && railway !== 'staging'))) {
    ctx.addIssue({ code: 'custom', path: ['LC_FINANCE_POLICY'], message: 'Finance requires checkout and the staging Railway environment' })
  }
  if (env.LC_FULFILLMENT_POLICY && (!env.LC_CHECKOUT_POLICY ||
    (!production && railway && railway !== 'staging'))) {
    ctx.addIssue({ code: 'custom', path: ['LC_FULFILLMENT_POLICY'], message: 'Fulfillment requires checkout and the staging Railway environment' })
  }
  if (railway === 'production' && env.LC_ENABLE_FIXTURES === '1') {
    ctx.addIssue({ code: 'custom', path: ['LC_ENABLE_FIXTURES'], message: 'Fixtures are disabled in production' })
  }
})

export type Config = z.infer<typeof environment>

export const customerRegistrationEnabled = (config: Config) =>
  config.LC_DEPLOYMENT_PROFILE !== 'production' || config.LC_ALLOW_CUSTOMER_REGISTRATION === '1'

export function loadConfig(input = process.env): Config {
  const result = environment.safeParse(input)
  if (!result.success) throw new Error('Invalid configuration: ' + result.error.issues.map(issue => issue.path.join('.')).join(', '))
  return result.data
}
