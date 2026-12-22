import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { and, eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { hashPassword } from '../auth/password.js'
import { staffUsers } from '../auth/schema.js'
import { productInput, type ProductInput } from '../catalog/contracts.js'
import { catalogAudit, mediaAssets, products, skus } from '../catalog/schema.js'
import { loadConfig } from '../config.js'
import { connect } from '../db/index.js'
import { seedFullCatalogue } from '../db/seed-full.js'
import { stockMovements } from '../inventory/schema.js'
import { stockBalances } from '../inventory/schema.js'

const url = process.env.TEST_DATABASE_URL
if (!url || !/^\/lc_[a-z0-9_]*test$/.test(new URL(url).pathname) ||
    !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Use a disposable loopback lc_*test database')
const { db, pool } = connect(url)
const media = await mkdtemp(join(tmpdir(), 'lc-phase2-test-media-'))
const origin = 'https://staging.example.com'
const config = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: origin, LOG_LEVEL: 'silent', MEDIA_DIR: media })
const app = await createApp(db, config)
const credentials = 'only for phase two integration checks'
const cookies: Record<string, string> = {}
const prefix = '/api/v1'
const photo = '/staff/media'
let image = ''
let uploadedId = ''

const product = (slug: string, code = slug.toUpperCase()): ProductInput => ({
  slug, name: 'Silk ' + slug, subtitle: 'Silk edition', description: 'A woven silk piece', fabric: 'Silk',
  care: 'Dry clean', dispatch: '7 business days', sizeGuide: 'Fits true to size', sizeChart: [], gallery: [{ image, alt: 'Silk fabric', color: null }],
  category: 'sarees', collection: 'sarees', skus: [{
    code, barcode: 'BAR-' + code, color: 'Rose', hex: '#ba7d89', size: 'M', pricePaise: 123456, lowStockThreshold: 2, active: true,
  }], status: 'draft', position: 99,
})
function read(path: string, role?: string) {
  return app.inject({ url: prefix + path, headers: role ? { cookie: cookies[role] } : {} })
}
function write(path: string, payload: Record<string, unknown>, role = 'admin', method: 'POST' | 'PUT' = 'POST') {
  return app.inject({ url: prefix + path, method, headers: { cookie: cookies[role], origin }, payload })
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: resolve('api/db/migrations') })
  await db.execute(sql`truncate operations_audit, bespoke_fittings, shop_settings, promotions, fulfillment_events, aftercare_stock, aftercare_cases, shipment_stock, order_shipments, payment_entries, order_invoices, order_events, order_stock, customer_orders, cart_reminders, checkout_quotes, customer_wishlist, guest_wishlist, shop_cart_lines, shop_carts, customer_addresses, customer_sessions, guest_shopping_sessions, customer_users, catalog_bulk_batches, catalog_audit, media_assets, categories, stock_movements, stock_balances, stock_locations, staff_challenges, staff_factors, staff_sessions, staff_users, skus, products, collections`)
  await seedFullCatalogue(db)
  await seedFullCatalogue(db)
  const passwordHash = await hashPassword(credentials)
  for (const role of ['admin', 'inventory', 'viewer'] as const) {
    const email = role + '@catalog.test'
    await db.insert(staffUsers).values({ role, email, passwordHash })
    const response = await app.inject({ method: 'POST', url: prefix + '/staff/session', headers: { origin }, payload: { email, password: credentials } })
    expect(response.statusCode, response.body).toBe(200)
    cookies[role] = String(response.headers['set-cookie']).split(';')[0]
  }
}, 25000)

afterAll(async () => {
  await app.close()
  await pool.end()
})

it('seeds all seven products with distinct barcodes and repeatable opening stock', async () => {
  const list = await read('/products')
  expect(list.statusCode, list.body).toBe(200)
  expect(list.json().items).toHaveLength(7)
  const variants = await db.select().from(skus)
  expect(variants).toHaveLength(22)
  expect(new Set(variants.map(item => item.barcode)).size).toBe(22)
  expect(await db.select().from(stockMovements)).toHaveLength(22)
  expect((await read('/categories')).json().items).toHaveLength(4)
  expect((await read('/products?category=sarees')).json().items).toHaveLength(2)
  expect((await read('/staff/catalog')).statusCode).toBe(401)
  expect((await read('/staff/catalog', 'inventory')).statusCode).toBe(403)
})

it('recommends stocked published pieces, respects curation and hides sold-out upgrades', async () => {
  const path = '/products/meher-lehenga/recommendations'
  const first = await read(path)
  expect(first.statusCode, first.body).toBe(200)
  expect(first.json().upgrades.map((row: { slug: string }) => row.slug)).toContain('sitara-pearl-lehenga')
  expect([...first.json().related, ...first.json().upgrades].every((row: { slug: string; skus: { available: boolean }[] }) =>
    row.slug !== 'meher-lehenga' && row.skus.length > 0 && row.skus.every(sku => sku.available))).toBe(true)

  const original = (await read('/staff/store-settings', 'admin')).json()
  const changed = await write('/staff/store-settings', { ...original, editorial: {
    ...original.editorial, related: [{ product: 'meher-lehenga', items: ['ira-silk-suit'] }],
  } }, 'admin', 'PUT')
  expect(changed.statusCode, changed.body).toBe(200)
  try {
    expect((await read(path)).json().related[0].slug).toBe('ira-silk-suit')
    const [sitara] = await db.select().from(products).where(eq(products.slug, 'sitara-pearl-lehenga'))
    const variants = await db.select().from(skus).where(eq(skus.productId, sitara.id))
    const balances = await db.select().from(stockBalances)
    const affected = balances.filter(row => variants.some(sku => sku.id === row.skuId))
    try {
      for (const row of affected) await db.update(stockBalances).set({ onHand: 0 })
        .where(and(eq(stockBalances.skuId, row.skuId), eq(stockBalances.locationId, row.locationId)))
      const after = (await read(path)).json()
      expect([...after.related, ...after.upgrades].map((row: { slug: string }) => row.slug)).not.toContain('sitara-pearl-lehenga')
    } finally {
      for (const row of affected) await db.update(stockBalances).set({ onHand: row.onHand })
        .where(and(eq(stockBalances.skuId, row.skuId), eq(stockBalances.locationId, row.locationId)))
    }
  } finally {
    const current = changed.json()
    expect((await write('/staff/store-settings', { ...original, revision: current.revision }, 'admin', 'PUT')).statusCode).toBe(200)
  }
})

it('validates raw uploads, strips metadata and restricts draft media before publication', async () => {
  const raw = await sharp({ create: { width: 700, height: 900, channels: 3, background: '#544055' } }).png().toBuffer()
  const upload = (payload: Buffer, type = 'image/png', role = 'admin') => app.inject({
    url: prefix + photo, method: 'POST', headers: { origin, cookie: cookies[role], 'content-type': type }, payload,
  })
  expect((await upload(raw, 'image/png', 'viewer')).statusCode).toBe(403)
  expect((await upload(raw, 'image/jpeg')).statusCode).toBe(415)
  expect((await upload(Buffer.from('invalid'))).statusCode).toBe(415)
  const result = await upload(raw)
  expect(result.statusCode, result.body).toBe(201)
  uploadedId = result.json().id
  image = result.json().image
  const anon = await app.inject(image)
  expect(anon.statusCode).toBe(404)
  const thumb = await app.inject({ url: image.replace('/full', '/thumb'), headers: { cookie: cookies.admin } })
  expect(thumb.headers['cache-control']).toBe('private, no-store')
  expect((await sharp(thumb.rawPayload).metadata())).toMatchObject({ format: 'webp', height: 480 })
  const restarted = await createApp(db, config)
  expect((await restarted.inject({ url: image, headers: { cookie: cookies.admin } })).statusCode).toBe(200)
  await restarted.close()
})

it('publishes, revises and archives catalog items while protecting SKU and barcode uniqueness', async () => {
  const input = product('phase-two-product', 'LC-CREATION')
  expect((await write('/staff/catalog/products', input, 'inventory')).statusCode).toBe(403)
  const draft = await write('/staff/catalog/products', input)
  expect(draft.statusCode, draft.body).toBe(201)
  expect((await read('/products/' + input.slug)).statusCode).toBe(404)
  const { id: _, ...saved } = draft.json()
  const published = await write('/staff/catalog/products/' + input.slug, { ...saved, status: 'published' }, 'admin', 'PUT')
  expect(published.statusCode, published.body).toBe(200)
  expect((await app.inject(image)).headers['content-type']).toBe('image/webp')
  const publicItem = (await read('/products/' + input.slug)).json()
  expect(publicItem.skus[0]).toMatchObject({ pricePaise: 123456, available: false })
  expect(publicItem.skus[0]).not.toHaveProperty('barcode')
  expect((await write('/staff/catalog/products', { ...input, slug: 'duplicate-code' })).statusCode).toBe(409)
  const duplicate = product('duplicate-barcode')
  duplicate.skus[0].barcode = input.skus[0].barcode
  expect((await write('/staff/catalog/products', duplicate)).statusCode).toBe(409)
  const { id: _id, ...editable } = published.json()
  const edits = await Promise.all([
    write('/staff/catalog/products/' + input.slug, { ...editable, name: 'Revised silk' }, 'admin', 'PUT'),
    write('/staff/catalog/products/' + input.slug, { ...editable, name: 'Concurrent silk' }, 'admin', 'PUT'),
  ])
  expect(edits.map(row => row.statusCode).sort()).toEqual([200, 409])
  const { id: _finalId, ...edited } = edits.find(row => row.statusCode === 200)!.json()
  expect((await write('/staff/catalog/products/' + input.slug, { ...edited, status: 'archived' }, 'admin', 'PUT')).statusCode).toBe(200)
  expect((await read('/products/' + input.slug)).statusCode).toBe(404)
  expect((await app.inject(image)).statusCode).toBe(404)
  expect((await db.select().from(catalogAudit).where(eq(catalogAudit.entityId, _finalId)))).toHaveLength(4)
})

it('validates bulk import without writes, rejects the whole invalid batch and exports usable records', async () => {
  const valid = product('phase-two-import')
  const importAt = '/staff/catalog/import'
  const batch = { format: 1, products: [valid] }
  expect((await write(importAt, { ...batch, dryRun: true })).json()).toMatchObject({ valid: true, applied: false })
  expect((await db.select().from(products).where(eq(products.slug, valid.slug)))).toHaveLength(0)
  const invalid = product('phase-two-invalid', 'LC-CREATION')
  const bad = await write(importAt, { ...batch, products: [valid, invalid], dryRun: false })
  expect(bad.statusCode, bad.body).toBe(409)
  expect(bad.json().rows[1].success).toBe(false)
  expect((await db.select().from(products).where(eq(products.slug, valid.slug)))).toHaveLength(0)
  expect((await write(importAt, { ...batch, dryRun: false })).json().applied).toBe(true)
  const exported = await read('/staff/catalog/export', 'admin')
  expect(exported.headers['content-disposition']).toContain('.json')
  expect(exported.json().products.every((item: unknown) => productInput.safeParse(item).success)).toBe(true)
  expect((await write(importAt, { ...exported.json(), dryRun: true })).json().valid).toBe(true)
})

it('reconciles an expected balance atomically, receives stock once, and honours online locations', async () => {
  const inventory = (await read('/staff/inventory', 'inventory')).json()
  const skuId = inventory.skus.find((sku: { code: string }) => sku.code === 'LC-MEHER-SAGE-M').id
  const locationId = inventory.locations[0].id
  const base = { skuId, locationId, operationId: randomUUID(), reason: 'Stock receipt check' }
  const receipt = { ...base, delta: 4 }
  const responses = await Promise.all([
    write('/staff/inventory/receipts', receipt, 'inventory'), write('/staff/inventory/receipts', receipt, 'inventory'),
  ])
  expect(responses.map(row => row.statusCode).sort()).toEqual([200, 201])
  const counts = await Promise.all([0, 1].map(counted => write('/staff/inventory/reconciliations', {
    ...base, operationId: randomUUID(), expected: 7, counted,
  }, 'inventory')))
  expect(counts.map(row => row.statusCode).sort()).toEqual([201, 409])
  const current = counts.find(row => row.statusCode === 201)!.json().after
  const zeroChange = await write('/staff/inventory/reconciliations', {
    ...base, operationId: randomUUID(), expected: current, counted: current,
  }, 'inventory')
  expect(zeroChange.json()).toMatchObject({ delta: 0, kind: 'reconciliation' })
  expect((await write('/staff/inventory/receipts', { ...receipt, delta: -1 }, 'inventory')).statusCode).toBe(400)
  expect((await write('/staff/inventory/receipts', receipt, 'viewer')).statusCode).toBe(403)
  const location = { name: 'In-store only location', code: 'OFFLINE-2', online: false }
  const offline = await write('/staff/inventory/locations', location)
  expect(offline.statusCode, offline.body).toBe(201)
  expect((await write('/staff/inventory/receipts', { ...receipt, locationId: offline.json().id, operationId: randomUUID() })).statusCode).toBe(201)
  expect((await read('/products/meher-lehenga')).json().skus.find((row: { id: string }) => row.id === skuId).available).toBe(current > 0)
  const ledger = await read('/staff/inventory/movements?skuId=' + skuId + '&locationId=' + locationId, 'viewer')
  expect(ledger.json().items.map((row: { kind: string }) => row.kind)).toEqual(['reconciliation', 'reconciliation', 'receipt', 'adjustment'])
})

it('cleans only aged orphans and preserves images referenced by archived or draft products', async () => {
  await db.update(mediaAssets).set({ createdAt: new Date(0) }).where(eq(mediaAssets.id, uploadedId))
  const pending = join(media, randomUUID() + '.pending')
  await mkdir(pending)
  await utimes(pending, new Date(0), new Date(0))
  expect((await write('/staff/media/cleanup', { dryRun: true })).json()).toMatchObject({ candidates: 1, removed: 0 })
  expect((await write('/staff/media/cleanup', { dryRun: false })).json()).toMatchObject({ candidates: 1, removed: 1, failed: 0 })
  expect((await write('/staff/media/cleanup', { dryRun: true })).json().candidates).toBe(0)
  expect((await app.inject({ url: image, headers: { cookie: cookies.admin } })).statusCode).toBe(200)
})

it('keeps the original Meher SKU and its ledger after staff change its code and reseed', async () => {
  const before = (await read('/staff/catalog', 'admin')).json().products.find((row: ProductInput) => row.slug === 'meher-lehenga')
  const { id: _, ...editable } = before
  const pilot = editable.skus.find((row: ProductInput['skus'][number]) => row.code === 'LC-MEHER-SAGE-M')
  pilot.code = 'LC-MEHER-STAGED-RECODE'
  pilot.barcode = 'MEHER-STAGED-RECODE'
  const audit = await db.select().from(stockMovements).where(eq(stockMovements.skuId, pilot.id))
  expect((await write('/staff/catalog/products/meher-lehenga', editable, 'admin', 'PUT')).statusCode).toBe(200)
  await seedFullCatalogue(db)
  const rows = await db.select().from(skus).where(eq(skus.id, pilot.id))
  expect(rows[0].code).toBe('LC-MEHER-STAGED-RECODE')
  expect(await db.select().from(stockMovements).where(eq(stockMovements.skuId, pilot.id))).toEqual(audit)
})

it('pages a 125-product fixture and searches a later SKU without transferring full product details', async () => {
  const [template] = await db.select().from(products).where(eq(products.slug, 'meher-lehenga'))
  const { id: _id, slug: _slug, ...base } = template
  const rows = await db.insert(products).values(Array.from({ length: 125 }, (_, index) => ({
    ...base, slug: 'qa-page-' + String(index).padStart(3, '0'), name: 'QA page item ' + index,
    care: 'Detailed garment care instructions '.repeat(20), dispatch: '21 days', sizeGuide: 'Fit guidance',
  }))).returning({ id: products.id, slug: products.slug })
  await db.insert(skus).values(rows.map(row => ({ productId: row.id, code: row.slug.toUpperCase(),
    barcode: 'BAR-' + row.slug.toUpperCase(), color: 'Rose', size: 'M', pricePaise: 199505 })))
  const [first, compact, staff, stock] = await Promise.all([
    read('/products'), read('/products?view=listing'), read('/staff/catalog', 'admin'), read('/staff/inventory', 'admin'),
  ])
  for (const res of [first, compact, staff, stock]) expect(res.statusCode, res.body.slice(0, 300)).toBe(200)
  expect(first.json().items).toHaveLength(50)
  expect(compact.json().items[0]).not.toHaveProperty('care')
  expect(compact.body.length).toBeLessThan(first.body.length)
  expect(staff.json().products).toHaveLength(50)
  expect(stock.json().skus).toHaveLength(100)
  const staffSearch = await read('/staff/catalog?search=QA-PAGE-124', 'admin')
  expect(staffSearch.json().products.map((item: { slug: string }) => item.slug)).toEqual(['qa-page-124'])
  expect((await read('/staff/inventory?search=BAR-QA-PAGE-124', 'admin')).json().skus).toMatchObject([{ code: 'QA-PAGE-124' }])
  expect((await read('/products/qa-page-124')).json()).toMatchObject({ dispatch: '21 days', sizeGuide: 'Fit guidance' })
  expect((await read('/products?view=listing&after=qa-page-120')).json().items.map((item: { slug: string }) => item.slug)).toContain('qa-page-124')
})

it('finds missing and corrupt uploaded variants and clears the finding after restoration', async () => {
  const { rename, writeFile } = await import('node:fs/promises')
  const path = join(media, uploadedId, 'thumb.webp')
  await rename(path, path + '.backup')
  try {
    const detected = await read('/staff/media/integrity', 'admin')
    expect(detected.json().missing).toContainEqual({ id: uploadedId, variants: ['thumb'] })
    expect((await read('/staff/media/integrity', 'viewer')).statusCode).toBe(403)
    await writeFile(path, 'Nonempty corrupt QA image')
    expect((await read('/staff/media/integrity', 'admin')).json().missing)
      .toContainEqual({ id: uploadedId, variants: ['thumb'] })
  } finally { await rename(path + '.backup', path) }
  expect((await read('/staff/media/integrity', 'admin')).json().missing).toEqual([])
})

it.each(['full', 'thumb'] as const)('rescans current bytes after the %s WebP is truncated in place', async variant => {
  const raw = await sharp({ create: { width: 72, height: 72, channels: 3, background: '#582a3a' } }).png().toBuffer()
  const upload = await app.inject({
    url: prefix + photo, method: 'POST',
    headers: { origin, cookie: cookies.admin, 'content-type': 'image/png' }, payload: raw,
  })
  expect(upload.statusCode, upload.body).toBe(201)
  const { id } = upload.json()
  const path = join(media, id, variant + '.webp')
  const original = await readFile(path)
  const truncated = original.subarray(0, Math.floor(original.length * 0.65))
  expect(truncated.toString('ascii', 0, 4)).toBe('RIFF')
  expect(truncated.toString('ascii', 8, 12)).toBe('WEBP')
  await expect(sharp(truncated, { failOn: 'warning' }).raw().toBuffer()).rejects.toThrow()

  const findings = async () => {
    const response = await read('/staff/media/integrity', 'admin')
    expect(response.statusCode, response.body).toBe(200)
    return response.json().missing
  }
  expect(await findings()).toEqual([])
  try {
    await writeFile(path, truncated)
    expect(await findings()).toEqual([{ id, variants: [variant] }])
  } finally {
    await writeFile(path, original)
  }
  expect(await findings()).toEqual([])
})

it('publishes successful response contracts and query parameters in OpenAPI', async () => {
  const { paths } = (await read('/openapi.json')).json()
  for (const [path, method, status] of [
    ['/staff/catalog/products', 'post', '201'], ['/staff/catalog/products/{slug}', 'put', '200'],
    ['/staff/catalog/taxonomy/{kind}', 'post', '201'], ['/staff/catalog/taxonomy/{kind}/{slug}', 'put', '200'],
    ['/staff/media', 'post', '201'], ['/media/{id}/{variant}', 'get', '200'], ['/staff/media/cleanup', 'post', '200'],
    ['/staff/inventory/locations', 'post', '201'], ['/staff/inventory/locations/{id}', 'put', '200'],
  ]) expect(paths[prefix + path]?.[method]?.responses?.[status], path).toBeTruthy()
  expect(paths[prefix + '/staff/media'].post.requestBody).toMatchObject({
    required: true, content: Object.fromEntries(['image/jpeg', 'image/png', 'image/webp'].map(type =>
      [type, { schema: { type: 'string', format: 'binary' } }])),
  })
  expect(paths[prefix + '/staff/customer-directory'].get.parameters.map((param: { name: string }) => param.name))
    .toEqual(expect.arrayContaining(['search', 'offset', 'format', 'filter']))
  expect(paths[prefix + '/staff/inventory'].get.parameters.map((param: { name: string }) => param.name))
    .toEqual(expect.arrayContaining(['search', 'after']))
})

it('uses stable keysets with tied sort values, matches one SKU and finds later pages', async () => {
  const ids = Array.from({length:53},(_,i)=>'cursor-check-'+(100+i))
  const [base] = await db.select().from(products).where(eq(products.slug,'meher-lehenga'))
  const rows = await db.insert(products).values(ids.map(slug=>({
    name:'Silk cursor specimen',description:'Pagination exercise', slug, published:true,
    categoryId:base.categoryId, collectionId:base.collectionId,
  }))).returning()
  await db.insert(skus).values(rows.flatMap(({id,slug},i)=>[
    {productId:id,code:slug.toUpperCase(),barcode:slug.toUpperCase(),size:'M',color:'Lilac',pricePaise:2100000,salePaise:900000+i%2},
    {productId:id,code:slug.toUpperCase()+'-S',barcode:slug.toUpperCase()+'-S',size:'S',color:'Black',pricePaise:2200000},
  ]))
  const path='/products?view=listing&q=cursor%20specimen&collection=lehengas&size=M&color=Lilac&price=under-10000'
  for (const sort of ['featured','new','low','high']) {
    let cursor = ''
    const seen:string[]=[]
    const prices:number[]=[]
    do {
      const response = await read(path+'&sort='+sort+(cursor?'&cursor='+cursor:''))
      expect(response.statusCode,response.body.slice(0,120)).toBe(200)
      if (!cursor) expect(response.json().total).toBe(53)
      const {items,next} = response.json()
      expect(items.length).toBeLessThanOrEqual(24)
      for(const item of items) {
        seen.push(item.slug)
        prices.push(item.skus[0].pricePaise)
      }
      cursor=next
    } while(cursor && seen.length<60)
    expect(seen.sort()).toEqual(ids)
    if (sort==='low'||sort==='high') expect(prices).toEqual([...prices].sort((a,b)=>sort==='low'?a-b:b-a))
  }
  expect((await read(path+'&available=1')).json().items).toEqual([])
  expect((await read(path.replace('color=Lilac','color=Black'))).json().items).toEqual([])
  expect((await read(path+'&cursor=broken')).statusCode).toBe(400)
  expect((await read('/products?q=CURSOR-CHECK-152&color=Black&color=Lilac')).json().items[0].slug).toBe(ids.at(-1))
  expect((await read('/catalog/facets?collection=lehengas')).json().colors).toContainEqual(expect.objectContaining({color:'Lilac'}))
})


it('saves reviewed drafts and opening stock exactly once after a lost response', async () => {
  const { locations } = (await read('/staff/inventory', 'inventory')).json()
  const locationId = locations[0].id
  const draft = product('bulk-opening-demo')
  const payload = { operationId:randomUUID(), reference:randomUUID(), dryRun:false, entries:[{
    action:'create', locationId, product:draft, opening:[{ code:draft.skus[0].code, counted:2, operationId:randomUUID() }],
  }] }
  const path = '/staff/catalog/batches'
  expect((await write(path,payload,'viewer')).statusCode).toBe(403)
  expect((await app.inject({url:prefix+path,method:'POST',headers:{origin},payload})).statusCode).toBe(401)
  expect((await write(path,{...payload,dryRun:true})).json()).toMatchObject({applied:false,rows:[{success:true}]})
  expect(await db.select().from(products).where(eq(products.slug,draft.slug))).toHaveLength(0)
  const responses = await Promise.all([write(path,payload),write(path,payload)])
  expect(responses.map(result=>result.statusCode)).toEqual([200,200])
  expect(responses[0].json()).toEqual(responses[1].json())
  const [sku] = await db.select().from(skus).where(eq(skus.code,draft.skus[0].code))
  expect(await db.select().from(stockMovements).where(eq(stockMovements.skuId,sku.id))).toHaveLength(1)
  expect((await read('/products/'+draft.slug)).statusCode).toBe(404)
  const altered={...payload,reference:randomUUID()}
  expect((await write(path,altered)).json().code).toBe('BATCH_CONFLICT')
  expect((await write(path,{...payload,operationId:randomUUID()})).json().applied).toBe(false)
  const batch={...payload,operationId:randomUUID(),entries:[{
    action:'reconcile',slug:draft.slug,revision:1,locationId,
    counts:[{code:sku.code,counted:0,expected:2,operationId:randomUUID()}],
  }]}
  await pool.query('update stock_balances set reserved=1,allocated=1 where sku_id=$1',[sku.id])
  expect((await write(path,batch)).json().rows[0].message).toMatch(/reserved or allocated/)
  const invalidated={...batch,operationId:randomUUID(),entries:[{...batch.entries[0],
    counts:[{...batch.entries[0].counts[0],counted:2,expected:1,operationId:randomUUID()}],
  }]}
  expect((await write(path,invalidated)).json().rows[0].message).toMatch(/current balance/)
  const balance=(await pool.query('select on_hand,reserved,allocated from stock_balances where sku_id=$1',[sku.id])).rows[0]
  expect(balance).toEqual({on_hand:2,reserved:1,allocated:1})
})

it('reports invalid discount values and rejects stale price changes without changing unrelated fields', async () => {
  const draft=product('bulk-price-demo')
  const invalid={...draft,skus:[{...draft.skus[0],salePaise:draft.skus[0].pricePaise}]}
  const legacy=await write('/staff/catalog/import',{format:1,dryRun:true,products:[invalid]})
  expect(legacy.statusCode,legacy.body).toBe(200)
  expect(legacy.json().rows[0]).toMatchObject({success:false,message:expect.stringContaining('Sale price')})
  expect((await write('/staff/catalog/products',draft)).statusCode).toBe(201)
  const payload={operationId:randomUUID(),reference:randomUUID(),dryRun:false,entries:[{
    action:'prices',slug:draft.slug,revision:1,changes:[{code:draft.skus[0].code,pricePaise:239999,salePaise:null}],
  }]}
  const path='/staff/catalog/batches'
  expect((await write(path,payload)).json().applied).toBe(true)
  expect((await write(path,{...payload,operationId:randomUUID()})).json().rows[0].message).toMatch(/changed/)
  const response=await read('/staff/catalog?search='+draft.slug,'admin')
  expect(response.json().products[0]).toMatchObject({
    revision:2,description:draft.description,gallery:draft.gallery,status:'draft',
    skus:[{code:draft.skus[0].code,pricePaise:239999,salePaise:null}],
  })
})

it('deduplicates an acknowledged or interrupted upload using the original retry key', async () => {
  const operationId=randomUUID()
  const raw=await sharp({create:{width:140,height:200,channels:3,background:'#743655'}}).png().toBuffer()
  const upload=(payload:Buffer,role='admin')=>app.inject({
    url:prefix+'/staff/media',method:'POST',remoteAddress:'127.0.0.91',
    headers:{origin,cookie:cookies[role],'content-type':'image/png','idempotency-key':operationId},payload,
  })
  expect((await upload(raw,'inventory')).statusCode).toBe(403)
  const first=await upload(raw)
  expect(first.statusCode).toBe(201)
  const replay=await upload(raw)
  expect(replay.statusCode).toBe(200)
  expect(replay.json()).toEqual(first.json())
  expect((await upload(Buffer.concat([raw,Buffer.from([0])]))).statusCode).toBe(409)
  expect(await db.select().from(mediaAssets).where(eq(mediaAssets.uploadOperation,operationId))).toHaveLength(1)
})


it('preserves completed batches and serializes stock reconciliation against a simultaneous count', async () => {
  const path='/staff/catalog/batches'
  const draft=product('bulk-collision-count')
  const {locations}=(await read('/staff/inventory','inventory')).json()
  const locationId=locations[0].id
  const reference=randomUUID()
  const first={operationId:randomUUID(),reference,dryRun:false,entries:[{
    action:'create',product:draft,locationId,opening:[{code:draft.skus[0].code,counted:4,operationId:randomUUID()}],
  }]}
  expect((await write(path,first)).json().applied).toBe(true)
  const second={...first,operationId:randomUUID(),entries:[
    {...first.entries[0],product:{...draft,slug:'new-bulk-duplicate'},opening:[]},
    {...first.entries[0],product:product('new-bulk-rolledback'),opening:[]},
  ]}
  const failure=await write(path,second)
  expect(failure.statusCode).toBe(409)
  expect(failure.json().rows.every((row:{success:boolean})=>!row.success)).toBe(true)
  expect(await db.select().from(products).where(eq(products.slug,'new-bulk-rolledback'))).toHaveLength(0)
  const [sku]=await db.select().from(skus).where(eq(skus.code,draft.skus[0].code))
  const stock={skuId:sku.id,locationId,operationId:randomUUID(),reason:'Concurrent count verification',expected:4,counted:3}
  const reconcile={...first,operationId:randomUUID(),entries:[{
    action:'reconcile',slug:draft.slug,revision:1,locationId,
    counts:[{code:sku.code,counted:2,expected:4,operationId:randomUUID()}],
  }]}
  const results=await Promise.all([
    write('/staff/inventory/reconciliations',stock,'inventory'),
    write(path,reconcile),
  ])
  expect(results.filter(value=>value.statusCode<300)).toHaveLength(1)
  expect(results.filter(value=>value.statusCode===409)).toHaveLength(1)
  const movements=await db.select().from(stockMovements).where(eq(stockMovements.skuId,sku.id))
  expect(movements).toHaveLength(2)
  expect((await write(path,first)).json().applied).toBe(true)
  expect(await db.select().from(stockMovements).where(eq(stockMovements.skuId,sku.id))).toHaveLength(2)
})

it('reports a missing gallery file during legacy and bulk catalogue preview', async () => {
  const draft=product('bulk-missing-file')
  const path=join(media,uploadedId,'full.webp')
  const healthy=await readFile(path)
  const {unlink}=await import('node:fs/promises')
  await unlink(path)
  try {
    const legacy=await write('/staff/catalog/import',{format:1,products:[draft],dryRun:true})
    expect(legacy.json()).toMatchObject({valid:false,rows:[{success:false}]})
    const bulk=await write('/staff/catalog/batches',{operationId:randomUUID(),reference:randomUUID(),dryRun:true,
      entries:[{action:'create',product:draft,opening:[]}]})
    expect(bulk.json()).toMatchObject({applied:false,rows:[{success:false}]})
  } finally {
    await writeFile(path,healthy)
  }
})
