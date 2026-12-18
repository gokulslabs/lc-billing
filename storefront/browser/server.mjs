import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createApp } from '../../commerce/dist-api/app.js'
import { hashPassword } from '../../commerce/dist-api/auth/password.js'
import { staffFactors, staffUsers } from '../../commerce/dist-api/auth/schema.js'
import { digest, seal } from '../../commerce/dist-api/auth/totp.js'
import { loadConfig } from '../../commerce/dist-api/config.js'
import { connect } from '../../commerce/dist-api/db/index.js'
import { seedFullCatalogue } from '../../commerce/dist-api/db/seed-full.js'
import { shopSettings } from '../../commerce/dist-api/operations/schema.js'

const url = new URL(process.env.BROWSER_DATABASE_URL)
if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !/^\/lc_[a-z0-9_]*test$/.test(url.pathname)) {
  throw new Error('Browser tests require a disposable loopback lc_*test database')
}
const media = await mkdtemp(join(tmpdir(), 'lc-browser-media-'))
const key = '3'.repeat(64)
const config = loadConfig({
  DATABASE_URL: url.href, PUBLIC_ORIGIN: 'http://127.0.0.1:54891', PORT: '54891', SERVE_STOREFRONT: '1', MEDIA_DIR: media,
  LC_STAFF_MFA_KEY: key, LC_ENABLE_CUSTOMER_CLOSURE: '1', LC_GUEST_ORDER_SECRET: '4'.repeat(64),
  LC_CHECKOUT_POLICY: JSON.stringify({ deliveryPaise: 25000, freeDeliveryAtPaise: null, merchandiseTaxBps: 500,
    deliveryTaxBps: 0, quoteSeconds: 300, reservationSeconds: 600 }),
  LC_FINANCE_POLICY: JSON.stringify({ codEnabled: true, recordingMethods: ['cash'],
    invoice: { name: 'Browser fixture', address: ['Synthetic lane, Mumbai'] } }),
  LC_FULFILLMENT_POLICY: JSON.stringify({ regions: [{ name: 'Mumbai', prefixes: ['400'], cod: true, deliveryPaise: 23000 }],
    excludedPins: ['400099'], returnDays: 14, exchangeDays: 10 }),
})
const { db, pool } = connect(url.href)
const root = process.cwd()
process.chdir('../commerce')
try {
  await migrate(db, { migrationsFolder: 'api/db/migrations' })
  await seedFullCatalogue(db)
} finally { process.chdir(root) }
await db.delete(shopSettings)
const passwordHash = await hashPassword('Browser fixture only password')
const [user] = await db.insert(staffUsers).values({ email: 'browser-admin@example.test', role: 'admin', passwordHash })
  .onConflictDoUpdate({ target: staffUsers.email, set: { passwordHash, active: true } }).returning()
const enrollment = { secret: seal(Buffer.from('BrowserFixtureSecret'), key, user.id),
  recoveryDigests: ['0123456789abcdefabcd', '1123456789abcdefabcd', '2123456789abcdefabcd'].map(digest), lastStep: -1 }
await db.insert(staffFactors).values({ staffId: user.id, ...enrollment })
  .onConflictDoUpdate({ target: staffFactors.staffId, set: enrollment })
const app = await createApp(db, config, { mode: 'test', async deliver() {} })
await app.listen({ host: '127.0.0.1', port: config.PORT })
const shutdown = async () => { await app.close(); await pool.end(); await rm(media, { recursive: true, force: true }) }
process.once('SIGTERM', () => void shutdown())
process.once('SIGINT', () => void shutdown())
