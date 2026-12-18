import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { hashPassword, verifyPassword } from '../auth/password.js'

describe('environment configuration', () => {
  const base = { DATABASE_URL: 'postgresql://lc:local@127.0.0.1/lc_phase1_test', PUBLIC_ORIGIN: 'http://127.0.0.1:5173' }

  it('accepts a loopback development origin and defaults to proxy distrust', () => {
    expect(loadConfig(base)).toMatchObject({ PORT: 3001, TRUST_PROXY_HOPS: 0, SERVE_STOREFRONT: '0' })
  })

  it.each([
    { PUBLIC_ORIGIN: 'http://example.com' },
    { PUBLIC_ORIGIN: 'https://example.com/admin' },
    { PUBLIC_ORIGIN: 'https://example.com/' },
    { DATABASE_URL: 'https://example.com/secret' },
    { PORT: '65536' },
  ])('rejects invalid deployment inputs without echoing their values', invalid => {
    expect(() => loadConfig({ ...base, ...invalid })).toThrow(/^Invalid configuration: [A-Z_]+$/)
  })
})

describe('staff passwords', () => {
  it('salts password hashes and verifies only a matching password', async () => {
    const password = 'local test-only passphrase'
    const first = await hashPassword(password)
    const second = await hashPassword(password)
    expect(first).not.toBe(second)
    expect(first).not.toContain(password)
    expect(await verifyPassword(password, first)).toBe(true)
    expect(await verifyPassword('wrong', first)).toBe(false)
    expect(await verifyPassword(password)).toBe(false)
    expect(await verifyPassword(password, 'disabled')).toBe(false)
  })
})

it('matches the standard SHA-1 TOTP vector and rejects a previously consumed step', async () => {
  const { totp, verifiedStep, base32 } = await import('../auth/totp.js')
  const secret = Buffer.from('12345678901234567890')
  expect(base32(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
  expect(totp(secret, 1)).toBe('287082')
  expect(verifiedStep(secret, '287082', -1, 59000)).toBe(1)
  expect(verifiedStep(secret, '287082', 1, 59000)).toBeUndefined()
})

describe('Railway connected production configuration', () => {
  const valid = {
    RAILWAY_ENVIRONMENT_NAME: 'production', LC_DEPLOYMENT_PROFILE: 'production',
    DATABASE_URL: 'postgresql://lc:local@127.0.0.1/lc_phase1_test',
    PUBLIC_ORIGIN: 'https://shop.example.test', SERVE_STOREFRONT: '1', MEDIA_DIR: '/data/media',
    LC_STAFF_MFA_KEY: '1'.repeat(64), LC_GUEST_ORDER_SECRET: '2'.repeat(64), LC_INVOICE_PREFIX: 'LC-LIVE',
    LC_CHECKOUT_POLICY: JSON.stringify({ deliveryPaise: 0, merchandiseTaxBps: 0, deliveryTaxBps: 0,
      freeDeliveryAtPaise: null, quoteSeconds: 300, reservationSeconds: 600 }),
    LC_FINANCE_POLICY: JSON.stringify({ codEnabled: false, recordingMethods: ['cash'],
      invoice: { name: 'Example Boutique', address: ['Synthetic Lane'] } }),
    LC_FULFILLMENT_POLICY: JSON.stringify({ regions: [{ name: 'Mumbai', prefixes: ['400'], cod: false, deliveryPaise: 0 }],
      returnDays: 14, exchangeDays: 10 }),
  }

  it.each([
    { LC_DEPLOYMENT_PROFILE: undefined }, { LC_DEPLOYMENT_PROFILE: 'development' }, { LC_DEPLOYMENT_PROFILE: 'staging' },
    { LC_DEPLOYMENT_PROFILE: 'preview' }, { LC_STAFF_MFA_KEY: '2'.repeat(64) },
    { LC_GUEST_ORDER_SECRET: undefined }, { PUBLIC_ORIGIN: 'http://localhost' },
    { MEDIA_DIR: undefined }, { LC_ENABLE_FIXTURES: '1' }, { LC_INVOICE_PREFIX: 'LC-STG' },
    { LC_CHECKOUT_POLICY: undefined }, { LC_FINANCE_POLICY: undefined }, { LC_FULFILLMENT_POLICY: undefined },
    { SERVE_STOREFRONT: '0' }, { RAILWAY_ENVIRONMENT_NAME: 'staging' },
  ])('rejects invalid production input %j', invalid => {
    expect(() => loadConfig({ ...valid, ...invalid })).toThrow(/^Invalid configuration:/)
  })

  it.each([undefined, 'development'])('blocks a bare connected Railway production service with profile %s', profile => {
    expect(() => loadConfig({
      DATABASE_URL: valid.DATABASE_URL, PUBLIC_ORIGIN: valid.PUBLIC_ORIGIN, SERVE_STOREFRONT: '1',
      RAILWAY_ENVIRONMENT_NAME: 'production', LC_DEPLOYMENT_PROFILE: profile,
    })).toThrow('Invalid configuration: LC_DEPLOYMENT_PROFILE')
  })

  it('allows only closed production browsing before commercial policy approval', () => {
    const preview = { ...valid, LC_CATALOG_ONLY: '1', LC_CHECKOUT_POLICY: undefined,
      LC_FINANCE_POLICY: undefined, LC_FULFILLMENT_POLICY: undefined, LC_INVOICE_PREFIX: undefined }
    expect(loadConfig({ ...preview, LC_STAFF_MFA_KEY: undefined })).toMatchObject({
      LC_CATALOG_ONLY: '1', LC_ALLOW_LIVE_INTAKE: '0', LC_ALLOW_CUSTOMER_REGISTRATION: '0',
    })
    for (const invalid of [{ LC_ALLOW_LIVE_INTAKE: '1' }, { LC_ALLOW_CUSTOMER_REGISTRATION: '1' },
      { LC_GUEST_ORDER_SECRET: undefined }, { LC_CHECKOUT_POLICY: valid.LC_CHECKOUT_POLICY }]) {
      expect(() => loadConfig({ ...preview, ...invalid })).toThrow(/^Invalid configuration:/)
    }
  })

  it('accepts complete production configuration with safe defaults', () => {
    expect(loadConfig(valid)).toMatchObject({ LC_ALLOW_LIVE_INTAKE: '0', LC_ALLOW_CUSTOMER_REGISTRATION: '0', LC_ENABLE_FIXTURES: '0' })
  })
})

describe('Billing Supabase configuration', () => {
  it('accepts only the Billing project with a restricted login and verified TLS', async () => {
    const { billingPostgres, project, authOrigin } = await import('../billing/supabase.js')
    const { billingAuth } = await import('../billing/session.js')
    const direct = 'postgres://lc_billing_store:fixture@db.' + project + '.supabase.co:5432/postgres'
    const pooler = 'postgres://lc_billing_store.' + project + ':fixture@aws-0-ap-south-1.pooler.supabase.com:5432/postgres'
    for (const valid of [direct, pooler]) {
      expect(billingPostgres(valid)).toMatchObject({ ssl: { rejectUnauthorized: true }, database: 'postgres' })
      for (const rejected of [valid.replace(project, 'other'), valid + '?sslmode=disable',
        valid.replace('lc_billing_store', 'postgres'), valid.replace('5432', '6543'), valid.replace('fixture', 'sbp_example')])
        expect(() => billingPostgres(rejected)).toThrow('dedicated Billing')
    }
    const env = { SUPABASE_URL: authOrigin, SUPABASE_PROJECT_ID: project, SUPABASE_PUBLISHABLE_KEY: 'fixture' }
    expect(billingAuth(env)).toBeTypeOf('function')
    expect(() => billingAuth({ ...env, SUPABASE_URL: 'https://other.supabase.co' })).toThrow('Billing Supabase Auth')
  })
})
