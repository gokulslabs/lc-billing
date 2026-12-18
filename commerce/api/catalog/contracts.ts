import { z } from 'zod'
import { slug, uuid } from '../http.js'

const label = z.string().min(1).max(120).regex(/^\S(?:[^\r\n]*\S)?$/)
const copy = z.string().max(5000)
const position = z.number().int().min(0).max(100000)
export const bigintRange = z.number().int().min(0).max(2147483647)
export const state = z.enum(['draft', 'published', 'archived'])
export const imageReference = z.string().regex(/^(?:[a-z0-9-]{1,80}|\/api\/v1\/media\/[0-9a-f-]{36}\/full)$/)
export const galleryImage = z.strictObject({ image: imageReference, alt: label, color: label.nullable() })
export const detailSchema = z.strictObject({ image: imageReference, caption: label })
export const guideRow = z.strictObject({ size: label, bust: label, waist: label, hip: label })
const code = z.string().regex(/^[A-Z0-9][A-Z0-9-]{1,63}$/)
export const skuInput = z.strictObject({
  id: uuid.optional(),
  code,
  barcode: code,
  color: label,
  hex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  size: label,
  pricePaise: bigintRange,
  salePaise: bigintRange.nullable().optional(),
  lowStockThreshold: z.number().int().min(0).max(100000),
  active: z.boolean(),
}).refine(item => item.salePaise == null || item.salePaise < item.pricePaise, 'Sale price must be below regular price')
export const productInput = z.strictObject({
  slug, name: label, subtitle: label, description: copy, fabric: copy, care: copy, dispatch: copy,
  sizeGuide: copy, sizeChart: z.array(guideRow).max(30), gallery: z.array(galleryImage).max(20),
  collection: slug, category: slug, status: state, position, revision: bigintRange.optional(),
  skus: z.array(skuInput).max(60),
})
export const taxonomyInput = z.strictObject({
  slug, name: label, description: copy, status: state, position, detail: detailSchema.nullable(),
})
export const bulkInput = z.strictObject({
  format: z.literal(1), products: z.array(productInput).min(1).max(50), dryRun: z.boolean(),
})
export type ProductInput = z.infer<typeof productInput>
export type TaxonomyInput = z.infer<typeof taxonomyInput>
export type AdminProduct = ProductInput & { id: string; revision: number }
export type Taxonomy = TaxonomyInput & { id: string }
export type PublicSku = Pick<z.infer<typeof skuInput>, 'code' | 'color' | 'size' | 'hex' | 'pricePaise'> & {
  id: string; regularPaise?: number; currency: 'INR'; available: boolean
}
export type PublicProduct = Omit<ProductInput, 'status' | 'revision' | 'skus'> & { skus: PublicSku[]; createdAt: string }
export type PublicTaxonomy = Pick<TaxonomyInput, 'slug' | 'name' | 'description' | 'detail' | 'position'>
