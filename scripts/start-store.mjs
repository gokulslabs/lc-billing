import { spawn } from 'node:child_process'
const children = []
function start(args, options = {}) {
  const child = spawn(process.execPath, args, { stdio: 'inherit', ...options })
  children.push(child)
  child.on('exit', code => {
    if (!stopping) stop(code || 1)
  })
  return child
}
let stopping = false
function stop(code) {
  if (stopping) return
  stopping = true
  for (const child of children) child.kill('SIGTERM')
  process.exitCode = code
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => stop(0))
const env = { ...process.env, HOST: '0.0.0.0' }
if (!env.PUBLIC_ORIGIN && env.RAILWAY_PUBLIC_DOMAIN)
  env.PUBLIC_ORIGIN = 'https://' + env.RAILWAY_PUBLIC_DOMAIN
// Enable the API only with an explicitly configured restricted database login.
if (env.LC_BILLING_DATABASE_URL) {
  env.LC_COMMERCE_ORIGIN = 'http://127.0.0.1:3001'
  start(['../commerce/dist-api/server.js'], { cwd: 'storefront', env: { ...env, PORT: '3001', SERVE_STOREFRONT: '1' } })
}
env.LC_STOREFRONT_BUNDLE = '1'
start(['.output/server/index.mjs'], { env })
