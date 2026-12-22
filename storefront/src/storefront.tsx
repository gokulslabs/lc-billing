import { useListing } from './listing'
import { CareNav, ContactLinks, shippingSummary, useBoutique } from './boutique'
import { useState, useEffect, type FormEvent } from 'react'
import { ArrowRight, ArrowUpRight, ChevronDown, Heart, Menu, Minus, Plus, Ruler, Search, ShoppingBag, Truck, UserRound, X } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { categoryUrl, collectionUrl, matchesSearch, matchingColors, money, priceFor, productUrl, skuFor } from './catalog'
import { bagCount, deliveryThreshold, linePrice, lineKey, shipping, standardDeliveryFee, subtotal, useShop } from './shop'
import { useCatalog } from './catalog-provider'
import { Dialog, EmptyState, Photo, Wordmark } from './ui'
import { phase1Enabled } from './phase1-api'
import { useRecommendations } from './recommendations'

function useNavigation() {
  const { collections } = useCatalog()
  const links: { name: string; to: string; image?: string }[] = [
    { name: 'New arrivals', to: collectionUrl() + '?sort=new' },
    { name: 'Shop all', to: collectionUrl() },
    ...collections.filter(item => item.id !== 'shop-all').map(item => ({ name: item.name, to: collectionUrl(item.id), image: item.detail?.image })),
  ]
  return links
}

function useCategoryNavigation() {
  const { categories } = useCatalog()
  return categories.map(item => ({ name: item.name, to: categoryUrl(item.id) }))
}

export function Header() {
  const navigation = useNavigation()
  const categoryNavigation = useCategoryNavigation()
  const { bag, wishlist, openOverlay } = useShop()
  const count = bagCount(bag)
  const { pathname, search } = useLocation()
  const site=useBoutique()
  const [openMenu, setOpenMenu] = useState<'collections' | 'categories' | null>(null)
  useEffect(() => setOpenMenu(null), [pathname, search])
  const newArrivals = pathname === collectionUrl() && new URLSearchParams(search).get('sort') === 'new'

  return <header className="site-header">
    <a href="#main" className="skip-link" onClick={event => {
      const main = document.getElementById('main')
      if (!main) return
      event.preventDefault()
      main.focus()
    }}>Skip to content</a>
    {site?.editorial.announcement && <p className="boutique-announcement">{site.editorial.announcement}</p>}
    <div className="navbar page-width">
      <button type="button" className="icon-button mobile-menu" aria-label="Open menu" onClick={() => openOverlay('menu')}><Menu size={22} /></button>
      <button className="icon-button small-search" type="button" aria-label="Search" onClick={() => openOverlay('search')}><Search size={20} /></button>
      <nav aria-label="Main navigation">
        <Link to={navigation[1].to} aria-current={pathname === collectionUrl() && !newArrivals ? 'page' : undefined}>Shop all</Link>
        {navigation.length > 2 && <div className="nav-collections" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpenMenu(null)
        }} onKeyDown={event => {
          if (event.key === 'Escape') {
            setOpenMenu(null)
            event.currentTarget.querySelector('button')?.focus()
          }
        }}>
          <button type="button" aria-expanded={openMenu === 'collections'} onClick={() => setOpenMenu(openMenu === 'collections' ? null : 'collections')}>Collections <ChevronDown size={14} /></button>
          {openMenu === 'collections' && <div className="nav-options">
            {navigation.slice(2).map(item => <Link key={item.to} to={item.to} onClick={() => setOpenMenu(null)}
              aria-current={pathname === item.to ? 'page' : undefined}>
                {item.image && <Photo name={item.image} alt="" thumbnail />}
                <span>{item.name}</span><ArrowUpRight size={15} aria-hidden="true" />
              </Link>)}
          </div>}
        </div>}
        {categoryNavigation.length > 0 && <div className="nav-collections" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpenMenu(null)
        }} onKeyDown={event => {
          if (event.key === 'Escape') {
            setOpenMenu(null)
            event.currentTarget.querySelector('button')?.focus()
          }
        }}>
          <button type="button" aria-expanded={openMenu === 'categories'} onClick={() => setOpenMenu(openMenu === 'categories' ? null : 'categories')}>Categories <ChevronDown size={14} /></button>
          {openMenu === 'categories' && <div className="nav-options">
            {categoryNavigation.map(item => <Link key={item.to} to={item.to} onClick={() => setOpenMenu(null)}
              aria-current={pathname + search === item.to ? 'page' : undefined}>
              <span>{item.name}</span><ArrowUpRight size={15} aria-hidden="true" />
            </Link>)}
          </div>}
        </div>}
        <Link to={navigation[0].to} aria-current={newArrivals ? 'page' : undefined}>{navigation[0].name}</Link>
      </nav>
      <Wordmark />
      <div className="header-actions flex items-center">
        <Link className="house-nav-link" to="/our-story">Our story</Link>
        <button type="button" className="icon-button search-trigger" aria-label="Search" onClick={() => openOverlay('search')}><Search size={20} /></button>
        <Link className="icon-button header-wish" to="/wishlist" aria-label="Wishlist"><Heart size={21} fill={wishlist.length ? "currentColor" : "none"} /></Link>
        <Link className="icon-button account-trigger" to="/account" aria-label="Client account"><UserRound size={20} /></Link>
        <button type="button" className="icon-button bag-trigger" aria-label={'Shopping bag, ' + count + (count === 1 ? ' item' : ' items')}
          onClick={() => openOverlay('bag')}><ShoppingBag size={21} />{count > 0 && <span className="bag-count">{count}</span>}</button>
      </div>
    </div>
  </header>
}

export function Footer() {
  const site = useBoutique()
  const business = site?.business
  const appointment = site && !site.editorial.sections.includes('bespoke') ? collectionUrl('bespoke') : '/#bespoke-appointment'
  const navigation = useNavigation()
  return <footer className="site-footer">
    <nav className="client-services" aria-label="Boutique services">
      <div className="page-width client-services-inner">
        <Link to="/delivery"><Truck size={24} aria-hidden="true" /><span>
          <strong>{phase1Enabled ? 'Delivery information' : 'Delivery across India'}</strong><small>{phase1Enabled ? shippingSummary(site) : 'Complimentary from ' + money(deliveryThreshold)}</small>
        </span></Link>
        <Link to={appointment}><Ruler size={24} aria-hidden="true" /><span>
          <strong>Made to measure</strong><small>Explore a bespoke fitting</small>
        </span></Link>
      </div>
    </nav>
    <div className="footer-inner page-width">
      <div className="footer-grid">
        <div className="footer-brand">
          <p className="eyebrow">The boutique</p>
          <p>Indian occasionwear<br />and bespoke tailoring.</p>
          {business?.address && <address>{business.address}</address>}
          <Link to="/contact" className="footer-visit">Visit the atelier <ArrowUpRight size={15} aria-hidden="true" /></Link>
        </div>
        <div className="footer-links"><h2>Collections</h2>
          {navigation.map(item => <Link key={item.name} to={item.to}>{item.name}</Link>)}
        </div>
        <div className="footer-links"><h2>The House</h2>
          <Link to="/our-story">Our story</Link>
          <Link to={collectionUrl('bespoke')}>Made to measure</Link>
        </div>
        <div className="footer-links"><h2>Client Care</h2>
          <Link to="/delivery">Delivery information</Link>
          <Link to="/wishlist">Your wishlist</Link>
          {phase1Enabled && <Link to="/orders/guest">Find a guest order</Link>}
          <Link to="/contact">Contact</Link><Link to="/returns">Return policy</Link>
          <ContactLinks directions />
          <Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link>
          {business?.instagram&&<a href={business.instagram}>Instagram</a>}{business?.facebook&&<a href={business.facebook}>Facebook</a>}
        </div>
      </div>
      <Wordmark large />
      <div className="footer-bottom"><span>© {new Date().getFullYear()} {business?.name ?? 'Ladies Collections'}</span><span>India · INR ₹</span></div>
    </div>
  </footer>
}

function SearchDialog() {
  const { products, collections, revision } = useCatalog()
  const [query, setQuery] = useState('')
  const { openOverlay } = useShop()
  const navigate = useNavigate()
  const term = query.trim()
  const [debounced,setDebounced] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(()=>setDebounced(term),250)
    return ()=>window.clearTimeout(timer)
  },[term])
  const search = useListing(term && debounced === term ? new URLSearchParams({sort:'featured',q:term}).toString() : '',revision)
  const matches = phase1Enabled ? search.page?.items ?? [] : term ? products.filter(product => matchesSearch(product, term)) : []
  const colors = matchingColors(term, matches)
  const count = search.page?.total ?? matches.length
  const close = () => openOverlay(null)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!term) return
    close()
    navigate(collectionUrl() + '?' + new URLSearchParams({ q: term }))
  }

  return <Dialog title="Search the boutique" close={close} className="search-dialog">
    <div className="dialog-scroll">
      <form className="search-form" onSubmit={submit} role="search">
        <Search size={19} aria-hidden="true" />
        <input type="search" maxLength={160} data-initial-focus required placeholder="Try ‘organza’ or ‘lehenga’" aria-label="Search products" value={query}
          onChange={event => setQuery(event.target.value)} />
        <button className="text-link" type="submit" disabled={!term}>Search</button>
      </form>
      {term ? <div className="search-results">
        {phase1Enabled && !search.page ? <p role="status">{search.failed ? <>Search unavailable. <button className="text-link" onClick={search.retry}>Retry</button></> : 'Searching…'}</p> : <>
        <p className="eyebrow" role="status">{count ? count + (count === 1 ? ' match' : ' matches') : 'No matches'}</p>
        {matches.length ? matches.slice(0, 4).map(item => {
          const variant = item.variants.find(option => colors.includes(option.color)) ?? item.variants[0]
          return <Link to={productUrl(item.id, variant.color)} key={item.id} onClick={close}>
            <Photo name={variant.images[0]} alt="" responsive="64px" />
            <span><strong>{item.name}</strong><small>{money(priceFor(variant, ''))}</small></span><ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        }) : <><p>Try a fabric, colour or collection name.</p><Link to="/collections" onClick={close}>Shop all <ArrowRight size={16} /></Link></>}
        {!!matches.length && <button className="text-link search-all" type="button" onClick={() => { close(); navigate(collectionUrl() + '?' + new URLSearchParams({ q: term })) }}>View all results <ArrowRight size={15} aria-hidden="true" /></button>}
        </>}
      </div> : <div className="search-tags">
        <p className="eyebrow">Browse collections</p>
        <div>{collections.map(item => <Link to={collectionUrl(item.id)} key={item.id} onClick={close}>{item.name}</Link>)}</div>
      </div>}
    </div>
  </Dialog>
}

function MenuDrawer() {
  const navigation = useNavigation()
  const categoryNavigation = useCategoryNavigation()
  const { openOverlay } = useShop()
  const close = () => openOverlay(null)

  return <Dialog title="Menu" close={close} drawer className="menu-drawer">
    <div className="dialog-scroll menu-content">
      <nav aria-label="Mobile navigation" className="menu-links">
        {navigation.map(item => <Link key={item.to} to={item.to} onClick={close}>
          {item.image && <Photo name={item.image} alt="" thumbnail />}
          <span>{item.name}</span><ArrowUpRight size={19} aria-hidden="true" />
        </Link>)}
      </nav>
      {categoryNavigation.length > 0 && <nav aria-label="Shop by category" className="menu-categories">
        <p className="eyebrow">Shop by category</p>
        <div>{categoryNavigation.map(item => <Link key={item.to} to={item.to} onClick={close}>{item.name}<ArrowUpRight size={16} aria-hidden="true" /></Link>)}</div>
      </nav>}
      <nav aria-label="The house and client care" className="menu-utility">
        {phase1Enabled && <Link to="/orders/guest" onClick={close}>Track guest order</Link>}
        <Link to="/our-story" onClick={close}>Our story</Link>
        <Link to="/wishlist" onClick={close}>Wishlist</Link>
        <Link to="/account" onClick={close}>Client account</Link>
        <Link to="/contact" onClick={close}>Visit &amp; contact</Link>
      </nav>
    </div>
  </Dialog>
}

export function OrderTotals({ amount }: { amount: number }) {
  const delivery = shipping(amount)
  return <dl className="totals">
    <div><dt>Subtotal</dt><dd>{money(amount)}</dd></div>
    <div><dt>Shipping</dt><dd>{delivery ? money(delivery) : 'Complimentary'}</dd></div>
    <div className="total"><dt>Total</dt><dd>{money(amount + delivery)}</dd></div>
  </dl>
}

function BagDrawer() {
  const site = useBoutique()
  const { bag, changeQuantity, openOverlay, unavailable, accountError, shoppingBusy } = useShop()
  const count = bagCount(bag)
  const { products, status } = useCatalog()
  const source = bag.find(line => line.productId && line.availability !== 'archived')?.productId
  const recommendations = useRecommendations(source)
  const inBag = new Set(bag.map(line => line.productId))
  const suggestions = [...recommendations.related, ...recommendations.upgrades]
    .filter((item, index, items) => !inBag.has(item.id) && items.findIndex(row => row.id === item.id) === index).slice(0, 2)
  const amount = subtotal(bag, products)
  const remaining = Math.max(0, deliveryThreshold - amount)
  const close = () => openOverlay(null)

  return <Dialog title={'Shopping Bag' + (count ? ' (' + count + ')' : '')} close={close} drawer className="bag-drawer">
    {accountError && <p className="stock-status" role="alert">{accountError}</p>}
    {unavailable > 0 && status === 'ready' && <p className="stock-status" role="status">Some pieces in your bag are unavailable.</p>}
    {shoppingBusy && <p className="stock-status" role="status" aria-live="polite">Updating your bag…</p>}
    {bag.length ? <>
      {phase1Enabled ? <div className="delivery-progress"><p>{shippingSummary(site)}</p></div> : <div className="delivery-progress">
        <p role="status"><Truck size={17} aria-hidden="true" />{remaining
          ? <span><strong>{money(remaining)} more</strong> for complimentary delivery</span>
          : <span>Complimentary delivery on this bag</span>}</p>
        {remaining > 0 && <progress aria-label="Progress toward complimentary delivery" value={amount} max={deliveryThreshold} />}
      </div>}
      <div className="dialog-scroll bag-lines">
        {bag.map(line => {
          const product = products.find(item => item.id === line.productId)
          const variant = product?.variants.find(item => item.color === line.color)
          const name = line.productName ?? product?.name ?? 'Saved piece'
          const canVisit = !!line.color && (phase1Enabled ? !!line.productId && line.availability !== 'archived' : !!product)
          const image = line.image || variant?.images[0] || ''
          const availability = line.availability ?? (skuFor(product, line.color, line.size)?.available ? 'available' : 'out_of_stock')
          return <article className="bag-line" key={lineKey(line)}>
            {canVisit ? <Link to={productUrl(line.productId, line.color)} onClick={close}><Photo name={image} alt={name} /></Link> : (image ? <Photo name={image} alt={name} /> : <span aria-hidden="true" />)}
            <div className="bag-line-info">
              {canVisit ? <Link to={productUrl(line.productId, line.color)} onClick={close}>{name}</Link> : <strong>{name}</strong>}
              <p>{line.color && line.size && line.color + ' · ' + line.size + ' · '}{availability === 'archived' ? 'No longer listed' : availability === 'unavailable' ? 'Unavailable' : availability === 'out_of_stock' ? 'Out of stock' : 'In stock'}</p>
              {availability === 'available' && line.available !== undefined && line.quantity > line.available && <p className="stock-status" role="status">Only {line.available} {line.available === 1 ? 'piece is' : 'pieces are'} available. Reduce the quantity to continue.</p>}
              {line.priceChanged && <p className="stock-status" role="status">Price changed{line.priceAtAddPaise != null && <> from {money(line.priceAtAddPaise / 100)}</>}{line.pricePaise != null && <> to {money(line.pricePaise / 100)} each</>}.</p>}
              <span>{money(linePrice(product, line))}{line.quantity > 1 && line.pricePaise != null && <small> · {money(line.pricePaise / 100)} each</small>}</span>
              <div className="quantity" role="group" aria-label={'Quantity for ' + name + ', ' + line.color + ', ' + line.size}>
                <button type="button" disabled={line.quantity === 1 || shoppingBusy} aria-label={'Decrease quantity of ' + name} onClick={() => changeQuantity(line, line.quantity - 1)}><Minus size={14} /></button>
                <span aria-live="polite">{line.quantity}</span>
                <button type="button" disabled={shoppingBusy || line.quantity === 99 || availability !== 'available' || (line.available !== undefined && line.quantity >= line.available)} aria-label={'Increase quantity of ' + name} onClick={() => changeQuantity(line, line.quantity + 1)}><Plus size={14} /></button>
              </div>
            </div>
            <button type="button" className="icon-button remove-line" disabled={shoppingBusy} aria-label={'Remove ' + name + ' from bag'} onClick={() => changeQuantity(line, 0)}><X size={17} /></button>
          </article>
        })}
        {!!suggestions.length && <section className="bag-recommendations" aria-labelledby="bag-recommendations-title">
          <h3 id="bag-recommendations-title">You may also like</h3>
          <div className="bag-recommendation-list">{suggestions.map(item => {
            const variant = item.variants.find(row => row.skus.some(sku => sku.available)) ?? item.variants[0]
            return <Link key={item.id} to={productUrl(item.id, variant.color)} onClick={close}>
              <Photo name={variant.images[0]} alt="" thumbnail />
              <span><strong>{item.name}</strong><small>From {money(item.price)}</small><em>View piece <ArrowRight size={14} aria-hidden="true" /></em></span>
            </Link>
          })}</div>
        </section>}
      </div>
      <div className="dialog-actions bag-actions">
        {phase1Enabled ? <dl className="totals"><div className="total"><dt>Pieces subtotal</dt><dd>{money(amount)}</dd></div></dl> : <OrderTotals amount={amount} />}
        <p className="bag-note">Review delivery and the final total at checkout.</p>
        <Link to="/checkout" className="button primary" onClick={close}>{phase1Enabled ? 'Checkout' : 'Demo Checkout'} <ArrowRight size={17} aria-hidden="true" /></Link>
        <button type="button" className="text-link" onClick={close}>Continue shopping</button>
      </div>
    </> : shoppingBusy ? <div className="empty-state drawer-empty" role="status"><ShoppingBag size={34} strokeWidth={1.1} /><h3>One moment</h3><p>Checking this size and saving it to your bag.</p></div> : <div className="empty-state drawer-empty">
      <ShoppingBag size={34} strokeWidth={1.1} />
      <h3>Your bag is empty</h3>
      <p>Explore the collection to find something for your next occasion.</p>
      <Link to={collectionUrl()} className="button primary" onClick={close}>Continue shopping</Link>
    </div>}
  </Dialog>
}

export function ShopOverlay() {
  const { overlay } = useShop()
  if (overlay === 'search') return <SearchDialog />
  if (overlay === 'bag') return <BagDrawer />
  if (overlay === 'menu') return <MenuDrawer />
  return null
}

export function Delivery() {
  const site = useBoutique()
  const policy = site?.business.delivery
  return <>
    <section className="page-width order-page narrow policy-page">
      <p className="eyebrow">Client care</p><h1>Delivery information</h1>
      <CareNav />
      <div className="delivery-info" aria-label="Shipping and dispatch">
      {!phase1Enabled && <><h2>Dispatch times</h2>
      <p>Sarees and suits dispatch in 3–5 business days. Lehengas dispatch in 7–10 business days. For made-to-measure pieces, allow 4–6 weeks after measurements are confirmed.</p></>}
      <h2>Shipping</h2>
      {phase1Enabled ? <>
        <p>{shippingSummary(site)}</p>
        {site?.shipping && <p>Enter your PIN code at checkout to confirm service and the final fee. Dispatch times are listed on each product page.</p>}
        {policy && <p className="boutique-copy">{policy}</p>}
        <Link className="text-link" to="/returns">Returns and exchanges</Link>
      </> : <>
      <p>Delivery within India costs {money(standardDeliveryFee)} and is complimentary on orders of {money(deliveryThreshold)} or more. The bag shows the shipping charge before checkout.</p>
      <h2>Demo orders</h2>
      <p>Orders placed through the demo checkout are simulations. They do not arrange delivery or take payment.</p></>}
      </div>
      <div className="contact-links"><Link to="/contact">Contact the atelier</Link><ContactLinks /></div>
      <Link className="text-link" to={collectionUrl()}>Browse the collections</Link>
    </section>
  </>
}

export function EmptyBagPage() {
  return <EmptyState icon={<ShoppingBag size={30} strokeWidth={1.2} />} title="Your bag is empty"
    description="Add a piece to your bag to try the demo checkout." action="Continue shopping" />
}
