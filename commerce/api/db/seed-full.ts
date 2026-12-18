import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { eq } from 'drizzle-orm'
import { staffUsers } from '../auth/schema.js'
import { categories, collections, products, skus } from '../catalog/schema.js'
import { adjustStock } from '../inventory/service.js'
import { seedCatalogue } from './fixtures.js'
import type { Database } from './index.js'

type Fixtures = {
  collections: { id: string; name: string; description: string; detail: { image: string; caption: string } }[]
  products: { id: string; category: string; name: string; subtitle: string; price: number; sizes: string[];
    description: string; fabric: string; care: string; dispatch: string;
    variants: { color: string; hex: string; images: string[] }[] }[]
  imperialSizes: string[][]
}

function operationId(code: string) {
  const hash = createHash('sha256').update('phase2-opening:' + code).digest('hex')
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-')
}

export async function seedFullCatalogue(db: Database) {
  const fixtures = JSON.parse(await readFile(resolve('api/test/fixtures/catalog.json'), 'utf8')) as Fixtures
  const pilot = await seedCatalogue(db)
  const [actor] = await db.select().from(staffUsers).where(eq(staffUsers.email, 'phase1-fixture@invalid.example'))
  const toReceive = await db.transaction(async tx => {
    await tx.execute("select pg_advisory_xact_lock(727230032)")
    const taxonomies = new Map<string, { collectionId: string; categoryId: string }>()
    for (const [position, entry] of fixtures.collections.entries()) {
      const values = { slug: entry.id, name: entry.name, position, description: entry.description, published: true }
      await tx.insert(categories).values(values).onConflictDoNothing()
      await tx.insert(collections).values({ ...values, detail: entry.detail }).onConflictDoNothing()
      const [category] = await tx.select().from(categories).where(eq(categories.slug, entry.id))
      const [collection] = await tx.select().from(collections).where(eq(collections.slug, entry.id))
      if (!collection.detail && collection.slug === 'lehengas' && collection.published &&
          collection.description === entry.description && collection.position === 0) {
        await tx.update(collections).set({ detail: entry.detail, position }).where(eq(collections.id, collection.id))
      }
      taxonomies.set(entry.id, { collectionId: collection.id, categoryId: category.id })
    }

    const receipts: { skuId: string; code: string }[] = []
    for (const [position, sample] of fixtures.products.entries()) {
      const key = (part: string) => part.toUpperCase().replace(/[^A-Z0-9]+/g, '-')
      const codeFor = (color: string, size: string) => 'LC-FIXTURE-' + (position + 1) + '-' + key(color) + '-' + key(size)
      const [previous] = await tx.select().from(products).where(eq(products.slug, sample.id))
      // Only the original Phase 1 pilot needs catalog enrichment. Never overwrite staff edits.
      const enrichPilot = previous?.slug === 'meher-lehenga' && previous.revision === 1 && !previous.subtitle
      if (previous && !enrichPilot) {
        // Stable seed receipts also recover if an earlier deployment stopped after creating products.
        for (const item of await tx.select().from(skus).where(eq(skus.productId, previous.id))) {
          if (sample.sizes.includes(item.size) && sample.variants.some(variant => variant.color === item.color) && item.code === codeFor(item.color, item.size)) receipts.push({ skuId: item.id, code: item.code })
        }
        continue
      }
      const taxonomy = taxonomies.get(sample.category)
      if (!taxonomy) throw new Error('Fixture taxonomy missing')
      const { id: slug, name, subtitle, description, fabric, care, dispatch } = sample
      const fitted = !['sarees', 'bespoke'].includes(sample.category)
      const sizeGuide = sample.category === 'sarees' ? 'Free size. Each saree measures 5.5 m and includes a 0.8 m unstitched blouse piece.'
        : sample.category === 'bespoke' ? 'Made to your measurements. Measure your bust, natural waist and widest part of the hip.'
          : 'Measurements are in inches. Measure over light clothing.'
      const sizeChart = fitted ? fixtures.imperialSizes.filter(([size]) => sample.sizes.includes(size))
        .map(([size, bust, waist, hip]) => ({ size, bust, waist, hip })) : []
      const gallery = sample.variants.flatMap(variant => variant.images.map((image, index) => ({
        image, color: variant.color, alt: name + ' in ' + variant.color + (index === 1 ? ' fabric detail' : index === 2 ? ' editorial view' : ''),
      })))
      const values = { ...taxonomy, slug, name, subtitle, description, fabric, care, dispatch, position, sizeGuide, sizeChart, gallery, published: true }
      const [product] = enrichPilot
        ? await tx.update(products).set(values).where(eq(products.id, previous.id)).returning()
        : await tx.insert(products).values(values).returning()
      for (const variant of sample.variants) {
        for (const size of sample.sizes) {
          if (enrichPilot && size === 'M') {
            await tx.update(skus).set({ hex: variant.hex }).where(eq(skus.id, pilot.skuId))
            continue
          }
          const code = codeFor(variant.color, size)
          const [sku] = await tx.insert(skus).values({
            productId: product.id, code, barcode: code, color: variant.color, size, hex: variant.hex, pricePaise: sample.price * 100,
          }).returning()
          receipts.push({ skuId: sku.id, code })
        }
      }
    }
    return receipts
  })
  for (const receipt of toReceive) {
    await adjustStock(db, {
      skuId: receipt.skuId, locationId: pilot.locationId, actorId: actor.id, operationId: operationId(receipt.skuId),
      delta: 3, reason: 'Opening Phase 2 fixture stock', kind: 'receipt',
    })
  }
}
