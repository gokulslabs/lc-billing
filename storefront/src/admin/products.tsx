import { Photo } from './photo'
import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp, ImagePlus, Plus, Trash2 } from 'lucide-react'
import type { AdminFilter } from '../../api/catalog/bulk-contracts'
import type { AdminProduct, ProductInput, Taxonomy } from '../../api/catalog/contracts'
import { imagePath, money, productUrl } from '../catalog'
import {DraftStock, SelectBilling} from './shelf'
import { storefrontOrigin, phase1Request } from '../phase1-api'
import { notice, send } from './shared'

export type Catalog = { products: AdminProduct[]; next: string | null; categories: Taxonomy[]; collections: Taxonomy[] }
const emptySku = { code: '', barcode: '', color: '', hex: '#2b1929', size: '', pricePaise: 0, lowStockThreshold: 2, active: true }
export async function uploadImage(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) {
    throw new Error('Choose a JPEG, PNG or WebP image up to 8 MB.')
  }
  return phase1Request<{ id: string; image: string }>('/staff/media', {
    method: 'POST', headers: { 'Content-Type': file.type }, body: file,
  })
}

function ProductEditor({ item, data, onSave, close }: { item: AdminProduct; data: Catalog; onSave: () => void; close: () => void }) {
  const [draft, setDraft] = useState<ProductInput>(() => {
    const { id: _, ...rest } = item
    return rest
  })
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [changed, setChanged] = useState(false)

  function field<K extends keyof ProductInput>(key: K, value: ProductInput[K]) {
    setChanged(true)
    setDraft(previous => ({ ...previous, [key]: value }))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const submitter = (event.nativeEvent as SubmitEvent).submitter
    const status = submitter instanceof HTMLButtonElement && ['draft', 'archived', 'published'].includes(submitter.value)
      ? submitter.value as ProductInput['status'] : draft.status
    setPending(true)
    setError('')
    try {
      await phase1Request('/staff/catalog/products/' + item.slug, send({ ...draft, status }, 'PUT'))
      onSave()
    } catch (error) {
      setError(notice(error))
    } finally {
      setPending(false)
    }
  }

  async function upload(file?: File) {
    if (!file) return
    setError('')
    setPending(true)
    try {
      const { image } = await uploadImage(file)
      field('gallery', [...draft.gallery, { image, alt: draft.name || 'Product photograph', color: null }])
    } catch (error) {
      setError(error instanceof Error ? error.message : notice(error))
    } finally {
      setPending(false)
    }
  }

  function editSku(index: number, changes: Partial<ProductInput['skus'][number]>) {
    field('skus', draft.skus.map((sku, i) => i === index ? { ...sku, ...changes } : sku))
  }

  function editImage(index: number, changes: Partial<ProductInput['gallery'][number]>) {
    field('gallery', draft.gallery.map((image, i) => i === index ? { ...image, ...changes } : image))
  }

  function moveImage(index: number, next: number) {
    const images = [...draft.gallery]
    const [image] = images.splice(index, 1)
    images.splice(next, 0, image)
    field('gallery', images)
  }

  const colors = [...new Set(draft.skus.map(row => row.color).filter(Boolean))]
  const price = draft.skus.filter(row => row.active).map(row => row.pricePaise)
  return <form className="admin-editor" onSubmit={save}>
    <div className="admin-section-title">
      <div><p className="eyebrow">Product editor</p><h2>{item?.name ?? 'New product'}</h2></div>
      <button className="button secondary" type="button" onClick={() => {
        if (!changed || window.confirm('Discard your unsaved changes?')) close()
      }}>Back to products</button>
    </div>
    {error && <p role="alert" className="admin-alert">{error}</p>}
    <fieldset disabled={pending} className="admin-form-panel">
      <legend>Product details</legend>
      <div className="admin-form-grid">
        <label>Product name<input required maxLength={120} value={draft.name} onChange={e => field('name', e.target.value)} /></label>
        <label>Product URL slug<input required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={100} readOnly={!!item} value={draft.slug}
          onChange={e => field('slug', e.target.value)} /></label>
        <label>Subtitle<input required maxLength={120} value={draft.subtitle} onChange={e => field('subtitle', e.target.value)} /></label>
        <label>Display order<input required type="number" min={0} max={100000} value={draft.position} onChange={e => field('position', Number(e.target.value))} /></label>
        <label>Category<select required value={draft.category} onChange={e => field('category', e.target.value)}>
          {!data.categories.some(row=>row.slug===draft.category) && <option value={draft.category}>{draft.category}</option>}{data.categories.map(row => <option key={row.slug} value={row.slug}>{row.name}</option>)}
        </select></label>
        <label>Collection (optional)<select value={draft.collection} onChange={e => field('collection', e.target.value)}>
          <option value="shop-all">No special collection</option>{data.collections.filter(row=>row.slug!=='shop-all').map(row => <option key={row.slug} value={row.slug}>{row.name}</option>)}
        </select></label>
      </div>
      {([
        ['description', 'Description'], ['fabric', 'Fabric and composition'], ['care', 'Care instructions'],
        ['dispatch', 'Dispatch information'], ['sizeGuide', 'Size guide instructions'],
      ] as const).map(([key, title]) => <label key={key}>{title}<textarea rows={key === 'description' ? 4 : 2}
        maxLength={5000} value={draft[key]} onChange={e => field(key, e.target.value)} /></label>)}
      <div className="admin-inline"><h3>Measurement chart</h3>
        <button type="button" className="text-link" disabled={draft.sizeChart.length >= 30}
          onClick={() => field('sizeChart', [...draft.sizeChart, { size: '', bust: '', waist: '', hip: '' }])}>Add row</button></div>
      {draft.sizeChart.map((row, index) => <div className="admin-chart-row" key={index}>
        {(['size', 'bust', 'waist', 'hip'] as const).map(key => <label key={key}>{key}<input required maxLength={120} value={row[key]}
          onChange={e => field('sizeChart', draft.sizeChart.map((entry, i) => i === index ? { ...entry, [key]: e.target.value } : entry))} /></label>)}
        <button className="icon-button" type="button" aria-label={'Remove size row ' + (index + 1)}
          onClick={() => field('sizeChart', draft.sizeChart.filter((_, i) => i !== index))}><Trash2 size={16} /></button>
      </div>)}
    </fieldset>

    <fieldset disabled={pending} className="admin-form-panel">
      <legend>SKU variants</legend>
      {!draft.skus.length && <DraftStock listingId={item.id} add={(barcode,code,size,pricePaise)=>
        field('skus',[{...emptySku,barcode,code,size,pricePaise}])}/>}
      {price.length > 0 && <p>From {money(Math.min(...price) / 100)} · {price.length} sellable variants</p>}
      {draft.skus.map((sku, index) => <div className="admin-variant" key={sku.id ?? index}>
        <div className="admin-inline"><h3>{sku.code || 'Variant ' + (index + 1)}</h3>
          {!sku.id && <button type="button" className="text-link" onClick={() => field('skus', draft.skus.filter((_, i) => i !== index))}>Remove variant</button>}
        </div>
        <div className="admin-form-grid triple">
          <label>SKU code<input required pattern="[A-Z0-9][A-Z0-9\-]{1,63}" value={sku.code} onChange={e => editSku(index, { code: e.target.value.toUpperCase() })} /></label>
          <label>Barcode<input required pattern="[A-Z0-9][A-Z0-9\-]{1,63}" readOnly={!!sku.id} placeholder="Scan Billing label" value={sku.barcode} onChange={e => editSku(index, { barcode: e.target.value.toUpperCase() })} /></label>
          <label>Colour<input required maxLength={120} readOnly={!!sku.id} value={sku.color} onChange={e => editSku(index, { color: e.target.value })} /></label>
          <label>Swatch<input type="color" value={sku.hex} onChange={e => editSku(index, { hex: e.target.value })} /></label>
          <label>Size<input required maxLength={120} readOnly={!!sku.id} value={sku.size} onChange={e => editSku(index, { size: e.target.value })} /></label>
          <label>Sale price (₹) <small>Optional</small><input type="number" min={0} step="0.01" max={Math.max(0,sku.pricePaise-1)/100} defaultValue={sku.salePaise == null ? '' : sku.salePaise/100} onChange={e=>editSku(index,{salePaise:e.target.value===''?null:Math.round(Number(e.target.value)*100)})} /></label>
          <label>Online price (₹)<input required type="number" min={0} step="0.01" max={21474836.47} defaultValue={sku.pricePaise/100} onChange={e => editSku(index, { pricePaise: Math.round(Number(e.target.value)*100) })} /></label>
          <label>Low stock at<input required type="number" min={0} max={100000} value={sku.lowStockThreshold}
            onChange={e => editSku(index, { lowStockThreshold: Number(e.target.value) })} /></label>
          <label className="admin-check"><input type="checkbox" checked={sku.active} onChange={e => editSku(index, { active: e.target.checked })} /> Sellable</label>
        </div>
      </div>)}
      <button type="button" className="button secondary" disabled={draft.skus.length >= 60}
        onClick={() => field('skus', [...draft.skus, { ...emptySku }])}><Plus size={16} /> Add variant</button>
    </fieldset>

    <fieldset disabled={pending} className="admin-form-panel">
      <legend>Image gallery</legend>
      <p>Upload JPG, PNG or WebP. The first matching image becomes the cover.</p>
      <label className="admin-upload"><ImagePlus size={22} /> Upload image<input type="file" accept="image/jpeg,image/png,image/webp" disabled={draft.gallery.length >= 20}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; void upload(file) }} /></label>
      {draft.gallery.map((row, index) => <div className="admin-media-row" key={row.image + index}>
        <Photo src={imagePath(row.image)} alt="" />
        <label>Image description<input required maxLength={120} value={row.alt} onChange={e => editImage(index, { alt: e.target.value })} /></label>
        <label>Gallery colour<select value={row.color ?? ''} onChange={e => editImage(index, { color: e.target.value || null })}>
          <option value="">All colours</option>{colors.map(color => <option key={color}>{color}</option>)}
        </select></label>
        <div className="admin-inline">
          <button type="button" className="icon-button" disabled={!index} aria-label={'Move image ' + (index + 1) + ' up'} onClick={() => moveImage(index, index - 1)}><ArrowUp size={16} /></button>
          <button type="button" className="icon-button" disabled={index === draft.gallery.length - 1} aria-label={'Move image ' + (index + 1) + ' down'} onClick={() => moveImage(index, index + 1)}><ArrowDown size={16} /></button>
          <button type="button" className="icon-button" aria-label={'Remove image ' + (index + 1)} onClick={() => field('gallery', draft.gallery.filter((_, i) => i !== index))}><Trash2 size={16} /></button>
        </div>
      </div>)}
    </fieldset>
    <div className="admin-actions">
      <button className="button primary" disabled={pending} value={draft.status} type="submit">{pending ? 'Working…' : draft.status === 'draft' ? 'Save draft' : 'Save changes'}</button>
      {draft.status !== 'published' && <button className="button secondary" type="submit" disabled={pending || !draft.skus.some(s=>s.active && s.barcode)} value="published">Publish product</button>}
      {draft.status === 'published' && <button type="submit" className="button secondary" disabled={pending} value="draft">Unpublish</button>}
      {item && draft.status === 'published' && <a href={storefrontOrigin + productUrl(item.slug)} className="text-link" target="_blank" rel="noreferrer">View storefront product</a>}
      {item && draft.status !== 'archived' && <button className="button secondary" disabled={pending} value="archived" type="submit"
        onClick={event => { if (!window.confirm('Archive this product and remove it from the storefront?')) event.preventDefault() }}>Archive product</button>}
    </div>
  </form>
}

const BulkProducts = lazy(() => import('./bulk-products'))

export function ProductsDesk({ data, refresh, search, next, previous, activeSearch, filter, setFilter }: {
  data: Catalog; refresh: () => void; search: (term: string) => void; next: () => void; previous?: () => void
  activeSearch: string; filter: AdminFilter; setFilter: (value:AdminFilter)=>void
}) {
  const [editing, setEditing] = useState<AdminProduct | null | undefined>()
  const [query, setQuery] = useState(activeSearch)
  const [selected, setSelected] = useState(new Map<string,AdminProduct>())
  const [selecting,setSelecting] = useState(false)
  const [selectionError,setSelectionError] = useState('')
  useEffect(()=>{setSelected(new Map())},[activeSearch,filter])
  function selectPage(){
    setSelected(previous=>new Map([...previous,...data.products.map(item=>[item.slug,item] as const)]))
  }
  async function selectMatching() {
    setSelecting(true)
    setSelectionError('')
    try {
      const results=new Map<string,AdminProduct>()
      let after=''
      do {
        const query=new URLSearchParams({search:activeSearch,filter})
        if(after)query.set('after',after)
        const page=await phase1Request<Catalog>('/staff/catalog?'+query.toString())
        for(const item of page.products)results.set(item.slug,item)
        after=page.next??''
      } while(after)
      setSelected(results)
    } catch(error){setSelectionError(notice(error))}
    finally{setSelecting(false)}
  }
  const [saved, setSaved] = useState(false)
  if (editing === null) return <SelectBilling catalog={data} close={()=>setEditing(undefined)} edit={draft=>{refresh();setEditing(draft)}}/>
  if (editing !== undefined) return <ProductEditor item={editing} data={data} onSave={() => {
    setEditing(undefined)
    setSaved(true)
    refresh()
  }} close={() => setEditing(undefined)} />

  const filtered = data.products
  return <>
    <div className="admin-section-title">
      <div><h2>Products</h2><p>{data.products.length} products on this page</p></div>
      <button className="button primary" type="button" onClick={() => { setSaved(false); setEditing(null) }}><Plus size={16} /> List Billing product</button>
    </div>
    {saved && <p className="admin-note" role="status">Product saved.</p>}
    <form className="admin-actions" onSubmit={event => { event.preventDefault(); search(query.trim()) }}>
      <label className="admin-search">Find a product<input maxLength={100} value={query} onChange={event => setQuery(event.target.value)} placeholder="Product name or SKU" /></label>
      <button className="button secondary" type="submit" disabled={selecting}>Search catalog</button>
    </form>
    <div className="admin-actions">
      <label>Product filter<select value={filter} disabled={selecting} onChange={event=>setFilter(event.target.value as AdminFilter)}>
        <option value="all">All products</option><option value="missing-images">Missing images</option>
        <option value="incomplete">Incomplete information</option><option value="out-of-stock">Out of stock</option>
      </select></label>
      <button className="text-link" type="button" disabled={selecting || !filtered.length} onClick={selectPage}>Select current page</button>
      <button className="text-link" type="button" disabled={selecting || !filtered.length} onClick={()=>void selectMatching()}>
        {selecting ? 'Selecting matching products…' : 'Select all matching products'}
      </button>
    </div>
    {selectionError && <p role="alert">{selectionError}</p>}
    {selected.size>0 && <Suspense fallback={<p role="status">Loading bulk product tools…</p>}>
      <BulkProducts items={[...selected.values()]} refresh={refresh} onClear={()=>setSelected(new Map())}/>
    </Suspense>}
    <div className="admin-list">
      {filtered.map(item => <div className="bulk-selection-row" key={item.id}><input
        type="checkbox" aria-label={'Select '+item.name+' ('+item.slug+')'} disabled={selecting} checked={selected.has(item.slug)}
        onChange={event=>{
          const checked=event.target.checked
          setSelected(previous=>{
            const next=new Map(previous)
            if(checked)next.set(item.slug,item)
            else next.delete(item.slug)
            return next
          })
        }} /><button key={item.id} type="button" className="admin-list-row" onClick={() => {
        setSaved(false)
        setEditing(item)
      }}>
        {item.gallery[0] && <Photo alt="" src={imagePath(item.gallery[0].image)} />}
        <span><strong>{item.name}</strong><small>{item.collection} · {item.skus.length} variants</small></span>
        <span className={'admin-state ' + item.status}>{item.status}</span>
      </button></div>)}
      {!filtered.length && <p>No products match.</p>}
      <div className="admin-actions">
        {previous && <button type="button" onClick={previous} className="text-link">Previous products</button>}
        {data.next && <button type="button" onClick={next} className="text-link">Next products</button>}
      </div>
    </div>
  </>
}
