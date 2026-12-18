import { createApp } from './app.js'
import { pilotUrl } from './billing/database.js'
import { localAuth } from './billing/session.js'
import { loadConfig } from './config.js'
import { connect } from './db/index.js'

const url = pilotUrl()
const config = loadConfig({ ...process.env, DATABASE_URL: url })
if (
  config.SERVE_STOREFRONT !== '0' ||
  config.LC_DEPLOYMENT_PROFILE !== 'development' ||
  !/^http:\/\/127\.0\.0\.1(:\d+)?$/.test(config.PUBLIC_ORIGIN) ||
  config.RAILWAY_ENVIRONMENT_NAME
) {
  throw Error('This backend pilot runs only on loopback without a frontend or deployment')
}
const verify = localAuth(process.env.LC_PILOT_AUTH_ORIGIN, process.env.LC_PILOT_AUTH_KEY)
const { db, pool } = connect(url, true)
const app = await createApp(db, config, undefined, verify)
pool.on('error', () => app.log.error('Idle PostgreSQL connection failed'))
app.addHook('onClose', () => pool.end())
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
} catch (error) {
  app.log.error({ kind: error instanceof Error ? error.name : 'UnknownError' }, 'API startup failed')
  await app.close()
  process.exitCode = 1
}
