import { useEffect, useState, type FormEvent } from 'react'
import type { AdminProduct } from '../../api/catalog/contracts'
import { phase1Request } from '../phase1-api'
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
}
type Page<T> = { items: T[]; next: string | null }
type Issue = { id: string; name: string; code: string; inventory_no: string; reason: string }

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
  const [after, page] = useState('')
  const [product, choose] = useState<Retail>()
  const { data, problem } = useRows<Page<Retail>>(searchPath('products', q, after))
  const pieces = useRows<{ items: { inventory_no: string }[] }>(
    product ? '/staff/billing/products/' + product.id + '/pieces' : '',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [labels, setLabels] = useState<string[]>([])
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!product || busy || !labels.length) return
    const form = new FormData(e.currentTarget)
    setBusy(true)
    setError('')
    try {
      const draft = await phase1Request<AdminProduct>(
        '/staff/billing/listings',
        send({
          billingId: product.id,
          slug: form.get('slug'),
          category: form.get('category'),
          collection: form.get('collection'),
          variants: [
            {
              code: form.get('sku'),
              color: form.get('color'),
              hex: form.get('hex'),
              size: form.get('size'),
              labels,
              pricePaise: Math.round(Number(form.get('price')) * 100),
            },
          ],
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
          <p>Only whole units are eligible. Receive stock and print physical barcodes in Billing first.</p>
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
                {row.listing_id ? 'Already listed' : 'Select'}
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
              <input
                required
                name="slug"
                defaultValue={product.code.toLowerCase().replace(/[^a-z0-9]+/g, '-')}
              />
            </label>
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
              Category
              <select required name="category">
                {catalog.categories
                  .filter((t) => t.status !== 'archived')
                  .map((t) => (
                    <option key={t.slug} value={t.slug}>
                      {t.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Collection
              <select required name="collection">
                {catalog.collections
                  .filter((t) => t.status !== 'archived')
                  .map((t) => (
                    <option key={t.slug} value={t.slug}>
                      {t.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              SKU code
              <input
                required
                name="sku"
                defaultValue={product.code.toUpperCase()}
                pattern="[A-Z0-9][A-Z0-9\\-]{1,63}"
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
          <h3>Choose pieces for this variant</h3>
          <p>Match the printed labels. Add other colours or sizes in the editor.</p>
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
          {pieces.data && !pieces.data.items.length && (
            <p role="status">No eligible pieces. Review unmapped labels in Inventory.</p>
          )}
          <button className="button primary" disabled={!labels.length || busy}>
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
