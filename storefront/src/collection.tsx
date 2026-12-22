import { phase1Enabled, phase1Request } from './phase1-api'
import { useListing } from './listing'
import { useState, useEffect } from 'react'
import { ChevronDown, SlidersHorizontal, X } from 'lucide-react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom'
import { categoryUrl, collectionUrl, matchesSearch, matchingColors, sortSizes } from './catalog'
import { useCatalog } from './catalog-provider'
import { Dialog, Photo, ProductCard } from './ui'
import { SampleShelf } from './sample-store'

const priceBands = [
  { value: 'under-10000', name: 'Under ₹10,000', min: 0, max: 10000 },
  { value: '10000-20000', name: '₹10,000–₹19,999', min: 10000, max: 20000 },
  { value: '20000-30000', name: '₹20,000–₹29,999', min: 20000, max: 30000 },
  { value: 'over-30000', name: '₹30,000 and above', min: 30000, max: Infinity },
]

type FilterKey = 'size' | 'color' | 'price' | 'category' | 'available'

export function Collection() {
  const { category: slug } = useParams()
  // Shop all includes items in seasonal collections as well as the default collection.
  const category = slug === 'shop-all' ? undefined : slug
  const [params, setParams] = useSearchParams()
  const [open, setOpen] = useState(false)
  const { products: demo, collections, categories, status, revision, refresh } = useCatalog()
  const history = useLocation()
  const activeCollection = collections.find(item => item.id === category)
  const query = params.get('q')?.trim() ?? ''
  const sizes = params.getAll('size')
  const colors = params.getAll('color')
  const categoryFilters = params.getAll('category')
  const selectedCategory = categoryFilters.length === 1 ? categories.find(item => item.id === categoryFilters[0]) : undefined
  const prices = params.getAll('price').filter(value => priceBands.some(band => band.value === value))
  const sortValue = params.get('sort') ?? ''
  const sort = ['new', 'low', 'high'].includes(sortValue) ? sortValue : 'featured'
  const available = params.get('available') === '1'
  const request = new URLSearchParams({sort})
  if (category) request.set('collection',category)
  if (query) request.set('q',query)
  if (available) request.set('available','1')
  const cursor = params.get('from')
  if (cursor) request.set('cursor',cursor)
  for (const [key,list] of Object.entries({size:sizes,color:colors,price:prices,category:categoryFilters})) {
    list.forEach(value=>request.append(key,value))
  }
  const {page,failed,busy,more,retry} = useListing(request.toString(),revision,history.key)
  const products = phase1Enabled ? page?.items ?? [] : demo
  type Facets = {sizes:string[]; colors:{color:string;hex:string}[]}
  const [options,setOptions] = useState<Facets>()
  const [optionError,setOptionError] = useState(false)
  useEffect(()=>{
    if (!phase1Enabled || !open) return
    const controller = new AbortController()
    setOptions(undefined)
    setOptionError(false)
    phase1Request<Facets>('/catalog/facets'+(category ? '?collection='+encodeURIComponent(category) : ''),{signal:controller.signal})
      .then(data=>{ if (!controller.signal.aborted) setOptions(data) })
      .catch(()=>{ if (!controller.signal.aborted) setOptionError(true) })
    return ()=>controller.abort()
  },[category,open,revision])
  const sizeOptions = sortSizes(phase1Enabled ? options?.sizes ?? [] : products.flatMap(product => product.sizes))
  const colorOptions = options?.colors ?? [...new Map(products.flatMap(product => product.variants.map(variant => [variant.color, variant]))).values()]
  const collectionProducts = phase1Enabled ? products : products.filter(product =>
    (!activeCollection || product.collection === activeCollection.id) && (!query || matchesSearch(product, query))
  )
  const filtered = collectionProducts.flatMap(product => {
    if (categoryFilters.length && !categoryFilters.includes(product.category)) return []
    const qualifying = product.variants.flatMap(variant => variant.skus).filter(sku =>
      (!available || sku.available) && (!sizes.length || sizes.includes(sku.size)) &&
      (!colors.length || colors.includes(sku.color)) &&
      (!prices.length || priceBands.some(band => prices.includes(band.value) && sku.pricePaise >= band.min * 100 && sku.pricePaise < band.max * 100)),
    )
    return qualifying.length ? [{ product, qualifying, minPrice: Math.min(...qualifying.map(sku => sku.pricePaise)) }] : []
  })
  if (!phase1Enabled && sort === 'low') filtered.sort((first, second) => first.minPrice - second.minPrice)
  if (!phase1Enabled && sort === 'high') filtered.sort((first, second) => second.minPrice - first.minPrice)
  if (!phase1Enabled && sort === 'new') filtered.sort((first, second) => second.product.createdAt.localeCompare(first.product.createdAt))

  function toggle(key: FilterKey, value: string) {
    const next = new URLSearchParams(params)
    next.delete('from')
    const values = next.getAll(key)
    next.delete(key)
    for (const item of values) if (item !== value) next.append(key, item)
    if (!values.includes(value)) next.append(key, value)
    setParams(next, { preventScrollReset: true })
  }

  function clear(includeSearch = false) {
    const next = new URLSearchParams(params)
    next.delete('from')
    for (const key of ['size', 'color', 'price', 'category','available']) next.delete(key)
    if (includeSearch) next.delete('q')
    setParams(next, { preventScrollReset: true })
  }

  function changeSort(value: string) {
    const next = new URLSearchParams(params)
    next.delete('from')
    if (value === 'featured') next.delete('sort')
    else next.set('sort', value)
    setParams(next, { preventScrollReset: true })
  }

  const activeFilters = sizes.length + colors.length + prices.length + categoryFilters.length + Number(available)
  const displayColors = colors.length ? colors : matchingColors(query, products)
  const title = query ? 'Search results' : activeCollection?.name ?? selectedCategory?.name ?? (sort === 'new' ? 'New Arrivals' : 'All Collections')
  const categoryParams = new URLSearchParams(params)
  categoryParams.delete('from')
  categoryParams.delete('category')
  const categorySearch = categoryParams.toString()
  const total = page?.total ?? filtered.length
  const loading = phase1Enabled && !page && !failed
  const countLabel = total + (total === 1 ? ' piece' : ' pieces')
  function jump(from?:string) {
    const next = new URLSearchParams(params)
    if (from) next.set('from',from)
    else next.delete('from')
    setParams(next)
    window.scrollTo({top:0,behavior:'instant'})
  }
  const detail = query ? undefined : activeCollection?.detail
  const defaultBanner: Record<string, string> = { sarees: 'silk-drape', lehengas: 'silk-cut', suits: 'silk-plum', bespoke: 'silk-fitting' }
  const banner = detail?.image ?? (activeCollection ? defaultBanner[activeCollection.id] : undefined)
  const categorySizes = sizeOptions.filter(size => phase1Enabled || sizes.includes(size) || collectionProducts.some(product => product.sizes.includes(size)))
  const categoryColors = colorOptions.filter(({ color }) =>
    phase1Enabled || colors.includes(color) || collectionProducts.some(product => product.variants.some(variant => variant.color === color))
  )

  function renderFilterOptions() {
    return <div className="filter-options">
      {categories.length > 0 && <fieldset>
        <legend>Category</legend>
        <div className="filter-choices">{categories.map(entry => <label key={entry.id} className="check-option">
          <input type="checkbox" checked={categoryFilters.includes(entry.id)} onChange={() => toggle('category', entry.id)} />{entry.name}
        </label>)}</div>
      </fieldset>}
      {optionError && <p role="alert">Some filters could not load. <button className="text-link" onClick={refresh}>Retry</button></p>}
      <label className="check-option"><input type="checkbox" checked={available} onChange={()=>toggle('available','1')} />In stock only</label>
      {categorySizes.length > 0 && <fieldset>
        <legend>Size</legend>
        <div className="filter-choices">
          {categorySizes.map(size => <label key={size} className="check-option">
            <input type="checkbox" checked={sizes.includes(size)} onChange={() => toggle('size', size)} />{size}
          </label>)}
        </div>
      </fieldset>}
      {categoryColors.length > 0 && <fieldset>
        <legend>Colour</legend>
        <div className="filter-choices">
          {categoryColors.map(color => <label key={color.color} className="check-option">
            <input type="checkbox" checked={colors.includes(color.color)} onChange={() => toggle('color', color.color)} />
            <span className="filter-dot" style={{ backgroundColor: color.hex }} />{color.color}
          </label>)}
        </div>
      </fieldset>}
      <fieldset>
        <legend>Price</legend>
        <div className="filter-choices">
          {priceBands.map(band => <label key={band.value} className="check-option">
            <input type="checkbox" checked={prices.includes(band.value)} onChange={() => toggle('price', band.value)} />{band.name}
          </label>)}
        </div>
      </fieldset>
    </div>
  }

  if (category && status === 'ready' && !activeCollection) return <NotFound />
  return <>
    <section className={'page-intro collection-masthead page-width' + (banner ? ' has-detail' : '')} aria-labelledby="collection-title">
      <div className="collection-masthead-copy">
        {detail && <Link className="eyebrow" to={collectionUrl()}>The Collections</Link>}
        <h1 id="collection-title">{title}</h1>
        {query ? <p>Results for “{query}” <button className="text-link" onClick={() => clear(true)}>Clear search</button></p>
          : activeCollection?.description && <p>{activeCollection.description}</p>}
        {!query && activeCollection?.id === 'bespoke' && <Link className="text-link fitting-link" to="/#bespoke-appointment">Plan a fitting</Link>}
      </div>
      {banner && <figure className="collection-detail">
        <Photo name={banner} alt={detail?.caption ?? 'Campaign portrait for the ' + activeCollection?.name + ' collection'} eager
          responsive="(max-width: 700px) 44vw, 34vw" />
      </figure>}
    </section>
    <div className="page-width listing">
      <nav className="collection-nav" aria-label="Browse collections">
        {[{ id: '', name: 'All' }, ...collections.filter(item=>item.id!=='shop-all')].map(item => <Link
          to={{ pathname: collectionUrl(item.id), search: categorySearch }} key={item.id}
          aria-current={(activeCollection?.id ?? '') === item.id ? 'page' : undefined}>{item.name}</Link>)}
      </nav>
      {categories.length > 0 && <nav className="category-browse" aria-label="Browse product categories">
        <span className="eyebrow">Categories</span>
        <div>{categories.map(item => <Link key={item.id} to={categoryUrl(item.id)}
          aria-current={!category && categoryFilters.length === 1 && categoryFilters[0] === item.id ? 'page' : undefined}>{item.name}</Link>)}</div>
      </nav>}
      <div className="listing-toolbar" aria-label="Product filters and sorting">
        <p className="results-count" role="status">{loading ? 'Loading…' : failed && !page ? 'Unavailable' : (cursor ? 'Showing ' : '') + countLabel}</p>
        <button type="button" className="button secondary listing-filter" onClick={() => setOpen(true)}
          disabled={!collectionProducts.length && !activeFilters}>
          <SlidersHorizontal size={16} /> Filters{activeFilters ? ' (' + activeFilters + ')' : ''}
        </button>
        <label className="sort-control">
          <span>Sort by</span>
          <div><select value={sort} onChange={event => changeSort(event.target.value)} aria-label="Sort by">
            <option value="featured">Featured</option><option value="new">New arrivals</option>
            <option value="low">Price low to high</option><option value="high">Price high to low</option>
          </select><ChevronDown size={15} /></div>
        </label>
      </div>
      <section aria-label="Products">
        {activeFilters > 0 && <div className="filter-chips">
          {available && <button aria-label="Remove in stock filter" onClick={()=>toggle('available','1')}>In stock only<X size={13} /></button>}
          {categoryFilters.map(id => <button key={id} type="button" onClick={() => toggle('category', id)}><span className="sr-only">Remove category filter </span>{categories.find(entry => entry.id === id)?.name ?? id}<X size={13} /></button>)}
          {sizes.map(size => <button key={size} type="button" onClick={() => toggle('size', size)} aria-label={'Remove size filter ' + size}>{size}<X size={13} /></button>)}
          {colors.map(color => <button key={color} type="button" onClick={() => toggle('color', color)} aria-label={'Remove color filter ' + color}>{color}<X size={13} /></button>)}
          {prices.map(price => {
            const name = priceBands.find(band => band.value === price)?.name
            return <button key={price} type="button" onClick={() => toggle('price', price)} aria-label={'Remove price filter ' + name}>{name}<X size={13} /></button>
          })}
          <button type="button" className="text-link" onClick={() => clear()}>Clear all</button>
        </div>}
        {loading ? <div className="product-grid listing-grid" aria-hidden="true">
          {Array.from({length:8},(_,i)=><div key={i} className="listing-placeholder"><div className="product-card-media" /></div>)}
        </div> : failed && !page ? <p role="alert">We couldn’t load these pieces. <button className="text-link" onClick={retry}>Try again</button></p>
        : filtered.length ? <div className={'product-grid listing-grid' + (filtered.length < 3 ? ' listing-grid-curated' : '')}>
          {filtered.map(({ product, qualifying }, index) => <ProductCard key={product.id + history.search} product={product} colors={displayColors} eligible={qualifying} eager={index === 0} />)}
        </div> : <div className="empty-state">
          <h2>No pieces found</h2>
          <p>{activeFilters ? 'Try a different combination of filters.' : query ? 'Try a different search or browse all products.' : 'Check back for new arrivals.'}</p>
          {activeFilters > 0 || query ? <button type="button" className="button primary" onClick={() => clear(!activeFilters)}>Clear {activeFilters ? 'filters' : 'search'}</button>
            : category ? <Link to={collectionUrl()} className="button primary">Shop all</Link> : null}
        </div>}
        {!query && !category && activeFilters === 0 && sort === 'featured' && !loading && !failed && <SampleShelf />}
        {failed && page && <p role="alert">More pieces couldn’t load. Your current selection is still here.</p>}
        {(page?.next || cursor) && <div className="listing-pager">
          {cursor && <button className="text-link" onClick={()=>jump()}>Back to first pieces</button>}
          {page?.next && <button type="button" className="button secondary" disabled={busy}
            onClick={()=>page.items.length >= 96 ? jump(page.next!) : more()}>
            {busy ? 'Loading…' : failed ? 'Try again' : page.items.length >= 96 ? 'Next pieces' : 'Load more'}
          </button>}
        </div>}
      </section>
    </div>
    {open && <Dialog title="Filters" close={() => setOpen(false)} drawer className="filter-drawer">
      <div className="dialog-scroll">{renderFilterOptions()}</div>
      <div className="dialog-actions">
        <button type="button" className="button primary" onClick={() => setOpen(false)}>{loading ? 'Loading…' : failed && !page ? 'Close filters' : 'Show ' + countLabel}</button>
        {activeFilters > 0 && <button type="button" className="text-link" onClick={() => clear()}>Clear all</button>}
      </div>
    </Dialog>}
  </>
}

export function NotFound() {
  return <section className="page-width house-story not-found">
    <div className="house-story-copy">
      <p className="eyebrow">404 · Ladies Collections</p>
      <h1>Page <em>not found</em></h1>
      <p>This link may have changed or the piece may no longer be listed.</p>
      <Link to={collectionUrl()} className="button primary">Shop the collection</Link>
      <Link className="text-link" to="/contact">Contact the atelier</Link>
    </div>
    <figure className="house-story-photo"><Photo name="silk-weave" alt="Hands smoothing burgundy silk" responsive eager /></figure>
  </section>
}
