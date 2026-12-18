// Loopback test fixture. The normal Billing client uses Supabase Auth endpoints.
// Only seeded synthetic identities can sign in. Roles and access are read from PostgreSQL.
import { createServer, request } from 'node:http'
import { createHmac, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { pilotUrl } from '../dist-api/billing/database.js'

const {
  PGRST_JWT_SECRET: secret,
  SUPABASE_SERVICE_ROLE_KEY: service,
  LC_DEMO_PASSWORD: password,
} = process.env
if (!secret || !password || !service || process.env.RAILWAY_ENVIRONMENT_NAME) throw Error('Use local.sh')
const pool = new Pool({ connectionString: pilotUrl() })
const { rows } = await pool.query(
  "select id,email from auth.users where email in ('admin@example.test','staff@example.test','master@example.test')",
)
await pool.end()
const encode = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const sessions = new Map()
const refresh = new Map()
function sign(role, sub) {
  const now = Math.floor(Date.now() / 1000)
  const data =
    encode({ alg: 'HS256', typ: 'JWT' }) +
    '.' +
    encode({ role, sub, iat: now, exp: now + 3600, jti: randomUUID() })
  return data + '.' + createHmac('sha256', secret).update(data).digest('base64url')
}
function issue(row) {
  const user = {
    ...row,
    role: 'authenticated',
    aud: 'authenticated',
    app_metadata: { provider: 'email' },
    user_metadata: {},
  }
  const access_token = sign('authenticated', row.id),
    refresh_token = randomUUID()
  sessions.set(access_token, { user, expires: Date.now() + 3600000, refresh_token })
  refresh.set(refresh_token, access_token)
  return { access_token, refresh_token, user, expires_in: 3600, token_type: 'bearer' }
}
createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  try {
    if (req.headers.host !== '127.0.0.1:54341') return send(403, {})
    if (req.headers.origin && req.headers.origin !== 'http://127.0.0.1:3100') return send(403, {})
    res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1:3100')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, HEAD, OPTIONS')
    res.setHeader(
      'Access-Control-Allow-Headers',
      req.headers['access-control-request-headers'] || 'authorization,apikey',
    )
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range')
    if (req.method === 'OPTIONS') return send(204, {})
    const url = new URL(req.url, 'http://127.0.0.1:54341')
    const token = req.headers.authorization?.replace(/^Bearer /, '')
    const session = sessions.get(token)
    const current = session && session.expires > Date.now() ? session.user : undefined
    if (url.pathname.startsWith('/rest/v1/')) {
      const admin = req.headers.apikey === service && !req.headers.origin
      if (!current && !admin) return send(401, { message: 'Sign in' })
      const headers = { ...req.headers, authorization: 'Bearer ' + (admin ? sign('service_role') : token) }
      delete headers.origin
      delete headers.apikey
      const target = request(
        { host: '127.0.0.1', port: 54342, path: req.url.slice(8), method: req.method, headers },
        (r) => {
          res.writeHead(r.statusCode, r.headers)
          r.pipe(res)
        },
      )
      target.on('error', () => send(503, {}))
      req.pipe(target)
      return
    }
    if (url.pathname === '/auth/v1/token' && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 8192) return send(413, {})
      }
      const input = JSON.parse(body)
      const old = refresh.get(input.refresh_token)
      if (old) {
        const identity = sessions.get(old)
        sessions.delete(old)
        refresh.delete(input.refresh_token)
        if (identity) return send(200, issue(identity.user))
      }
      const row = rows.find((r) => r.email === input.email)
      if (row && input.password === password) return send(200, issue(row))
    }
    if (current && url.pathname === '/auth/v1/user') return send(200, current)
    if (current && url.pathname === '/auth/v1/logout') {
      for (const [key, s] of sessions)
        if (s.user.id === current.id) {
          sessions.delete(key)
          refresh.delete(s.refresh_token)
        }
      return send(204, {})
    }
    send(401, { message: 'Use a local demo account' })
  } catch {
    send(400, { message: 'Invalid local request' })
  }
}).listen(54341, '127.0.0.1')
