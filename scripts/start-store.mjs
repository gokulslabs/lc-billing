import { spawn } from 'node:child_process'
const children = []
let stopping = false
function stop(code) {
  if (stopping) return
  stopping = true
  for (const child of children) child.kill('SIGTERM')
  process.exitCode = code
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => stop(0))
const env = { ...process.env, HOST: '0.0.0.0', LC_STOREFRONT_BUNDLE: '1' }
if (!env.PUBLIC_ORIGIN && env.RAILWAY_PUBLIC_DOMAIN)
  env.PUBLIC_ORIGIN = 'https://' + env.RAILWAY_PUBLIC_DOMAIN
delete env.LC_COMMERCE_ORIGIN
if (env.LC_BILLING_DATABASE_URL) {
  const api = spawn(process.execPath, ['../commerce/dist-api/server.js'], {
    cwd: 'storefront', stdio: 'inherit', env: { ...env, PORT: '3001', SERVE_STOREFRONT: '1' },
  })
  children.push(api)
  let ready = false
  api.on('exit', () => {
    if (ready && !stopping) console.error('Online Store API stopped')
  })
  for (let i = 0; i < 20 && api.exitCode === null; i++) {
    try {
      if ((await fetch('http://127.0.0.1:3001/api/v1/ready', { signal: AbortSignal.timeout(1000) })).ok) {
        ready = true
        break
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (ready) env.LC_COMMERCE_ORIGIN = 'http://127.0.0.1:3001'
  else {
    console.error('Online Store API unavailable; starting Billing with the bundled storefront')
    api.kill('SIGTERM')
  }
}
if (!stopping) {
  const billing = spawn(process.execPath, ['.output/server/index.mjs'], { stdio: 'inherit', env })
  children.push(billing)
  billing.on('exit', code => stop(code || 1))
}
