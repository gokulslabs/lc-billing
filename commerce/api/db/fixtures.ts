import { and, eq } from 'drizzle-orm'
import { staffUsers } from '../auth/schema.js'
import { collections, products, skus } from '../catalog/schema.js'
import { stockLocations } from '../inventory/schema.js'
import { adjustStock } from '../inventory/service.js'
import type { Database } from './index.js'

const openingOperation = 'b7508160-e3b0-462e-8bb4-8f0dbc9c7bb5'
const fixtureActor = 'phase1-fixture@invalid.example'

export async function seedCatalogue(db: Database) {
  const { actorId, skuId, locationId } = await db.transaction(async tx => {
    await tx.insert(staffUsers).values({
      email: fixtureActor, passwordHash: 'disabled', role: 'viewer', active: false,
    }).onConflictDoNothing()
    const [actor] = await tx.select().from(staffUsers).where(eq(staffUsers.email, fixtureActor))
    await tx.insert(collections).values({
      slug: 'lehengas', name: 'Lehengas',
      description: 'Full skirts, softly layered dupattas and embroidery that catches the light as you move.', published: true,
    }).onConflictDoNothing()
    const [collection] = await tx.select().from(collections).where(eq(collections.slug, 'lehengas'))
    await tx.insert(products).values({
      collectionId: collection.id, slug: 'meher-lehenga', name: 'Meher Embroidered Lehenga', published: true,
      description: 'A sage green lehenga with botanical threadwork across the skirt. A fitted blouse and sheer dupatta echo the pattern in finer detail.',
    }).onConflictDoNothing()
    const [product] = await tx.select().from(products).where(eq(products.slug, 'meher-lehenga'))
    await tx.insert(skus).values({
      productId: product.id, code: 'LC-MEHER-SAGE-M', barcode: 'LC-MEHER-SAGE-M', color: 'Sage green', size: 'M', pricePaise: 2450000,
    }).onConflictDoNothing()
    const [sku] = await tx.select().from(skus).where(and(eq(skus.productId, product.id), eq(skus.color, 'Sage green'), eq(skus.size, 'M')))
    await tx.insert(stockLocations).values({ code: 'STAGING-ONLINE', name: 'Online stock fixture', online: true }).onConflictDoNothing()
    const [location] = await tx.select().from(stockLocations).where(eq(stockLocations.code, 'STAGING-ONLINE'))
    return { actorId: actor.id, skuId: sku.id, locationId: location.id }
  })

  await adjustStock(db, { actorId, skuId, locationId, operationId: openingOperation, delta: 3, reason: 'Opening fixture stock' })
  return { skuId, locationId }
}
