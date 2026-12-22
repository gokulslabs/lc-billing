import { useSelected } from './listing'
import { shippingSummary, useBoutique } from './boutique'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Maximize2, Minus, Plus, Scissors, Truck } from 'lucide-react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { collectionUrl, fromApi, money, priceFor, skuFor, type Product } from './catalog'
import { NotFound } from './collection'
import { Dialog, Photo, ProductCard, WishButton } from './ui'
import { deliveryThreshold, standardDeliveryFee, useShop } from './shop'
import { ProductOptions, useProductSize } from './product-options'
import { useCatalog } from './catalog-provider'
import { ApiError, phase1Enabled, phase1Request } from './phase1-api'
import type { PublicProduct } from '../api/catalog/contracts'

function SizeGuide({ product, close }: { product: Product; close: () => void }) {
  return <Dialog title="Size guide" close={close}>
    <div className="dialog-scroll size-guide">
      {product.sizeGuide && <p>{product.sizeGuide}</p>}
      {!!product.sizeChart.length && <table>
        <thead><tr><th scope="col">Size</th><th scope="col">Bust</th><th scope="col">Waist</th><th scope="col">Hip</th></tr></thead>
        <tbody>{product.sizeChart.map(row => <tr key={row.size}>
          <th scope="row">{row.size}</th><td>{row.bust}</td><td>{row.waist}</td><td>{row.hip}</td>
        </tr>)}</tbody>
      </table>}
    </div>
  </Dialog>
}

function ProductDetails({ product }: { product: Product }) {
  const { products: feed, collections, categories, revision } = useCatalog()
  const boutique=useBoutique()
  const [params, setParams] = useSearchParams()
  const color = params.get('color')
  const variant = product.variants.find(item => item.color === color) ?? product.variants[0]
  const [activeImage, setActiveImage] = useState<number>(0)
  const selection = useProductSize(variant)
  const { size } = selection
  const sku = skuFor(product, variant.color, size)
  const price = priceFor(variant, size)
  const addDisabled = (!!size && !sku?.available) || !variant.skus.some(item => item.available)
  const stockMessage = size ? (sku?.available ? 'In stock' : 'Out of stock')
      : variant.skus.some(item => item.available) ? 'Select a size to check availability' : 'Out of stock'
  const [dialog, setDialog] = useState<'size' | 'gallery' | null>(null)
  const [zoom, setZoom] = useState(false)
  const { addToBag } = useShop()
  const general = product.collection === 'shop-all'
  const groupName = general
    ? categories.find(item => item.id === product.category)?.name ?? 'Shop all'
    : collections.find(item => item.id === product.collection)?.name ?? product.collection
  const groupUrl = general
    ? categories.some(item => item.id === product.category) ? collectionUrl() + '?' + new URLSearchParams({category: product.category}) : collectionUrl()
    : collectionUrl(product.collection)
  const manual=boutique?.editorial.related.find(row=>row.product===product.id)?.items ?? []
  const {items: selected} = useSelected(manual,[],revision)
  const products = [...selected,...feed]
  const related = [...manual.flatMap(slug=>products.filter(item=>item.id===slug)), ...products.filter(item => item.category === product.category), ...products.filter(item => item.category !== product.category)]
    .filter((item,index,items) => item.id !== product.id && items.findIndex(row=>row.id===item.id)===index).slice(0, 4)
  const imageIndex = Math.min(activeImage, variant.images.length - 1)
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null)
  const didSwipe = useRef(false)

  function imageLabel(index: number) {
    if (variant.alt[index]) return variant.alt[index]
    if (index === 1) return 'Fabric and embroidery detail'
    if (index === 2) return 'Editorial view of ' + product.name
    return product.name + ' in ' + variant.color
  }

  function cycleImage(offset: number) {
    setZoom(false)
    setActiveImage((imageIndex + offset + variant.images.length) % variant.images.length)
  }

  function endSwipe(event: PointerEvent<HTMLButtonElement>) {
    const start = swipe.current
    swipe.current = null
    if (!start || start.id !== event.pointerId) return
    const x = event.clientX - start.x
    const y = event.clientY - start.y
    if (Math.abs(x) < 44 || Math.abs(x) <= Math.abs(y) * 1.5) return
    didSwipe.current = true
    cycleImage(x < 0 ? 1 : -1)
  }

  function add() {
    if (!selection.validateSize() || addDisabled) return
    addToBag({ productId: product.id, color: variant.color, size, skuId: sku?.id })
  }

  return <>
    <div className="product-page page-width">
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to="/">Home</Link><ChevronRight size={13} /><Link to={groupUrl}>{groupName}</Link>
        <ChevronRight size={13} /><span aria-current="page">{product.name}</span>
      </nav>
      <div className="product-layout grid lg:grid-cols-2">
        <div className="gallery">
          <div className="thumbnails" role="group" aria-label="Product photos">
            {variant.images.map((name, index) => <button className="thumbnail" key={name + index} type="button"
              aria-label={'Show ' + imageLabel(index)} aria-pressed={index === imageIndex} onClick={() => setActiveImage(index)}>
              <Photo name={name} alt="" thumbnail />
            </button>)}
          </div>
          <div className="gallery-main">
            <WishButton product={product} className="gallery-wish" />
            <button type="button" className="gallery-open"
              onPointerDown={event => {
                didSwipe.current = false
                if (event.pointerType === 'touch' && event.isPrimary && variant.images.length > 1) {
                  swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
                }
              }}
              onPointerUp={endSwipe}
              onPointerCancel={() => { swipe.current = null }}
              onClick={event => {
                if (didSwipe.current && event.detail > 0) return
                setZoom(false)
                setDialog('gallery')
              }}
              aria-label="Open image gallery">
              <Photo name={variant.images[imageIndex]} alt={imageLabel(imageIndex)} eager />
              <span className="gallery-zoom" aria-hidden="true"><Maximize2 size={17} /></span>
            </button>
          </div>
          <div className="gallery-caption" aria-live="polite">
            <span>{variant.color}</span>
            <div className="photo-step">
              {variant.images.length > 1 && <button className="icon-button" type="button" aria-label="Previous photo" onClick={() => cycleImage(-1)}><ChevronLeft size={17} /></button>}
              <span>{imageIndex + 1} of {variant.images.length}</span>
              {variant.images.length > 1 && <button className="icon-button" type="button" aria-label="Next photo" onClick={() => cycleImage(1)}><ChevronRight size={17} /></button>}
            </div>
          </div>
        </div>
        <div className="product-info">
          <Link className="eyebrow product-category" to={groupUrl}>{groupName}</Link>
          <h1>{product.name}</h1>
          {product.subtitle && product.subtitle !== product.name && <p className="product-subtitle">{product.subtitle}</p>}
          <div className="product-price">{money(price)} {sku?.regularPaise!==undefined&&<><del>{money(sku.regularPaise/100)}</del> <small className="boutique-sale">Sale</small></>} <span>Inclusive of taxes</span></div>
          <ProductOptions product={product} variant={variant} selection={selection}
            onSizeGuide={product.sizeGuide || product.sizeChart.length ? () => setDialog('size') : undefined} onColor={color => {
              setActiveImage(0)
              setParams({ color }, { replace: true, preventScrollReset: true })
            }} />
          {phase1Enabled && <p className="stock-status" data-stock={addDisabled ? 'out' : size ? 'in' : 'choose'} role="status">{stockMessage}</p>}
          <div className="add-row">
            <button type="button" className="button primary" disabled={addDisabled} onClick={add}>Add to Bag</button>
            <WishButton product={product} className="product-wish" />
          </div>
          {product.dispatch && <p className="dispatch"><Truck size={17} /> {product.dispatch.split('. ')[0]}</p>}
          <p className="product-description">{product.description}</p>
          <div className="product-accordions">
            <details>
              <summary>Fabric &amp; care <ChevronDown size={17} /></summary>
              <p>{product.fabric}</p><p>{product.care}</p>
            </details>
            <details>
              <summary>Delivery &amp; returns <ChevronDown size={17} /></summary>
              <p>{product.dispatch}</p><p>{phase1Enabled ? shippingSummary(boutique) : 'Shipping within India is ' + money(standardDeliveryFee) + ' and complimentary from ' + money(deliveryThreshold) + '.'}</p>
              <p><Link className="text-link" to="/returns">Read the return policy</Link></p>
            </details>
            {product.category === 'bespoke' && <details>
              <summary>Bespoke fitting <Scissors size={17} /></summary>
              <p>We use your bust, waist and hip measurements and preferred garment length for the first fitting. Allow approximately {boutique?.leadDays ?? 35} days after the fitting.</p>
            </details>}
          </div>
        </div>
      </div>
      <div className="sticky-add">
        <div className="sticky-add-price">
          <span>{money(price)}</span>
          {size && <small>{product.sizes.length === 1 ? size : 'Size ' + size}</small>}
        </div>
        <button type="button" className="button primary" disabled={addDisabled} onClick={add}>Add to Bag</button>
      </div>
    </div>
    {!!related.length && <section className="related page-width" aria-labelledby="related-title">
      <div className="section-heading"><h2 id="related-title">You may also like</h2>
        <Link to={groupUrl} className="text-link">Shop {groupName.toLowerCase()}</Link></div>
      <div className="product-grid home-products grid grid-cols-2 lg:grid-cols-4">
        {related.map(item => <ProductCard product={item} key={item.id} />)}
      </div>
    </section>}
    {dialog === 'size' && <SizeGuide product={product} close={() => setDialog(null)} />}
    {dialog === 'gallery' && <Dialog title="Product gallery" close={() => setDialog(null)} className="gallery-dialog">
      <div className={'zoom-stage' + (zoom ? ' zoomed' : '')} tabIndex={zoom ? 0 : undefined} aria-label={zoom ? 'Scrollable zoomed image' : undefined}>
        <button className="zoom-image" type="button" aria-label={zoom ? 'Zoom out' : 'Zoom in'} onClick={() => setZoom(!zoom)}>
          <Photo name={variant.images[imageIndex]} alt={imageLabel(imageIndex)} eager />
        </button>
      </div>
      <div className="gallery-controls">
        <button className="icon-button" type="button" aria-label="Previous image" onClick={() => cycleImage(-1)}><ChevronLeft size={20} /></button>
        <span aria-live="polite">{imageIndex + 1} / {variant.images.length}</span>
        <button className="icon-button" type="button" aria-label="Next image" onClick={() => cycleImage(1)}><ChevronRight size={20} /></button>
        <button className="icon-button zoom-toggle" type="button" aria-label={zoom ? 'Decrease magnification' : 'Increase magnification'}
          onClick={() => setZoom(!zoom)}>{zoom ? <Minus size={20} /> : <Plus size={20} />}</button>
      </div>
    </Dialog>}
  </>
}

export function ProductPage() {
  const { id } = useParams()
  const { products } = useCatalog()
  const [result, setResult] = useState<{ id: string; product: Product | null; failed?: boolean }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!phase1Enabled || !id) return
    const controller = new AbortController()
    let generation = 0
    const read = () => {
      const request = ++generation
      phase1Request<PublicProduct>('/products/' + encodeURIComponent(id), { signal: controller.signal })
        .then(item => {
          if (!controller.signal.aborted && request === generation) setResult({ id, product: item.skus.length ? fromApi(item) : null })
        })
        .catch(error => {
          if (!controller.signal.aborted && request === generation) setResult({ id, product: null, failed: !(error instanceof ApiError && error.status === 404) })
        })
    }
    read()
    window.addEventListener('focus', read)
    return () => { controller.abort(); window.removeEventListener('focus', read) }
  }, [id, attempt])
  if (phase1Enabled && id && result?.id !== id) return <p className="page-width account-loading" role="status">Loading this piece…</p>
  if (phase1Enabled && result?.failed) return <p className="page-width account-loading" role="alert">This piece is temporarily unavailable.
    <button type="button" className="text-link" onClick={() => { setResult(undefined); retry(value => value + 1) }}>Try again</button></p>
  const product = phase1Enabled ? result?.product : products.find(item => item.id === id)
  return product ? <ProductDetails key={product.id} product={product} /> : <NotFound />
}
