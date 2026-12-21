import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { PublicTaxonomy } from '../api/catalog/contracts'
import { demoCollections, demoProducts, type Collection, type Product } from './catalog'
import { useLocation } from 'react-router-dom'
import { useListing } from './listing'
import { phase1Enabled, phase1Request } from './phase1-api'

type Catalog = { products: Product[]; collections: Collection[]; categories: Collection[] }
const empty = { products: [], collections: [], categories: [] }
const demo = { products: demoProducts, collections: demoCollections, categories: demoCollections }
const Context = createContext<Catalog & { status: 'loading' | 'ready' | 'error'; refresh: () => void; revision: number } | null>(null)

async function readTaxonomies(signal: AbortSignal) {
  const readTaxonomy = async (path: string) => {
    const data = await phase1Request<{ items: PublicTaxonomy[] }>(path, { signal })
    return data.items.map(row => ({ ...row, id: row.slug }))
  }
  const [collections, categories] = await Promise.all([
    readTaxonomy('/collections'), readTaxonomy('/categories'),
  ])
  return { collections, categories }
}

export function CatalogProvider({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const {pathname} = useLocation()
  const feed = pathname === '/' ? 'sort=new' : pathname.startsWith('/product/') ? 'sort=featured' : ''
  const [data, setData] = useState<Pick<Catalog,'categories'|'collections'>>(phase1Enabled ? empty : demo)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(phase1Enabled ? 'loading' : 'ready')
  const [revision, setRevision] = useState(0)
  const listing = useListing(enabled ? feed : '',revision)
  const products = phase1Enabled ? (listing.page?.items ?? empty.products) : demo.products
  const fetchedAt = useRef(0)
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  useEffect(() => {
    if (!phase1Enabled || !enabled) return
    const controller = new AbortController()
    readTaxonomies(controller.signal).then(result => {
      if (!controller.signal.aborted) {
        fetchedAt.current = Date.now()
        setData(result)
        setStatus('ready')
      }
    }).catch(() => { if (!controller.signal.aborted) setStatus('error') })
    return () => controller.abort()
  }, [enabled, revision])
  useEffect(() => {
    if (!phase1Enabled || !enabled) return
    const whenStale = () => { if (Date.now() - fetchedAt.current >= 60000) refresh() }
    window.addEventListener('focus', whenStale)
    return () => window.removeEventListener('focus', whenStale)
  }, [enabled, refresh])

  const waitingForFeed = phase1Enabled && enabled && feed && !listing.page && !listing.failed
  const catalogStatus = listing.failed || status === 'error' ? 'error' : waitingForFeed ? 'loading' : status
  return <Context.Provider value={{ ...data, products, status: catalogStatus, refresh, revision }}>{children}</Context.Provider>
}

export function useCatalog() {
  const data = useContext(Context)
  if (!data) throw new Error('CatalogProvider is required')
  return data
}

export function CatalogNotice() {
  const { status, refresh } = useCatalog()
  if (status === 'ready') return null
  return <div className="page-width stock-status catalog-notice" data-state={status} role="status">
    {status === 'loading' ? 'Loading the collection…' : <>The collection is temporarily unavailable. <button type="button" className="text-link" onClick={refresh}>Try again</button></>}
  </div>
}
