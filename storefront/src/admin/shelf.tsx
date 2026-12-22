import { useEffect, useState, type FormEvent } from 'react'
import type { AdminProduct } from '../../api/catalog/contracts'
import { billingRequest, phase1Request } from '../phase1-api'
import { send, notice } from './shared'
import { inr } from '../finance'
import type { Catalog } from './products'

type Retail = {
  id: string
  code: string
  name: string
  size_label: string | null
  price_paise: number
  listing_id: string | null
  group_name: string
  mapped_category: string | null
  available_labels: number
  ready: number
}
type Page<T> = { items: T[]; next: string | null }
type Issue = { id: string; name: string; code: string; inventory_no: string; reason: string }
type BillingGroup = { id: string; name: string; code: string }

function ManualProduct({ cancel, edit }: { cancel: () => void; edit: (p: AdminProduct) => void }) {
  const [groups, setGroups] = useState<BillingGroup[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<{ id: string; code: string }>()
  useEffect(() => {
    let active = true
    billingRequest<{ groups: BillingGroup[] }>('/api/product-groups')
      .then(data => { if (active) setGroups(data.groups) })
      .catch(e => { if (active) setError(notice(e)) })
    return () => { active = false }
  }, [])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      let product = created
      if (!product) {
        let groupId = String(form.get('group') || '')
        if (!groupId) {
          let general = groups.find(group => group.name.toLowerCase() === 'uncategorized')
          if (!general) {
            const codes = new Set(groups.map(group => group.code.toUpperCase()))
            let code = 'UNC'
            for (let i = 2; codes.has(code); i++) code = 'UNC' + i
            general = (await billingRequest<{ group: BillingGroup }>('/api/product-groups', send({
              name: 'Uncategorized', code, discountPercent: 0,
            }, 'POST'))).group
            setGroups(previous => [...previous, general!])
          }
          groupId = general.id
        }
        const result = await billingRequest<{ product: { id: string; code: string } }>('/api/products', send({
          groupId, name: form.get('name'), code: '', unit: 'NO',
          size: form.get('size'), price: Number(form.get('price')),
        }, 'POST'))
        product = result.product
        setCreated(product)
      }
      const slug = skuCode(product.code).toLowerCase()
      const draft = await phase1Request<AdminProduct>('/staff/billing/listings', send({
        billingId: product.id, slug, variants: [],
      }))
      edit(draft)
    } catch (e) { setError(notice(e)) }
    finally { setBusy(false) }
  }
  return <form className="admin-form-panel" onSubmit={submit}>
    <h2>Manually add a product</h2>
    <p>Create a Billing product and an online draft, then upload its photos and publish. Receive physical stock in Billing Inventory before selling.</p>
    {error && <p role="alert" className="admin-alert">{error}</p>}
    {created && <p role="status">Billing product {created.code} was created. Retry to create its online draft.</p>}
    <fieldset disabled={busy || !!created} className="admin-form-grid">
      <label>Product name<input name="name" required maxLength={120} /></label>
      <label>Category (optional)<select name="group" defaultValue=""><option value="">All products</option>
        {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>
      <label>Price (₹)<input name="price" type="number" min="0.01" max="9999999" step="0.01" required /></label>
      <label>Size (optional)<input name="size" maxLength={40} /></label>
    </fieldset>
    <div className="admin-actions"><button className="button primary" disabled={busy || !groups.length}>{busy ? 'Creating…' : created ? 'Retry online draft' : 'Create product and add photos'}</button>
      <button type="button" className="button secondary" disabled={busy} onClick={cancel}>Back</button></div>
  </form>
}

function useRows<T>(path: string) {
  const [data, set] = useState<T>()
  const [problem, error] = useState('')
  const [generation, bump] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    set(undefined)
    error('')
    if (path)
      phase1Request<T>(path, { signal: c.signal })
        .then((value) => {
          if (!c.signal.aborted) set(value)
        })
        .catch((e) => {
          if (!c.signal.aborted) error(notice(e))
        })
    return () => c.abort()
  }, [path, generation])
  return { data, problem, refresh: () => bump((v) => v + 1) }
}

export function Summary({ open }: { open: (tab: 'orders' | 'products' | 'inventory' | 'finance') => void }) {
  const { data, problem, refresh } = useRows<Record<string, string>>('/staff/billing/dashboard')
  return (
    <>
      <div className="admin-section-title">
        <h2>Store overview</h2>
        <button className="text-link" onClick={refresh}>
          Refresh
        </button>
      </div>
      {problem && <p role="alert">{problem}</p>}
      {data && (
        <div className="metrics">
          <button onClick={() => open('finance')}>
            Confirmed order value<strong>{inr(Number(data.sales))}</strong>Before returns and refunds
          </button>
          <button onClick={() => open('orders')}>
            Orders<strong>{data.orders}</strong>
            {data.pending} awaiting confirmation
          </button>
          <button onClick={() => open('products')}>
            Published products<strong>{data.published}</strong>
            {data.drafts} drafts
          </button>
          <button onClick={() => open('orders')}>
            Ready to pack<strong>{data.packing}</strong>
            {data.returns} aftercare requests to review
          </button>
          <button onClick={() => open('inventory')}>
            Stock discrepancies<strong>{data.mismatches}</strong>Review physical labels
          </button>
        </div>
      )}
      <div className="admin-actions">
        <button className="button primary" onClick={() => open('products')}>
          Manage products
        </button>
        <button className="button secondary" onClick={() => open('orders')}>
          Manage orders
        </button>
      </div>
    </>
  )
}
function searchPath(base: string, q: string, after: string) {
  const query = new URLSearchParams({ q })
  if (after) query.set('after', after)
  return '/staff/billing/' + base + '?' + query
}
export function Review() {
  const [q, search] = useState('')
  const [all, showAll] = useState(false)
  const [after, page] = useState('')
  const { data, problem } = useRows<Page<Issue>>(
    searchPath('review', q, after) + '&issues=' + (all ? 'all' : 'review'),
  )
  return (
    <section className="admin-form-panel">
      <h3>Unmapped Billing labels</h3>
      <div className="admin-form-grid">
        <label>
          Find product or label
          <input
            value={q}
            onChange={(e) => {
              search(e.target.value)
              page('')
            }}
          />
        </label>
        <label className="admin-check">
          <input
            type="checkbox"
            checked={all}
            onChange={(e) => {
              showAll(e.target.checked)
              page('')
            }}
          />
          Include ready to map
        </label>
      </div>
      {problem && <p role="alert">{problem}</p>}
      {data?.items.map((i) => (
        <p key={i.id}>
          <strong>{i.inventory_no}</strong> · {i.code} · {i.name} · {i.reason}
        </p>
      ))}
      {data && !data.items.length && <p>No matching labels.</p>}
      {after && (
        <button className="text-link" onClick={() => page('')}>
          First labels
        </button>
      )}
      {data?.next && (
        <button className="text-link" onClick={() => page(data.next!)}>
          More labels
        </button>
      )}
    </section>
  )
}

type Pieces = { items: { inventory_no: string }[]; issues: { reason: string; count: number }[] }

function StockNotes({ pieces }: { pieces: Pieces }) {
  return (
    <div role="status">
      {pieces.issues.map(({ reason, count }) => (
        <p key={reason}>
          {reason} · {count} {count === 1 ? 'label' : 'labels'}
        </p>
      ))}
      {!pieces.items.length && !pieces.issues.length && (
        <p>No available unmapped labels. Check Billing inventory.</p>
      )}
      {!pieces.items.length && (
        <p>You can save photos and details now. A verified piece is required to publish.</p>
      )}
    </div>
  )
}

function skuCode(code: string) {
  return code
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64)
}

export function DraftStock({
  listingId,
  add,
}: {
  listingId: string
  add: (barcode: string, code: string, size: string, price: number) => void
}) {
  const source = useRows<Page<Retail>>('/staff/billing/products?listingId=' + listingId)
  const product = source.data?.items[0]
  const pieces = useRows<Pieces>(product ? '/staff/billing/products/' + product.id + '/pieces' : '')
  return (
    <>
      <p>Choose a verified label to add the first variant, or save this draft without stock.</p>
      {(source.problem || pieces.problem) && <p role="alert">{source.problem || pieces.problem}</p>}
      {pieces.data && product && (
        <>
          <StockNotes pieces={pieces.data} />
          <div className="admin-actions">
            {pieces.data.items.map(({ inventory_no }) => (
              <button
                type="button"
                className="button secondary"
                key={inventory_no}
                onClick={() =>
                  add(inventory_no, skuCode(product.code), product.size_label ?? '', product.price_paise)
                }
              >
                Use {inventory_no}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  )
}

export function SelectBilling({
  catalog,
  edit,
  close,
}: {
  catalog: Catalog
  edit: (p: AdminProduct) => void
  close: () => void
}) {
  const [q, search] = useState('')
  const [manual, setManual] = useState(false)
  const [after, page] = useState('')
  const [product, choose] = useState<Retail>()
  const { data, problem } = useRows<Page<Retail>>(searchPath('products', q, after))
  const pieces = useRows<Pieces>(product ? '/staff/billing/products/' + product.id + '/pieces' : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [labels, setLabels] = useState<string[]>([])
  useEffect(() => {
    if (pieces.data) setLabels(pieces.data.items.map(piece => piece.inventory_no))
  }, [pieces.data])
  if (manual) return <ManualProduct cancel={() => setManual(false)} edit={edit} />
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!product || busy) return
    const form = new FormData(e.currentTarget)
    setBusy(true)
    setError('')
    try {
      const draft = await phase1Request<AdminProduct>(
        '/staff/billing/listings',
        send({
          billingId: product.id,
          slug: form.get('slug'),
          category: form.get('category') || undefined,
          collection: form.get('collection') || undefined,
          variants: labels.length
            ? [
                {
                  code: form.get('sku'),
                  color: form.get('color'),
                  hex: form.get('hex'),
                  size: form.get('size'),
                  labels,
                  pricePaise: Math.round(Number(form.get('price')) * 100),
                },
              ]
            : [],
        }),
      )
      edit(draft)
    } catch (e) {
      setError(notice(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="admin-section-title">
        <h2>List a Billing product</h2>
        <button className="text-link" disabled={busy} onClick={close}>
          Back to products
        </button>
      </div>
      {[problem, pieces.problem, error].filter(Boolean).map((e, i) => (
        <p role="alert" className="admin-alert" key={i}>
          {e}
        </p>
      ))}
      {!product ? (
        <>
          <button type="button" className="button secondary" onClick={() => setManual(true)}>Manually add product</button>
          <label>
            Find Billing product
            <input
              placeholder="Product name or code"
              value={q}
              onChange={(e) => {
                search(e.target.value)
                page('')
              }}
            />
          </label>
          <p>Choose an existing Billing product. Its eligible inventory numbers will be selected automatically. Add photos and publish in the product editor.</p>
          {data?.items.map((row) => (
            <button
              className="admin-list-row"
              key={row.id}
              disabled={!!row.listing_id}
              onClick={() => {
                choose(row)
                setLabels([])
                setError('')
              }}
            >
              <strong>{row.name}</strong>
              <span>
                {row.code} · {row.size_label} {inr(row.price_paise)} ·{' '}
                {row.listing_id
                  ? 'Already listed'
                  : row.available_labels + ' available labels · ' + row.ready + ' ready to list'}
              </span>
            </button>
          ))}
          {data?.items.length === 0 && <p>No matching products.</p>}
          {after && (
            <button className="text-link" onClick={() => page('')}>
              First page
            </button>
          )}
          {data?.next && (
            <button className="text-link" onClick={() => page(data.next!)}>
              Next page
            </button>
          )}
        </>
      ) : (
        <form className="admin-form-panel" onSubmit={create}>
          <div className="admin-section-title">
            <h3>
              {product.name} · {product.code}
            </h3>
            <button disabled={busy} type="button" className="text-link" onClick={() => choose(undefined)}>
              Change product
            </button>
          </div>
          <div className="admin-form-grid">
            <label>
              Product URL slug
              <input required name="slug" defaultValue={skuCode(product.code).toLowerCase()} />
            </label>
            <label>
              Category
              <select name="category" defaultValue="">
                <option value="">
                  {' '}
                  {catalog.categories.find((row) => row.slug === product.mapped_category)?.name ??
                    product.group_name}{' '}
                  (from Billing)
                </option>
                {catalog.categories
                  .filter((t) => t.status !== 'archived' && t.slug !== product.mapped_category)
                  .map((t) => (
                    <option key={t.slug} value={t.slug}>
                      {t.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Collection (optional)
              <select name="collection">
                <option value="">No special collection</option>
                {catalog.collections
                  .filter((t) => t.status !== 'archived' && t.slug !== 'shop-all')
                  .map((t) => (
                    <option key={t.slug} value={t.slug}>
                      {t.name}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <h3>Existing Billing stock</h3>
          <p>
            Eligible inventory numbers are selected automatically. Keep only pieces of the same colour and size for this variant. You can add other variants later.
          </p>
          {pieces.data && <div className="admin-actions">
            <button type="button" className="text-link" onClick={() => setLabels(pieces.data!.items.map(piece => piece.inventory_no))}>Select all shown</button>
            <button type="button" className="text-link" onClick={() => setLabels([])}>Clear selection</button>
          </div>}
          <div className="admin-actions">
            {pieces.data?.items.map(({ inventory_no: no }) => (
              <label className="admin-check" key={no}>
                <input
                  type="checkbox"
                  checked={labels.includes(no)}
                  onChange={(e) =>
                    setLabels(e.target.checked ? [...labels, no] : labels.filter((v) => v !== no))
                  }
                />
                {no}
              </label>
            ))}
          </div>
          {pieces.data && <StockNotes pieces={pieces.data} />}
          {labels.length > 0 && (
            <div className="admin-form-grid">
              <label>
                Online price (₹)
                <input
                  required
                  name="price"
                  type="number"
                  min="0.01"
                  step="0.01"
                  defaultValue={product.price_paise / 100}
                />
              </label>
              <label>
                SKU code
                <input
                  required
                  name="sku"
                  defaultValue={skuCode(product.code)}
                  pattern="[A-Z0-9][A-Z0-9\-]{1,63}"
                />
              </label>
              <label>
                Size
                <input
                  required
                  name="size"
                  defaultValue={product.size_label ?? ''}
                  readOnly={!!product.size_label}
                />
              </label>
              <label>
                Colour
                <input required name="color" />
              </label>
              <label>
                Swatch
                <input name="hex" type="color" defaultValue="#7e294f" />
              </label>
            </div>
          )}
          <button className="button primary" disabled={busy}>
            Create online draft
          </button>
        </form>
      )}
    </>
  )
}

export function LinkedLabels({
  sku,
  canEdit,
  updated,
}: {
  sku: string
  canEdit: boolean
  updated: () => void
}) {
  const { data, problem, refresh } = useRows<{
    items: { billing_id: string; barcode: string; code: string }[]
  }>('/staff/billing/variants/' + sku)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const product = data?.items[0]
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    if (!product || busy) return
    setBusy(true)
    try {
      await phase1Request(
        '/staff/billing/pieces',
        send({
          skuId: sku,
          billingId: product.billing_id,
          barcode: String(new FormData(form).get('label')).trim().toUpperCase(),
        }),
      )
      form.reset()
      refresh()
      updated()
      setMessage('Mapping verified.')
    } catch (e) {
      setMessage(notice(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="admin-form-panel">
      {problem && <p role="alert">{problem}</p>}
      <p>Mapped labels · {product?.code}</p>
      <p>{data?.items.map((i) => i.barcode).join(', ')}</p>
      {canEdit && product && (
        <form onSubmit={add} className="admin-actions">
          <label>
            Additional Billing barcode
            <input name="label" required placeholder="Scan a received piece" />
          </label>
          <button className="button secondary" disabled={busy}>
            Map piece
          </button>
        </form>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  )
}
