import { createHash, randomUUID } from 'node:crypto'
import { and, asc, eq, gt, inArray, lt, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { staffSecurity, type staffAuth } from '../auth/routes.js'
import { requireAdmin } from '../catalog/admin.js'
import { productVisible } from '../catalog/routes.js'
import { catalogAudit, categories, collections, mediaAssets, products } from '../catalog/schema.js'
import type { Database } from '../db/index.js'
import { errors, HttpError, json, uuid } from '../http.js'
import { shopSettings } from '../operations/schema.js'
import type { Config } from '../config.js'
import { editableOperations } from '../operations/settings.js'
import { maxUpload, mediaGraceMs, optimiseImage, type MediaStore } from './storage.js'

const params = z.object({ id: uuid, variant: z.enum(['full', 'thumb']) })
const reference = (id: string) => '/api/v1/media/' + id + '/full'
const imageUsedByProduct = (image: string) => sql<boolean>`${products.gallery} @> ${JSON.stringify([{ image }])}::jsonb`
const imageUsedByCollection = (image: string) => sql<boolean>`${collections.detail} ->> 'image' = ${image}`
const contentImage = (image:string) => sql<boolean>`(${shopSettings.data}->'business'->'logo'->>'image'=${image} or ${shopSettings.data}->'editorial'->'campaign'->>'image'=${image} or ${shopSettings.data}->'editorial'->'campaignMobile'->>'image'=${image} or ${shopSettings.data}->'editorial'->'promotion'->'image'->>'image'=${image})`
export const uploadMediaTypes = ['image/jpeg', 'image/png', 'image/webp'] as const
const missing = () => new HttpError(404, 'MEDIA_NOT_FOUND', 'Image was not found')

export function mediaRoutes(app: FastifyInstance, db: Database, auth: ReturnType<typeof staffAuth>, store: MediaStore | undefined, config: Config) {
  const tags = ['Media']
  const upload = z.object({ id: uuid, image: z.string() })
  const cleanupResult = z.object({ candidates: z.number().int(), removed: z.number().int(), failed: z.number().int() })
  const integrityQuery = z.object({ after: uuid.optional() }).strict()
  app.get<{ Querystring: z.infer<typeof integrityQuery> }>('/staff/media/integrity', { schema: {
    tags, security: staffSecurity, querystring: json(integrityQuery),
    response: { 200: json(z.object({ checked: z.number().int(), missing: z.array(z.object({
      id: uuid, variants: z.array(z.enum(['full','thumb'])),
    })), next: uuid.nullable() })), ...errors(401, 403, 503) },
  } }, async request => {
    await requireAdmin(auth, request)
    if (!store) throw new HttpError(503, 'MEDIA_UNCONFIGURED', 'Image storage is not configured')
    const rows = await db.select({ id: mediaAssets.id }).from(mediaAssets)
      .where(request.query.after ? gt(mediaAssets.id, request.query.after) : undefined).orderBy(asc(mediaAssets.id)).limit(101)
    const page = rows.slice(0, 100)
    const missing = []
    for (const { id } of page) {
      const variants = await store.integrity(id)
      if (variants.length) missing.push({ id, variants })
    }
    if (missing.length) request.log.warn({ missing }, 'Uploaded media integrity check failed')
    return { checked: page.length, missing, next: rows.length > 100 ? page[99].id : null }
  })
  let uploads = 0
  for (const mime of uploadMediaTypes) {
    app.addContentTypeParser(mime, { parseAs: 'buffer', bodyLimit: maxUpload }, (_request, body, done) => done(null, body))
  }
  app.post<{ Body: Buffer }>('/staff/media', {
    bodyLimit: maxUpload,
    onRequest: async request => { await requireAdmin(auth, request) },
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: { tags, security: staffSecurity, response: { 200: json(upload), 201: json(upload), ...errors(400, 401, 403, 409, 413, 415, 429, 503) } },
  }, async (request, reply) => {
    if (!store) throw new HttpError(503, 'MEDIA_UNCONFIGURED', 'Image storage is not configured')
    const actor = await requireAdmin(auth, request)
    if (uploads >= 2) throw new HttpError(503, 'UPLOAD_BUSY', 'Please try again in a moment')
    uploads++
    try {
      const supplied = request.headers['idempotency-key']
      const parsed = uuid.optional().safeParse(supplied)
      if (!parsed.success) throw new HttpError(400, 'INVALID_UPLOAD_KEY', 'Upload retry key must be a UUID')
      const operation = parsed.data
      const fingerprint = operation ? createHash('sha256').update(request.headers['content-type'] ?? '')
        .update(request.body).digest('hex') : undefined
      let written: string | undefined
      try {
        const result = await db.transaction(async tx => {
          if (operation) {
            await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${actor.id + ':' + operation}, 2))`)
            const [previous] = await tx.select().from(mediaAssets)
              .where(and(eq(mediaAssets.actorId, actor.id), eq(mediaAssets.uploadOperation, operation)))
            if (previous) {
              if (previous.uploadFingerprint !== fingerprint) {
                throw new HttpError(409, 'UPLOAD_CONFLICT', 'This upload retry key was used for a different file')
              }
              return { id: previous.id, replay: true }
            }
          }
          const [full, thumb] = await optimiseImage(request.body, request.headers['content-type'] ?? '')
          const id = randomUUID()
          await store.write(id, full, thumb)
          written = id
          await tx.insert(mediaAssets).values({ id, actorId: actor.id, uploadOperation: operation, uploadFingerprint: fingerprint })
          await tx.insert(catalogAudit).values({ actorId: actor.id, action: 'media.upload', entityId: id })
          return { id, replay: false }
        })
        return reply.code(result.replay ? 200 : 201).send({ id: result.id, image: reference(result.id) })
      } catch (error) {
        // Do not remove a file on an ambiguous database commit. The aged orphan sweep can reconcile it.
        if (written && !operation) {
          const [registered] = await db.select({ id: mediaAssets.id }).from(mediaAssets)
            .where(eq(mediaAssets.id, written)).catch(() => [{ id: written }])
          if (!registered) await store.delete(written).catch(() => undefined)
        }
        throw error
      }
    } finally {
      uploads--
    }
  })

  app.get<{ Params: z.infer<typeof params> }>('/media/:id/:variant', {
    schema: { tags, params: json(params), response: { 200: { description: 'Optimized WebP', content: { 'image/webp': { schema: { type: 'string', format: 'binary' } } } }, ...errors(400, 404) } },
  }, async (request, reply) => {
    const { id, variant } = request.params
    if (!store) throw missing()
    const [asset] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id))
    if (!asset) throw missing()
    const image = reference(id)
    const [publicProduct] = await db.select({ id: products.id }).from(products)
      .innerJoin(collections, eq(products.collectionId, collections.id)).leftJoin(categories, eq(products.categoryId, categories.id))
      .where(and(productVisible, imageUsedByProduct(image))).limit(1)
    const [publicCollection] = publicProduct ? [] : await db.select({ id: collections.id }).from(collections)
      .where(and(eq(collections.published, true), imageUsedByCollection(image))).limit(1)
    const [publicCampaign] = !publicProduct && !publicCollection && editableOperations(config) ? await db.select({id:shopSettings.id}).from(shopSettings).where(contentImage(image)) : []
    const isPublic = !!(publicProduct || publicCollection || publicCampaign)
    if (!isPublic) {
      try { await requireAdmin(auth, request) } catch (error) {
        if (error instanceof HttpError && [401, 403].includes(error.status)) throw missing()
        throw error
      }
    }
    const bytes = await store.read(id, variant).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        request.log.warn({ assetId: id, variant }, 'Uploaded media file missing')
        throw missing()
      }
      throw error
    })
    return reply.header('Cache-Control', isPublic ? 'public, max-age=0, must-revalidate' : 'private, no-store')
      .type('image/webp').send(bytes)
  })

  const cleanup = z.strictObject({ dryRun: z.boolean() })
  app.post<{ Body: z.infer<typeof cleanup> }>('/staff/media/cleanup', {
    schema: { tags, security: staffSecurity, body: json(cleanup), response: { 200: json(cleanupResult), ...errors(401, 403, 503) } },
  }, async request => {
    const actor = await requireAdmin(auth, request)
    if (!store) throw new HttpError(503, 'MEDIA_UNCONFIGURED', 'Image storage is not configured')
    const cutoff = Date.now() - mediaGraceMs
    const removed = await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(727230032)`)
      const candidates = await tx.select({ id: mediaAssets.id }).from(mediaAssets).where(lt(mediaAssets.createdAt, new Date(cutoff)))
      const directories = await store.oldDirectories(cutoff)
      const existing = await tx.select({ id: mediaAssets.id }).from(mediaAssets)
      const known = new Set(existing.map(row => row.id))
      const unregistered = directories.filter(key => !known.has(key))
      const orphaned: string[] = []
      for (const { id } of candidates) {
        const image = reference(id)
        const [product] = await tx.select({ id: products.id }).from(products).where(imageUsedByProduct(image)).limit(1)
        const [collection] = await tx.select({ id: collections.id }).from(collections).where(imageUsedByCollection(image)).limit(1)
        const [campaign] = await tx.select({ id: shopSettings.id }).from(shopSettings).where(contentImage(image))
        if (!product && !collection && !campaign) orphaned.push(id)
      }
      const keys = [...new Set([...unregistered, ...orphaned])]
      if (!request.body.dryRun && keys.length) {
        if (orphaned.length) await tx.delete(mediaAssets).where(inArray(mediaAssets.id, orphaned))
        await tx.insert(catalogAudit).values({ actorId: actor.id, action: 'media.cleanup', entityId: actor.id, after: { keys } })
      }
      return keys
    })
    if (request.body.dryRun) return { candidates: removed.length, removed: 0, failed: 0 }
    const operations = await Promise.allSettled(removed.map(key => store.delete(key)))
    const failed = operations.filter(result => result.status === 'rejected').length
    return { candidates: removed.length, removed: operations.length - failed, failed }
  })
}
