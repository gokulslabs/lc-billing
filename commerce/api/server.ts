import { startOrderMail } from './orders/mail.js'
import { startCartMail } from './orders/cart-mail.js'
import { gmailRecovery } from './customer/gmail.js'
import { createApp } from './app.js'
import { pilotUrl } from './billing/database.js'
import { billingAuth, localAuth } from './billing/session.js'
import { loadConfig } from './config.js'
import { connect, connectBilling } from './db/index.js'

const hosted = process.env.LC_BILLING_DATABASE_URL
const url = hosted ?? pilotUrl()
const config = loadConfig({ ...process.env, DATABASE_URL: url })
if (hosted) {
  if (config.LC_DEPLOYMENT_PROFILE !== 'production' || process.env.LC_PILOT_DATABASE_URL ||
      process.env.LC_PILOT_AUTH_ORIGIN || process.env.LC_PILOT_AUTH_KEY || process.env.LC_DEMO_PASSWORD) {
    throw Error('Hosted Billing requires production configuration without demo settings')
  }
} else if (
  config.LC_DEPLOYMENT_PROFILE !== 'development' ||
  !/^http:\/\/127\.0\.0\.1(:\d+)?$/.test(config.PUBLIC_ORIGIN) ||
  config.RAILWAY_ENVIRONMENT_NAME
) {
  throw Error('The synthetic Billing demo runs only on loopback')
}
const verify = hosted
  ? billingAuth(process.env)
  : localAuth(process.env.LC_PILOT_AUTH_ORIGIN, process.env.LC_PILOT_AUTH_KEY)
const { db, pool } = hosted ? connectBilling(url, process.env.LC_SUPABASE_CA) : connect(url, true)
const recovery = hosted ? await gmailRecovery(process.env.LC_GMAIL_APP_PASSWORD) : undefined
const app = await createApp(db, config, recovery, verify)
pool.on('error', () => app.log.error('Idle PostgreSQL connection failed'))
let stopMail: (() => Promise<void>) | undefined
let stopCartMail: (() => Promise<void>) | undefined
app.addHook('onClose', async () => {
  await stopMail?.()
  await stopCartMail?.()
  await pool.end()
})
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(
    signal,
    () =>
      void app.close().catch(() => {
        process.exitCode = 1
      }),
  )
}
try {
  await pool.query('select 1 from commerce.reconciliation limit 0')
  await app.listen({ host: '127.0.0.1', port: config.PORT })
  if (recovery) {
    stopMail = startOrderMail(pool, config.PUBLIC_ORIGIN, recovery.sendOrder)
    stopCartMail = startCartMail(pool, config.PUBLIC_ORIGIN, recovery.sendOrder)
  }
} catch (error) {
  app.log.error({ kind: error instanceof Error ? error.name : 'UnknownError' }, 'API startup failed')
  await app.close()
  process.exitCode = 1
}
