import { billingRoutes } from './billing/routes.js'
import type { VerifySession } from './billing/session.js'
import type { RecoveryDelivery } from './customer/recovery.js'
import { resolve } from 'node:path'
import Fastify, { LogController } from 'fastify'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import staticFiles from '@fastify/static'
import swagger from '@fastify/swagger'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { staffAuth } from './auth/routes.js'
import { adminRoutes } from './catalog/admin.js'
import { mediaRoutes, uploadMediaTypes } from './media/routes.js'
import { openMedia } from './media/storage.js'
import { bulkCatalogueRoutes } from './catalog/bulk.js'
import { catalogRoutes } from './catalog/routes.js'
import type { Config } from './config.js'
import { isPilot, type Database } from './db/index.js'
import { errors, HttpError, json } from './http.js'
import { inventoryRoutes } from './inventory/routes.js'
import { customerRoutes } from './customer/routes.js'
import { fulfillmentRoutes } from './fulfillment/routes.js'
import { financeRoutes } from './finance/routes.js'
import { blockCrawling, seoPage, sitemap } from './operations/seo.js'
import { operationsRoutes } from './operations/routes.js'
import { orderRoutes } from './orders/routes.js'

export async function createApp(db: Database, config: Config, recovery?: RecoveryDelivery, verify?: VerifySession) {
  if (isPilot(db) !== Boolean(verify)) throw Error('A Billing pilot requires Billing session verification')
  const media = config.MEDIA_DIR ? await openMedia(config.MEDIA_DIR) : undefined
  const app = Fastify({
    logController: new LogController({ disableRequestLogging: true }),
    logger: { level: config.LOG_LEVEL, redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'] },
    trustProxy: (_address, hop) => hop < config.TRUST_PROXY_HOPS,
    bodyLimit: 16 * 1024,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  })

  app.addHook('onRequest', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Referrer-Policy', 'same-origin')
    reply.header('X-Frame-Options', 'DENY')
  })
  app.addHook('onResponse', (request, reply, done) => {
    request.log.info({ method: request.method, route: request.routeOptions.url ?? 'unmatched',
      statusCode: reply.statusCode }, 'Request completed')
    done()
  })
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) return reply.code(error.status).send({ code: error.code, message: error.message, requestId: request.id })
    const cause = (error as { cause?: { code?: string; message?: string } }).cause ?? error as { code?: string; message?: string }
    if (verify && cause.code === 'PT409') {
      return reply.code(409).send({ code: 'STOCK_CONFLICT', message: cause.message, requestId: request.id })
    }
    const status = (error as { statusCode?: number }).statusCode
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({
        code: status === 429 ? 'RATE_LIMITED' : 'INVALID_REQUEST',
        message: status === 429 ? 'Too many requests. Try again shortly.' : 'Request is invalid',
        requestId: request.id,
      })
    }
    request.log.error({ kind: error instanceof Error ? error.name : 'UnknownError' }, 'API request failed')
    return reply.code(500).send({ code: 'INTERNAL_ERROR', message: 'Something went wrong', requestId: request.id })
  })
  app.setNotFoundHandler((request, reply) => reply.header('Cache-Control', 'no-store').code(404)
    .send({ code: 'NOT_FOUND', message: 'Route was not found', requestId: request.id }))

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Ladies Collections API', version: '1.0.0' },
      components: { securitySchemes: { staffSession: verify ? { type: 'http', scheme: 'bearer' } : {
        type: 'apiKey', in: 'cookie', name: config.PUBLIC_ORIGIN.startsWith('https:') ? '__Host-lc_staff' : 'lc_staff',
      }, customerSession: {
        type: 'apiKey', in: 'cookie', name: config.PUBLIC_ORIGIN.startsWith('https:') ? '__Host-lc_customer' : 'lc_customer',
      } } },
    },
    transformObject: document => {
      if (!('openapiObject' in document)) return document.swaggerObject
      const spec = document.openapiObject
      const upload = spec.paths?.['/api/v1/staff/media']?.post
      if (upload) upload.requestBody = {
        required: true,
        description: 'One raw image, up to 8 MB. Send its Content-Type with the binary body.',
        content: Object.fromEntries(uploadMediaTypes.map(type => [type, { schema: { type: 'string', format: 'binary' } }])),
      }
      return spec
    },
  })
  await app.register(cookie)
  await app.register(rateLimit, { global: false })

  await app.register(async api => {
    api.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && request.headers.origin !== config.PUBLIC_ORIGIN) {
        throw new HttpError(403, 'ORIGIN_FORBIDDEN', 'Requests must come from the storefront origin')
      }
    })
    const status = json(z.object({ status: z.literal('ok') }))
    api.get('/health', { schema: { tags: ['System'], response: { 200: status } } }, async () => ({ status: 'ok' }))
    api.get('/ready', { schema: { tags: ['System'], response: { 200: status, ...errors(503) } } }, async request => {
      try {
        if (verify) await db.execute(sql`select r.physical, c.state, s.barcode, p.listing_id
          from reconciliation r, claims c, shelf s, billing_catalog p limit 0`)
        else await db.execute(sql`select s.token_hash,s.mfa_verified,f.secret from staff_sessions s,staff_factors f limit 0`)
        await db.execute(sql`select cu.closed_at, oi.prefix, ac.exchange_credited, b.on_hand, m.id, c.token_hash, l.cart_id, w.product_id, cr.due_at from customer_users cu, stock_balances b, stock_movements m, catalog_audit a, media_assets fa, customer_sessions c, shop_cart_lines l, customer_wishlist w, checkout_quotes q, cart_reminders cr, customer_orders o, order_stock os, order_events oe, payment_ledger pl, order_invoices oi, order_shipments sh, aftercare_cases ac, fulfillment_events fe, shop_settings st, promotions pr, bespoke_fittings bf limit 0`)
      } catch {
        request.log.warn('Database readiness check failed')
        throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Service is not ready')
      }
      return { status: 'ok' }
    })
    api.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger())
    const auth = staffAuth(db, config, verify)
    if (verify) billingRoutes(api, db, auth, media)
    else auth.routes(api)
    const shopping = customerRoutes(api, db, config, recovery)
    operationsRoutes(api, db, config, auth, shopping)
    orderRoutes(api, db, config, shopping, auth)
    financeRoutes(api, db, config, shopping, auth)
    fulfillmentRoutes(api, db, config, shopping, auth)
    catalogRoutes(api, db, config)
    adminRoutes(api, db, auth, media, !!verify)
    bulkCatalogueRoutes(api, db, auth, media)
    mediaRoutes(api, db, auth, media, config)
    inventoryRoutes(api, db, auth, !!verify)
  }, { prefix: '/api/v1' })

  if (config.SERVE_STOREFRONT === '1') {
    await app.register(staticFiles, { root: resolve('dist'), wildcard: false, preCompressed: true, index: false, schemaHide: true })
    app.get('/robots.txt', { schema: { hide: true } }, async (_request,reply) => reply.type('text/plain').send(blockCrawling(config)
      ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nDisallow: /staff\nDisallow: /account\nDisallow: /orders\nDisallow: /checkout\nDisallow: /wishlist\nSitemap: '+config.PUBLIC_ORIGIN+'/sitemap.xml\n'))
    app.get('/sitemap.xml', { schema: { hide: true } }, async (_request,reply) => reply.type('application/xml').send(await sitemap(db,config)))
    app.get('/*', { schema: { hide: true } }, async (request, reply) => {
      const path = request.url.split('?')[0]
      const accept = request.headers.accept ?? '*/*'
      if (path === '/api' || path.startsWith('/api/') || path.startsWith('/images/') ||
          path.startsWith('/assets/') || !accept.includes('text/html') && !accept.includes('*/*')) return reply.callNotFound()
      const page=await seoPage(db,config,request.url)
      if(page.noIndex) reply.header('X-Robots-Tag','noindex, nofollow')
      return reply.code(page.status).header('Cache-Control', 'no-cache').type('text/html').send(page.content)
    })
    app.addHook('onSend', async (request, reply) => {
      if (blockCrawling(config)) reply.header('X-Robots-Tag', 'noindex, nofollow')
      if (reply.statusCode === 200 || reply.statusCode === 304) {
        if (request.url.startsWith('/assets/')) reply.header('Cache-Control', 'public, max-age=31536000, immutable')
        if (request.url.startsWith('/images/')) reply.header('Cache-Control', 'public, max-age=2592000')
      }
    })
  }
  return app
}
