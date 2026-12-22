import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom'
import '@fontsource-variable/bricolage-grotesque'
import '@fontsource-variable/cormorant-garamond'
import '@fontsource-variable/cormorant-garamond/wght-italic.css'
import './styles.css'
import './storefront.css'
import { BoutiqueProvider, MyFittings, PolicyPage, useBoutique } from './boutique'
import { Collection, NotFound } from './collection'
import { Home, Story } from './home'
import { ProductPage } from './product'
import { Footer, Header, ShopOverlay, Delivery } from './storefront'
import { ShopProvider, useShop } from './shop'
import { CatalogNotice, CatalogProvider } from './catalog-provider'
import { phase1Enabled } from './phase1-api'
import { SamplePage } from './sample-store'

const Account = lazy(async () => ({ default: (await import('./account')).Account }))
const Checkout = lazy(async () => ({ default: (await import('./checkout')).Checkout }))
const Wishlist = lazy(async () => ({ default: (await import('./checkout')).Wishlist }))
const CustomerOrders = lazy(async () => ({ default: (await import('./orders')).CustomerOrders }))
const GuestOrder = lazy(async () => ({ default: (await import('./orders')).GuestOrder }))


function App() {
  const { pathname, search, hash } = useLocation()
  const main = useRef<HTMLElement>(null)
  const previousPath = useRef(pathname)
  const { openOverlay } = useShop()
  const brand = useBoutique()?.business.name ?? 'Ladies Collections'

  useLayoutEffect(() => {
    const target = hash && document.getElementById(hash.slice(1))
    if (target) target.scrollIntoView()
    else if (!pathname.startsWith('/collections') || !phase1Enabled) window.scrollTo(0, 0)
  }, [pathname, hash])

  useEffect(() => {
    openOverlay(null)
    if (previousPath.current !== pathname) {
      const target = hash && document.getElementById(hash.slice(1))
      if (target) target.focus({ preventScroll: true })
      else main.current?.focus({ preventScroll: true })
      previousPath.current = pathname
    }
  }, [openOverlay, pathname, hash])

  useEffect(() => {
    const element = main.current
    if (!element) return
    const homeTitle = document.getElementById('root')?.dataset.homeTitle
    const syncTitle = () => {
      if (pathname === '/' && homeTitle) {
        document.title = homeTitle
        return
      }
      const title = element.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim()
      const next = title ? title + ' — ' + brand : brand
      if (document.title !== next) document.title = next
    }
    syncTitle()
    // Lazy routes and product data can supply a heading after navigation.
    const observer = new MutationObserver(syncTitle)
    observer.observe(element, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [pathname, search, brand])

  return <div className="storefront">
    {import.meta.env.VITE_SAMPLE_PREVIEW === '1' && <p className="sample-banner">Local preview · Sample products and orders</p>}
    <Header />
    <main ref={main} id="main" tabIndex={-1}>
      <CatalogNotice />
      <Suspense fallback={<p role="status" className="account-loading">Loading…</p>}><Routes>
        <Route index element={<Home />} />
        <Route path="/collections/:category?" element={<Collection />} />
        <Route path="/sample/:id" element={<SamplePage />} />
        <Route path="/product/:id" element={<ProductPage />} />
        <Route path="/wishlist" element={<Wishlist />} />
        <Route path="/account" element={<Account />} />
        <Route path="/account/login" element={<Account />} />
        <Route path="/account/register" element={<Account />} />
        {phase1Enabled && <>
          <Route path="/account/forgot" element={<Account />} />
          <Route path="/account/reset" element={<Account />} />
          <Route path="/account/fittings" element={<MyFittings />} />
          <Route path="/account/orders/:reference?" element={<CustomerOrders />} />
          <Route path="/orders/guest/:reference?" element={<GuestOrder />} />
        </>}
        <Route path="/checkout" element={<Checkout />} />
        <Route path="/our-story" element={<Story />} />
        <Route path="/delivery" element={<Delivery />} />
        {(['privacy','terms','returns','contact'] as const).map(page=><Route key={page} path={'/'+page} element={<PolicyPage page={page} />} />)}
        <Route path="*" element={<NotFound />} />
      </Routes></Suspense>
    </main>
    <Footer />
    <ShopOverlay />
  </div>
}

function Site() {
  return <BoutiqueProvider><CatalogProvider enabled><ShopProvider><App /></ShopProvider></CatalogProvider></BoutiqueProvider>
}

createRoot(document.getElementById('root')!).render(<BrowserRouter><Site /></BrowserRouter>)
