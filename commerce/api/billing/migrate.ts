import { Pool } from 'pg'
import { installPilot, pilotUrl } from './database.js'

const pool = new Pool({ connectionString: pilotUrl() })
try {
  await installPilot(pool)
  console.log('Local Billing commerce migrations are current')
} finally {
  await pool.end()
}
