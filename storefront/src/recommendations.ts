import { useEffect, useState } from 'react'
import { fromApi, type Product } from './catalog'
import { useCatalog } from './catalog-provider'
import { phase1Enabled, phase1Request } from './phase1-api'
import type { PublicProduct } from '../api/catalog/contracts'

type Card = Omit<PublicProduct, 'care' | 'dispatch' | 'sizeChart' | 'sizeGuide'>
type Suggestions = { related: Product[]; upgrades: Product[] }

function demoSuggestions(source: Product, products: Product[]): Suggestions {
  const others = products.filter(item => item.id !== source.id && item.variants.some(variant => variant.skus.some(sku => sku.available)))
  const upgrades = others.filter(item => item.category === source.category && item.price > source.price)
    .sort((a, b) => a.price - b.price).slice(0, 2)
  const related = [...others.filter(item => item.category === source.category), ...others.filter(item => item.category !== source.category)]
    .filter(item => !upgrades.some(row => row.id === item.id)).slice(0, 4)
  return { related, upgrades }
}

export function useRecommendations(source?: Product | string) {
  const { products, revision } = useCatalog()
  const slug = typeof source === 'string' ? source : source?.id
  const [state, setState] = useState<{ slug: string; revision: number; items: Suggestions }>()
  useEffect(() => {
    if (!phase1Enabled || !slug) return
    const controller = new AbortController()
    void phase1Request<{ related: Card[]; upgrades: Card[] }>(
      '/products/' + encodeURIComponent(slug) + '/recommendations', { signal: controller.signal })
      .then(response => {
        if (controller.signal.aborted) return
        const convert = (row: Card) => fromApi({ ...row, care: '', dispatch: '', sizeGuide: '', sizeChart: [] })
        setState({ slug, revision, items: { related: response.related.map(convert), upgrades: response.upgrades.map(convert) } })
      }).catch(() => { if (!controller.signal.aborted) setState({ slug, revision, items: { related: [], upgrades: [] } }) })
    return () => controller.abort()
  }, [slug, revision])
  if (!phase1Enabled) {
    const product = typeof source === 'string' ? products.find(item => item.id === source) : source
    return product ? demoSuggestions(product, products) : { related: [], upgrades: [] }
  }
  return state && state.slug === slug && state.revision === revision ? state.items : { related: [], upgrades: [] }
}
