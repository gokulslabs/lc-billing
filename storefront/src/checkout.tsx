import { useSelected } from './listing'
import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { Check, Heart } from 'lucide-react'
import { collectionUrl, money } from './catalog'
import { bagCount, linePrice, lineKey, shipping, subtotal, useShop } from './shop'
import { useCatalog } from './catalog-provider'
import { EmptyBagPage, OrderTotals } from './storefront'
import { EmptyState, Photo, ProductCard } from './ui'
import { phase1Enabled } from './phase1-api'
import { LiveCheckout } from './orders'

export function Wishlist() {
  const { products: fallback, status, revision, refresh } = useCatalog()
  const { wishlist, accountLoading, accountError } = useShop()
  const { items: products, loading, failed } = useSelected(wishlist, fallback, revision)
  if (failed) return <p className="account-loading" role="alert">Your wishlist could not load. <button className="text-link" onClick={refresh}>Try again</button></p>
  if (loading || status === 'loading' || accountLoading) return <p className="account-loading" role="status">Opening your wishlist…</p>
  const saved = wishlist.flatMap(id => products.find(product => product.id === id) ?? [])
  return <>
    <section className="page-intro collection-intro">
      <h1>Your <em>wishlist</em></h1>
      <Link className="text-link" to="/collections">Continue shopping</Link>
    </section>
    {accountError && <p className="stock-status page-width" role="alert">{accountError}</p>}
    <section className="wishlist-page page-width" aria-label="Saved pieces">
      {saved.length < wishlist.length && <p className="order-notice" role="status">Some saved pieces are no longer listed.</p>}
      {saved.length ? <>
        <p className="results-count" role="status">{saved.length} saved {saved.length === 1 ? 'piece' : 'pieces'}</p>
        <div className="product-grid home-products grid grid-cols-2 lg:grid-cols-4">
          {saved.map(product => <ProductCard product={product} key={product.id} />)}
        </div>
      </> : <EmptyState icon={<Heart size={30} strokeWidth={1.2} />} title={wishlist.length ? 'No listed pieces' : 'Your wishlist is empty'}
        description="Tap the heart on a piece you love to save it here." />}
    </section>
  </>
}

export function Checkout() {
  return phase1Enabled ? <LiveCheckout /> : <DemoCheckout />
}

function DemoCheckout() {
  const { products, status } = useCatalog()
  const { bag, clearBag, openOverlay } = useShop()
  const [order, setOrder] = useState<{ reference: string; count: number; total: number } | null>(null)
  const amount = subtotal(bag, products)
  const confirmation = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (order) confirmation.current?.focus({ preventScroll: true })
  }, [order])

  function fillSampleDetails(event: MouseEvent<HTMLButtonElement>) {
    const fields = event.currentTarget.form?.elements
    const sample = {
      name: 'Asha Mehta', email: 'asha@example.com', address: '12 Sample Lane',
      city: 'Mumbai', state: 'Maharashtra', pin: '400001',
    }
    for (const [name, value] of Object.entries(sample)) {
      const input = fields?.namedItem(name)
      if (input instanceof HTMLInputElement && !input.value) input.value = value
    }
  }

  function placeOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const reference = 'LC-DEMO-' + crypto.randomUUID().slice(0, 8).toUpperCase()
    setOrder({ reference, count: bagCount(bag), total: amount + shipping(amount) })
    clearBag()
    window.scrollTo(0, 0)
  }

  if (order) return <div className="empty-state checkout-success page-width">
    <div className="empty-icon"><Check size={29} strokeWidth={1.5} /></div>
    <p className="eyebrow">Demo order complete</p>
    <h1 ref={confirmation} tabIndex={-1}>Thank you.</h1>
    <p>{order.count} {order.count === 1 ? 'piece' : 'pieces'} · {money(order.total)}</p>
    <p>Reference {order.reference}</p>
    <p>This was a demo order. No payment was collected and nothing will be shipped.</p>
    <Link className="button primary" to={collectionUrl()}>Continue shopping</Link>
  </div>

  if (status === 'loading') return null
  if (!bag.length) return <EmptyBagPage />

  return <div className="checkout-page page-width">
    <section className="page-intro narrow">
      <p className="eyebrow">Ladies Collections</p>
      <h1>Demo Checkout</h1>
      <p>Preview your order with sample delivery details.</p>
    </section>
    <div className="checkout-layout grid lg:grid-cols-2">
      <form className="checkout-form" onSubmit={placeOrder}>
        <div className="checkout-form-heading">
          <h2>Delivery details</h2>
          <button type="button" className="text-link" onClick={fillSampleDetails}>Use sample details</button>
        </div>
        <label>Full name<input name="name" required autoComplete="off" minLength={2} maxLength={100} pattern=".*\S.*" /></label>
        <label>Email address<input name="email" type="email" required autoComplete="off" maxLength={254} /></label>
        <label>Street address<input name="address" required autoComplete="off" minLength={3} maxLength={200} pattern=".*\S.*" /></label>
        <div className="grid sm:grid-cols-2 gap-4">
          <label>City<input name="city" required autoComplete="off" maxLength={100} pattern=".*\S.*" /></label>
          <label>State or union territory<input name="state" required autoComplete="off" maxLength={100} pattern=".*\S.*" /></label>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <label>PIN code<input name="pin" required inputMode="numeric" autoComplete="off" maxLength={6} pattern="[1-9][0-9]{5}" title="Enter a six-digit Indian PIN code." /></label>
          <div className="checkout-country"><span>Country</span><p>India</p></div>
        </div>
        <p className="checkout-demo-note">Demo orders simulate payment and delivery.</p>
        <button type="submit" className="button primary">Place Demo Order</button>
      </form>
      <section className="checkout-summary" aria-labelledby="summary-title">
        <div className="summary-heading"><h2 id="summary-title">Order summary</h2><button type="button" className="text-link" onClick={() => openOverlay('bag')}>Edit bag</button></div>
        {bag.map(line => {
          const product = products.find(item => item.id === line.productId)!
          const variant = product.variants.find(item => item.color === line.color)!
          return <div className="summary-line" key={lineKey(line)}>
            <Photo name={variant.images[0]} alt="" />
            <div><strong>{product.name}</strong><p>{line.color} · {line.size} · Qty {line.quantity}</p></div>
            <span>{money(linePrice(product, line))}</span>
          </div>
        })}
        <OrderTotals amount={amount} />
      </section>
    </div>
  </div>
}
