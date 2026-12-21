import { useBoutique } from './boutique'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Heart, Plus, X } from 'lucide-react'
import { imagePath, money, priceFor, productUrl, skuFor, type Product, type Variant } from './catalog'
import { useShop } from './shop'
import { useCatalog } from './catalog-provider'
import { ProductOptions, useProductSize } from './product-options'

export function Wordmark({ large = false }: { large?: boolean }) {
  const brand=useBoutique()?.business
  const custom = brand?.name && brand.name !== 'Ladies Collections'
  const className = 'wordmark' + (large ? ' wordmark-large' : '') + (custom ? ' wordmark-custom' : '')
  return <Link className={className} to="/" aria-label={(brand?.name ?? 'Ladies Collections') + ' home'}>
    {!large&&brand?.logo ? <img className="boutique-logo" src={imagePath(brand.logo.image)} alt={brand.logo.alt} /> : brand?.name ?? 'Ladies Collections'}
  </Link>
}

export function Photo({ name, alt, className, eager = false, responsive = false, thumbnail = false, onLoad }: {
  name: string; alt: string; className?: string; eager?: boolean; responsive?: boolean | string; thumbnail?: boolean; onLoad?: () => void
}) {
  const editorial = name.startsWith('silk-')
  const wide = name === 'silk-weave'
  const variant = name === 'lavender' || name === 'mulberry'
  const smallWidth = wide ? 720 : editorial ? 520 : 340
  const fullWidth = wide ? 1600 : editorial ? 1000 : variant ? 615 : 504
  const uploaded = name.startsWith('/api/')
  const hasSmallAsset = editorial || /^(champagne|lavender|mulberry|peach|plum|rose|sage|wine)$/.test(name)
  const sourceSet = uploaded ? name.replace(/\/full$/, '/thumb') + ' 480w, ' + name + ' 1800w'
    : hasSmallAsset ? imagePath(name + '-sm') + ' ' + smallWidth + 'w, ' + imagePath(name) + ' ' + fullWidth + 'w' : undefined
  const sizes = typeof responsive === 'string' ? responsive : '(max-width: 700px) 50vw, (max-width: 1600px) 31vw, 480px'
  return <img src={thumbnail && uploaded ? name.replace(/\/full$/, '/thumb') : imagePath(name)} alt={alt} className={className} draggable={false}
    srcSet={responsive ? sourceSet : undefined}
    sizes={responsive && sourceSet ? sizes : undefined} loading={eager ? 'eager' : 'lazy'} decoding="async"
    fetchPriority={eager ? 'high' : undefined} onLoad={onLoad} />
}

export function WishButton({ product, className = '' }: { product: Product; className?: string }) {
  const { wishlist, toggleWishlist } = useShop()
  const saved = wishlist.includes(product.id)
  return <button className={'icon-button wish-button ' + className} type="button" aria-pressed={saved}
    aria-label={(saved ? 'Remove ' : 'Save ') + product.name + (saved ? ' from wishlist' : ' to wishlist')}
    onClick={() => toggleWishlist(product.id)}>
    <Heart size={17} fill={saved ? 'currentColor' : 'none'} />
  </button>
}

export function ProductCard({ product, colors = [], eligible, eager = false }: {
  product: Product; colors?: string[]; eligible?: Variant['skus']; eager?: boolean
}) {
  const [quickShop, setQuickShop] = useState(false)
  const [showAlternate, setShowAlternate] = useState(false)
  const [loadedAlternate, setLoadedAlternate] = useState<string>()
  const [picked, setPicked] = useState<string>()
  const matches = eligible ?? product.variants.flatMap(item => item.skus)
  const variants = product.variants.filter(item => matches.some(sku => sku.color === item.color))
  const selected = variants.find(item => item.color === picked)
  const variant = selected ?? variants.find(item => colors.includes(item.color))
    ?? variants.find(item => matches.some(sku => sku.color === item.color && sku.available)) ?? variants[0] ?? product.variants[0]
  // Keep listing prices comparable until the shopper previews a specific colour.
  const stock = selected ? matches.filter(sku => sku.color === selected.color) : matches
  const pricePaise = Math.min(...stock.map(sku => sku.pricePaise))
  const soldOut = !stock.some(item => item.available)
  const href = productUrl(product.id, variant.color)
  const detail = variant.images.find((name, index) => index > 0 &&
    (name.endsWith('-detail') || /close[ -]?up|fabric detail|embroidery detail|weave detail/i.test(variant.alt[index] ?? '')))
  const alternate = detail ?? variant.images[2] ?? variant.images[1]
  return <article className="product-card min-w-0">
    <div className="product-card-media">
      <Link to={href} aria-label={product.name} onPointerEnter={event => {
        if (event.pointerType === 'mouse' && matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches) {
          setShowAlternate(true)
        }
      }}>
        <Photo name={variant.images[0]} alt={variant.alt[0] || product.name + ' in ' + variant.color} responsive eager={eager} />
        {showAlternate && alternate && alternate !== variant.images[0] && <Photo key={alternate} name={alternate} alt="" className={'hover-photo' + (loadedAlternate === alternate ? ' is-loaded' : '')}
          onLoad={() => setLoadedAlternate(alternate)} responsive />}
      </Link>
      {soldOut && <span className="card-stock">Sold out</span>}
      <WishButton product={product} />
    </div>
    <div className="product-card-copy">
      <h3><Link to={href}>{product.name}</Link></h3>
      {product.subtitle && product.subtitle !== product.name && <p>{product.subtitle}</p>}
      <div className="product-card-meta">
        <span className="product-card-price" aria-live="polite">
          {stock.some(item => item.pricePaise > pricePaise) && 'From '}{money(pricePaise / 100)}
          {stock.some(sku => sku.pricePaise === pricePaise && sku.regularPaise !== undefined) && <small className="boutique-sale">Sale</small>}
        </span>
        {variants.length > 1 && <div className="product-card-swatches" role="group" aria-label="Preview colour">
          {variants.map(item => <button key={item.color} type="button" className="mini-swatch"
            title={item.color} aria-label={item.color} aria-pressed={item.color === variant.color}
            onClick={() => { setPicked(item.color); setShowAlternate(false) }}>
            <span style={{ backgroundColor: item.hex }} />
          </button>)}
        </div>}
      </div>
      {soldOut ? <Link className="quick-shop-trigger" to={href}>View details</Link> : <button className="quick-shop-trigger" type="button" onClick={() => setQuickShop(true)}
        aria-label={'Quick shop ' + product.name} aria-haspopup="dialog">
        Quick shop <Plus size={15} aria-hidden="true" />
      </button>}
    </div>
    {quickShop && <QuickShop product={product} initialVariant={variant} close={() => setQuickShop(false)} />}
  </article>
}

function QuickShop({ product, initialVariant, close }: { product: Product; initialVariant: Variant; close: () => void }) {
  const [color, setColor] = useState(initialVariant.color)
  const variant = product.variants.find(item => item.color === color) ?? initialVariant
  const selection = useProductSize(variant)
  const { status } = useCatalog()
  const sku = skuFor(product, color, selection.size)
  const available = variant.skus.some(item => item.available)
  const blocked = status === 'error' || !available || (!!selection.size && !sku?.available)
  const { addToBag } = useShop()

  function add() {
    if (!selection.validateSize() || blocked) return
    close()
    addToBag({ productId: product.id, color, size: selection.size, skuId: sku?.id })
  }

  return <Dialog title={product.name} close={close} className="quick-shop-dialog">
    <div className="dialog-scroll quick-shop-body">
      <Photo name={variant.images[0]} alt={product.name + ' in ' + color} eager responsive="(max-width: 560px) 33vw, 370px" />
      <div className="quick-shop-details">
        <div className="quick-shop-intro">
          <p className="product-subtitle">{product.subtitle}</p>
          <p className="product-price">{money(priceFor(variant, selection.size))}</p>
        </div>
        <ProductOptions product={product} variant={variant} selection={selection} onColor={setColor} />
        {blocked && <p className="stock-status" role="status">{status === 'error' ? 'Availability is temporarily unavailable' : 'Out of stock'}</p>}
        <button type="button" className="button primary" disabled={blocked} onClick={add}>Add to Bag</button>
        <Link className="text-link" to={productUrl(product.id, color)} onClick={close}>View full details</Link>
      </div>
    </div>
  </Dialog>
}

export function Dialog({ title, children, close, drawer = false, className = '' }: {
  title: string; children: ReactNode; close: () => void; drawer?: boolean; className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useEffect(() => {
    const dialog = ref.current
    const previous = document.activeElement
    const previousOverflow = document.body.style.overflow
    dialog?.showModal()
    dialog?.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    document.body.style.overflow = 'hidden'
    return () => {
      dialog?.close()
      document.body.style.overflow = previousOverflow
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  return <dialog ref={ref} aria-labelledby={heading}
    className={(drawer ? 'dialog drawer ' : 'dialog ') + className}
    onCancel={event => { event.preventDefault(); close() }} onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="dialog-shell">
      <div className="dialog-title">
        <h2 id={heading}>{title}</h2>
        <button className="icon-button" type="button" aria-label={'Close ' + title} onClick={close}><X size={21} /></button>
      </div>
      {children}
    </div>
  </dialog>
}

export function EmptyState({ icon, title, description, action = 'Explore the collection', href = '/collections' }: {
  icon: ReactNode; title: string; description: string; action?: string; href?: string
}) {
  return <div className="empty-state">
    <div className="empty-icon">{icon}</div>
    <h2>{title}</h2>
    <p>{description}</p>
    <Link className="button primary" to={href}>{action}</Link>
  </div>
}
