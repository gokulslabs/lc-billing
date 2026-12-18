import { selectedProducts } from './listing'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { skuFor, type Product } from './catalog'
import { useCatalog } from './catalog-provider'
import { ApiError, phase1Enabled, phase1Request } from './phase1-api'

function payload(method: 'POST' | 'PUT', body: object): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

export interface BagLine {
  productId: string
  color: string
  size: string
  quantity: number
  skuId?: string
  productName?: string
  image?: string
  pricePaise?: number
  priceAtAddPaise?: number
  priceChanged?: boolean
  availability?: 'available' | 'out_of_stock' | 'archived' | 'unavailable'
  available?: number
  quantityAvailable?: boolean
}

export interface Customer { id: string; email: string; fullName: string; phone: string }

type ApiCartLine = BagLine & { slug: string; currentPricePaise: number; priceAtAddPaise: number }
const toBagLine = (line: ApiCartLine): BagLine => ({ ...line, productId: line.slug, pricePaise: line.currentPricePaise, priceAtAddPaise: line.priceAtAddPaise })

export type Overlay = 'search' | 'bag' | 'menu' | null

interface Shop {
  wishlist: string[]
  toggleWishlist: (id: string) => void
  bag: BagLine[]
  unavailable: number
  addToBag: (line: Pick<BagLine, 'productId' | 'color' | 'size' | 'skuId'>) => void
  changeQuantity: (line: BagLine, quantity: number) => void
  clearBag: () => void
  overlay: Overlay
  openOverlay: (overlay: Overlay) => void
  customer: Customer | null
  accountLoading: boolean
  shoppingBusy: boolean
  accountError: string
  authenticate: (path: '/customer/session' | '/customer/register', payload: Record<string, string>) => Promise<void>
  signOut: () => Promise<void>
  reloadBag: () => Promise<unknown>
  updateCustomer: (customer: Customer) => void
}

const ShopContext = createContext<Shop | null>(null)

function readStorage(key: string): unknown[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

const isLine = (value: unknown): value is BagLine => {
  if (typeof value !== 'object' || value === null) return false
  const line = value as Partial<BagLine>
  return typeof line.productId === 'string' && typeof line.color === 'string' && typeof line.size === 'string'
    && typeof line.quantity === 'number'
    && Number.isInteger(line.quantity) && line.quantity > 0 && line.quantity <= 99
}

function usePersisted<T>(key: string, validate: (value: unknown) => value is T) {
  const [value, setValue] = useState<T[]>(() => phase1Enabled ? [] : readStorage(key).filter(validate))
  useEffect(() => {
    if (phase1Enabled) return
    try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Shopping still works for this tab. */ }
  }, [key, value])
  return [value, setValue] as const
}

export const lineKey = (line: Omit<BagLine, 'quantity'>) =>
  line.skuId ?? [line.productId, line.color, line.size].join('|')

export function ShopProvider({ children }: { children: ReactNode }) {
  const { products, status: catalogStatus } = useCatalog()
  const [wishlist, setWishlist] = usePersisted('lc-wishlist', (value): value is string => typeof value === 'string')
  const [stored, setBag] = usePersisted('lc-bag', isLine)
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [accountLoading, setAccountLoading] = useState(phase1Enabled)
  const [shoppingBusy, setShoppingBusy] = useState(false)
  const [accountError, setAccountError] = useState('')
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const attemptedMigration = useRef(false)
  const bag = phase1Enabled ? stored : stored.filter(line => skuFor(products.find(product => product.id === line.productId), line.color, line.size))
  const unavailable = phase1Enabled ? bag.filter(line => line.availability && line.availability !== 'available').length : stored.length - bag.length
  const [overlay, setOverlay] = useState<Overlay>(null)

  const enqueue = useCallback(<T,>(work: () => Promise<T>) => {
    const result = queue.current.then(work)
    queue.current = result.catch(() => {})
    return result
  }, [])

  const refreshShopping = useCallback(async () => {
    // The first read establishes the guest cookie before any other shopping call.
    const cart = await phase1Request<{ items: ApiCartLine[] }>('/shop/cart')
    setBag(cart.items.map(toBagLine))
    const saved = await phase1Request<{ items: string[] }>('/shop/wishlist')
    setWishlist(saved.items)
    return cart.items
  }, [setBag, setWishlist])

  const refreshSession = useCallback(async () => {
    let user = null
    try { user = await phase1Request<Customer>('/customer/session') }
    catch (error) { if (!(error instanceof ApiError) || error.status !== 401) throw error }
    setCustomer(user)
    await refreshShopping()
  }, [refreshShopping])

  useEffect(() => {
    if (!phase1Enabled) return
    void enqueue(refreshSession)
      .catch(error => setAccountError(error instanceof Error ? error.message : 'Shopping is temporarily unavailable.'))
      .finally(() => setAccountLoading(false))
    const refresh = () => { void enqueue(refreshSession).catch(() => {}) }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [enqueue, refreshSession])

  useEffect(() => {
    if (!phase1Enabled || customer || accountLoading || catalogStatus !== 'ready' || attemptedMigration.current) return
    attemptedMigration.current = true
    void enqueue(async () => {
      const lines = readStorage('lc-bag').filter(isLine)
      const saved = readStorage('lc-wishlist').filter((id): id is string => typeof id === 'string')
      // Earlier connected builds could leave account-specific data in these keys.
      if (lines.some(line => line.skuId) || (!lines.length && !saved.length)) return
      await refreshShopping()
      let pending = false
      const missing = lines.map(line=>line.productId).filter(id=>!products.some(item=>item.id===id))
      const legacy = [...products, ...await selectedProducts([...new Set(missing)])]
      for (const line of lines) {
        const sku = skuFor(legacy.find(product => product.id === line.productId), line.color, line.size)
        if (!sku) { pending = true; continue }
        try {
          await phase1Request('/shop/legacy-cart/' + sku.id, payload('PUT', { quantity: line.quantity }))
          const remaining = readStorage('lc-bag').filter(isLine)
            .filter(item => lineKey(item) !== lineKey(line) || item.quantity !== line.quantity)
          localStorage.setItem('lc-bag', JSON.stringify(remaining))
        } catch { pending = true }
      }
      for (const id of saved) {
        try {
          await phase1Request('/shop/wishlist/' + encodeURIComponent(id), { method: 'PUT' })
          localStorage.setItem('lc-wishlist', JSON.stringify(readStorage('lc-wishlist').filter(value => value !== id)))
        } catch { pending = true }
      }
      await refreshShopping()
      if (pending) setAccountError('Some pieces from your previous bag or wishlist are still saved on this device. Reload to retry.')
    }).catch(() => setAccountError('Your previous shopping data is still saved on this device. Reload to retry.'))
  }, [accountLoading, catalogStatus, customer, products, enqueue, refreshShopping])

  const openOverlay = useCallback((next: Overlay) => {
    setOverlay(next)
    if (next === 'bag' && phase1Enabled) {
      setShoppingBusy(true)
      void enqueue(refreshShopping)
        .catch(error => setAccountError(error instanceof Error ? error.message : 'Your bag could not be loaded.'))
        .finally(() => setShoppingBusy(false))
    }
  }, [enqueue, refreshShopping])

  function toggleWishlist(id: string) {
    const remove = wishlist.includes(id)
    if (!phase1Enabled) {
      setWishlist(items => remove ? items.filter(item => item !== id) : [...items, id])
      return
    }
    void enqueue(async () => {
      setAccountError('')
      const result = await phase1Request<{ items: string[] }>('/shop/wishlist/' + encodeURIComponent(id),
        { method: remove ? 'DELETE' : 'PUT' })
      setWishlist(result.items)
    }).catch(error => setAccountError(error instanceof Error ? error.message : 'Your wishlist could not be saved.'))
  }

  function updateBag(work: () => Promise<void>) {
    setShoppingBusy(true)
    setAccountError('')
    void enqueue(work)
      .catch(async error => {
        setAccountError(error instanceof ApiError ? error.message : 'Your bag could not be updated. Check your connection and try again.')
        // Refresh stale price/stock after a rejected mutation.
        await enqueue(refreshShopping).catch(() => {})
      })
      .finally(() => setShoppingBusy(false))
  }

  function addToBag({ skuId, ...line }: Pick<BagLine, 'productId' | 'color' | 'size' | 'skuId'>) {
    if (phase1Enabled) {
      setOverlay('bag')
      if (!skuId) {
        setAccountError('We could not identify this size. Reload the product and try again.')
        return
      }
      updateBag(async () => {
        const result = await phase1Request<{ items: ApiCartLine[] }>('/shop/cart/lines', payload('POST', { skuId, quantity: 1 }))
        setBag(result.items.map(toBagLine))
      })
      return
    }
    setBag(lines => {
      const key = lineKey(line)
      return lines.some(item => lineKey(item) === key)
        ? lines.map(item => lineKey(item) === key ? { ...item, quantity: Math.min(item.quantity + 1, 99) } : item)
        : [...lines, { ...line, quantity: 1 }]
    })
    setOverlay('bag')
  }

  function changeQuantity(line: BagLine, quantity: number) {
    if (phase1Enabled && line.skuId) {
      const path = '/shop/cart/lines/' + line.skuId
      updateBag(async () => {
        if (quantity < 1) {
          await phase1Request(path, { method: 'DELETE' })
          setBag(items => items.filter(item => item.skuId !== line.skuId))
        } else {
          const cart = await phase1Request<{ items: ApiCartLine[] }>(path, payload('PUT', { quantity }))
          setBag(cart.items.map(toBagLine))
        }
      })
      return
    }
    setBag(lines => quantity < 1
      ? lines.filter(item => lineKey(item) !== lineKey(line))
      : lines.map(item => lineKey(item) === lineKey(line) ? { ...item, quantity: Math.min(quantity, 99) } : item))
  }

  async function authenticate(path: '/customer/session' | '/customer/register', values: Record<string, string>) {
    setAccountError('')
    await enqueue(async () => {
      const user = await phase1Request<Customer>(path, payload('POST', values))
      setBag([])
      setWishlist([])
      setCustomer(user)
      await refreshShopping()
    }).catch(error => {
      setAccountError(error instanceof Error ? error.message : 'Sign in could not be completed.')
      throw error
    })
  }

  async function signOut() {
    await enqueue(async () => {
      if (phase1Enabled) await phase1Request('/customer/session', { method: 'DELETE' })
      setBag([])
      setWishlist([])
      setCustomer(null)
      setAccountError('')
      if (phase1Enabled) await refreshShopping()
    }).catch(error => setAccountError(error instanceof Error ? error.message : 'You could not be signed out. Try again.'))
  }

  const reloadBag = () => enqueue(refreshShopping)
  return <ShopContext.Provider value={{ wishlist, toggleWishlist, bag, unavailable, addToBag, changeQuantity, clearBag: () => { if (!phase1Enabled) setBag([]) }, overlay, openOverlay, customer, accountLoading, shoppingBusy, accountError, authenticate, signOut, reloadBag, updateCustomer: setCustomer }}>
    {children}
  </ShopContext.Provider>
}

export function useShop() {
  const shop = useContext(ShopContext)
  if (!shop) throw new Error('ShopProvider is required')
  return shop
}

export const bagCount = (bag: BagLine[]) => bag.reduce((count, line) => count + line.quantity, 0)
export const linePrice = (product: Product | undefined, line: BagLine) => (line.pricePaise ?? skuFor(product, line.color, line.size)?.pricePaise ?? 0) * line.quantity / 100
export const subtotal = (bag: BagLine[], products: Product[]) => bag.reduce((total, line) =>
  total + (line.pricePaise ?? skuFor(products.find(product => product.id === line.productId), line.color, line.size)?.pricePaise ?? 0) * line.quantity, 0) / 100
export const deliveryThreshold = 10000
export const standardDeliveryFee = 250
export const shipping = (total: number) => total > 0 && total < deliveryThreshold ? standardDeliveryFee : 0
