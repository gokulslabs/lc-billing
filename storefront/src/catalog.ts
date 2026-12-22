import type { PublicProduct, PublicSku, PublicTaxonomy } from '../api/catalog/contracts'
import fixtures from './catalog-fixtures.json'

export interface Variant {
  color: string
  hex: string
  images: string[]
  alt: string[]
  skus: PublicSku[]
}
export interface Product {
  id: string
  name: string
  category: string
  collection: string
  subtitle: string
  price: number
  sizes: string[]
  description: string
  fabric: string
  care: string
  dispatch: string
  sizeGuide: string
  sizeChart: PublicProduct['sizeChart']
  position: number
  createdAt: string
  variants: Variant[]
}
export type Collection = Omit<PublicTaxonomy, 'slug' | 'position'> & { id: string; detail: PublicTaxonomy['detail'] }

export const demoCollections: Collection[] = fixtures.collections
const sizeOrder = ['XS', 'S', 'M', 'L', 'XL', 'XXL']
export function sortSizes(sizes: string[]) {
  const position = (size: string) => sizeOrder.indexOf(size) < 0 ? sizeOrder.length : sizeOrder.indexOf(size)
  return [...new Set(sizes)].sort((a, b) => position(a) - position(b) || a.localeCompare(b))
}

export function fromApi(item: PublicProduct): Product {
  const colors = new Map<string, Variant>()
  for (const sku of item.skus) {
    if (!colors.has(sku.color)) {
      const images = item.gallery.filter(image => !image.color || image.color === sku.color)
      colors.set(sku.color, { color: sku.color, hex: sku.hex, images: images.map(row => row.image), alt: images.map(row => row.alt), skus: [] })
    }
    colors.get(sku.color)?.skus.push(sku)
  }
  // Catalogue ordering is editorial. Gallery order determines the first swatch.
  const order = [...new Set(item.gallery.map(image => image.color))]
  const variants = [...colors.values()].sort((a, b) => {
    const rank = (color: string) => order.includes(color) ? order.indexOf(color) : order.length
    return rank(a.color) - rank(b.color)
  })
  return {
    ...item, id: item.slug, variants, sizes: sortSizes(item.skus.map(sku => sku.size)),
    price: Math.min(...item.skus.map(sku => sku.pricePaise)) / 100,
  }
}

export const demoProducts: Product[] = fixtures.products.map((product, position) => ({
  ...product, collection: product.category, position, createdAt: '',
  sizeGuide: product.category === 'sarees' ? 'Our sarees are free size. Each measures 5.5 m and comes with a 0.8 m unstitched blouse piece to tailor to your fit.'
    : product.category === 'bespoke' ? 'This piece is made to your measurements.' : 'Measurements are in inches. Measure over light clothing.',
  sizeChart: ['sarees', 'bespoke'].includes(product.category) ? []
    : fixtures.imperialSizes.map(([size, bust, waist, hip]) => ({ size, bust, waist, hip })),
  variants: product.variants.map(variant => ({
    ...variant, alt: [],
    skus: product.sizes.map(size => ({
      id: product.id + ':' + variant.color + ':' + size, code: '', color: variant.color, hex: variant.hex, size,
      pricePaise: product.price * 100, available: true, currency: 'INR',
    })),
  })),
}))

export const skuFor = (product: Product | undefined, color: string, size: string) =>
  product?.variants.find(option => option.color === color)?.skus.find(sku => sku.size === size)
export const priceFor = (variant: Variant, size: string) =>
  (variant.skus.find(sku => sku.size === size)?.pricePaise ?? Math.min(...variant.skus.map(sku => sku.pricePaise))) / 100

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 })
export const money = (price: number) => inr.format(price)
export const productUrl = (id: string, color?: string) =>
  '/product/' + id + (color ? '?' + new URLSearchParams({ color }) : '')
export const collectionUrl = (id = '') => '/collections' + (id ? '/' + id : '')
export const categoryUrl = (id: string) => collectionUrl() + '?' + new URLSearchParams({ category: id })

export function matchesSearch(product: Product, search: string) {
  const keywords = [product.name, product.category, product.collection, product.subtitle, product.description, product.fabric,
    ...product.variants.flatMap(variant => [variant.color, ...variant.skus.map(sku => sku.code)])].join(' ').toLowerCase()
  return search.toLowerCase().trim().split(/\s+/).every(term => keywords.includes(term))
}

export function matchingColors(search: string, products: Product[]) {
  const term = search.toLowerCase()
  return [...new Set(products.flatMap(product => product.variants.map(variant => variant.color)))]
    .filter(color => term.includes(color.toLowerCase()))
}

export const imagePath = (image: string) => image.startsWith('/api/') ? image : '/images/' + image + '.webp'
